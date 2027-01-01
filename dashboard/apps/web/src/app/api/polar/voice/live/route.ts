/**
 * POST /api/polar/voice/live - opens a live voice call in a Polar chat: a
 * short-lived secret minted on the person's own key for a speech-to-speech
 * model, answered as `LiveGrant` - OpenAI's client secret (`mintLiveSecret`),
 * Gemini Live's ephemeral token (`mintGeminiLiveToken`), or an ElevenLabs
 * signed URL (`mintElevenLabsCall`). With keys for more than one, the
 * provider of the chat's model is used (`provider` in the body, else the
 * thread's last choice). The key never leaves the server. 409 `no_key` means
 * no key of the person's own can talk live (the
 * deployment's is never used for this), 404 a thread of somebody else's, 502
 * `failed` that the provider did not mint one.
 */

import { UNRESTRICTED, allowsModel } from "@/lib/polar/company/rules";
import { ruleStopOf } from "@/lib/polar/rules/errors";
import { assertDirectChannel } from "@/lib/polar/rules/guard";
import { NextResponse } from "next/server";
import { prisma } from "@polaris/db";
import { readCappedBody } from "@/lib/request-body";
import { rateLimit } from "@/lib/rate-limit-service";
import { createLiveSession } from "@/lib/polar/openai-live";
import { pickVoiceModel, voiceFor } from "@/lib/polar/voice-models";
import { polarVoiceSettings } from "@/lib/polar/voice-settings-store";
import { liveInstructions, mintLiveSecret } from "@/lib/polar/voice-realtime";
import { mintGeminiLiveToken } from "@/lib/polar/gemini-live";
import { mintElevenLabsCall } from "@/lib/polar/elevenlabs-live";
import {
    COMPUTER_CALL_INSTRUCTIONS,
    LIVE_VOICE_PROVIDERS,
    liveBodySchema,
    liveVoiceProvider,
    type LiveGrant
} from "@/lib/polar/live-voice";
import {
    polarAccessFor,
    polarCaller,
    polarCredentialFor,
    polarKeySources
} from "@/lib/polar/access";
import { companyLimitReached } from "@/lib/polar/company/limits";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const BODY_MAX = 96 * 1024;

/** The provider of a thread's stored model choice, or null. */
function choiceProvider(choice: unknown): string | null {
    if (!choice || typeof choice !== "object") return null;
    const provider = (choice as { provider?: unknown }).provider;
    return typeof provider === "string" && provider.length <= 64 ? provider : null;
}

function refuse(code: string, status: number): NextResponse {
    return NextResponse.json({ error: code }, { status });
}

export async function POST(request: Request): Promise<Response> {
    const user = await polarCaller("voice");
    if (user instanceof NextResponse) return user;
    if (user.viewingAs) return refuse("view_as", 403);
    const limited = await rateLimit(`polar-voice-live:${user.id}`, 10, 60_000);
    if (!limited.ok) return refuse("rate_limited", 429);

    const bytes = await readCappedBody(request, BODY_MAX);
    if (!bytes) return refuse("too_large", 413);
    let raw: unknown;
    try {
        raw = JSON.parse(new TextDecoder().decode(bytes));
    } catch {
        return refuse("invalid", 400);
    }
    const body = liveBodySchema.safeParse(raw);
    if (!body.success) return refuse("invalid", 400);

    // A new chat has no row yet; one that exists must be this person's.
    const thread = await prisma.polarThread.findUnique({
        where: { id: body.data.threadId },
        select: { userId: true, choice: true }
    });
    if (thread && thread.userId !== user.id) return refuse("not_found", 404);

    const access = await polarAccessFor(user.id);
    const prefer = body.data.provider ?? choiceProvider(thread?.choice);
    const sources = await polarKeySources(user.id, access);
    const held = LIVE_VOICE_PROVIDERS.filter((slug) => sources.get(slug) === "own");
    const settings = await polarVoiceSettings(user.id);
    // With nothing picked, the chat's provider wins, as `liveVoiceProvider` says.
    const model = pickVoiceModel(
        held,
        body.data.model ?? settings.model,
        liveVoiceProvider(sources, prefer)
    );
    if (!model) return refuse("no_key", 409);
    const provider = model.provider;
    if (!allowsModel(access.company ?? UNRESTRICTED, provider, model.id)) return refuse("model_not_allowed", 403);
    const asked = body.data.voice;
    const voice = asked && model.voices.includes(asked) ? asked : voiceFor(model, settings);
    const lang = (body.data.language ?? settings.language) || body.data.lang;
    const speed = model.speeds.length ? (body.data.speed ?? settings.speed) : 1;
    const history = body.data.history;
    const credential = await polarCredentialFor(user.id, provider, "own", access);
    // A key on a custom address may not reach the provider's live endpoint.
    if (!credential || credential.source !== "own" || credential.baseUrl)
        return refuse("no_key", 409);
    if (await companyLimitReached(user.id, provider, model.id, credential)) return refuse("spend_limit", 429);

    try {
        await assertDirectChannel(user.id, provider);
    } catch (error) {
        if (ruleStopOf(error)) return refuse("rule_blocked", 403);
        throw error;
    }
    let refused = 0;
    const onRefused = (status: number) => {
        refused = status;
    };
    const apiKey = credential.secret;
    let grant: LiveGrant | null;
    if (model.protocol === "gemini") {
        grant = await mintGeminiLiveToken({
            apiKey,
            lang,
            model: model.id,
            voice,
            history,
            onRefused
        });
    } else if (model.protocol === "elevenlabs") {
        grant = await mintElevenLabsCall({ apiKey, lang, history, onRefused });
    } else if (model.protocol === "openai-live") {
        if (!body.data.sdp) return refuse("invalid", 400);
        grant = await createLiveSession({
            apiKey,
            userId: user.id,
            model: model.id,
            voice,
            sdp: body.data.sdp,
            instructions: body.data.computer
                ? `${liveInstructions(lang, history)}\n${COMPUTER_CALL_INSTRUCTIONS}`
                : liveInstructions(lang, history),
            onRefused
        });
    } else {
        const secret = await mintLiveSecret({
            apiKey,
            lang,
            model: model.id,
            voice,
            speed,
            history,
            onRefused
        });
        grant = secret ? { provider: "openai", ...secret } : null;
    }
    if (!grant) {
        if (refused === 401 || refused === 403) return refuse("key_refused", 502);
        if (refused === 402 || refused === 429) return refuse("no_credit", 502);
        return refuse("failed", 502);
    }
    return NextResponse.json(grant, { headers: { "Cache-Control": "no-store" } });
}
