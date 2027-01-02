/**
 * POST /api/polar/voice/usage - what a live call used, as the provider told the
 * browser. The call goes straight to the provider, so this is the only report
 * there is; it is bounded, and only ever written against the caller.
 */

import { z } from "zod";
import { prisma } from "@polaris/db";
import { NextResponse } from "next/server";
import { polarCaller, polarCredentialFor } from "@/lib/polar/access";
import { recordPolarUsage } from "@/lib/polar/usage";
import { rateLimit } from "@/lib/rate-limit-service";
import { voiceModel } from "@/lib/polar/voice-models";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const count = z.number().int().min(0).max(20_000_000);

const bodySchema = z
    .object({
        threadId: z.string().uuid(),
        model: z.string().max(64),
        seconds: z.number().int().min(0).max(14_400).default(0),
        inputTokens: count.default(0),
        outputTokens: count.default(0)
    })
    .strict();

const refuse = (code: string, status: number) => NextResponse.json({ error: code }, { status });

export async function POST(request: Request): Promise<Response> {
    const user = await polarCaller();
    if (user instanceof NextResponse) return user;
    if (user.viewingAs) return refuse("view_as", 403);
    if (!(await rateLimit(`polar-voice-usage:${user.id}`, 30, 60_000)).ok)
        return refuse("rate_limited", 429);
    const body = bodySchema.safeParse(await request.json().catch(() => null));
    if (!body.success) return refuse("invalid", 400);
    const model = voiceModel(body.data.model);
    if (!model) return refuse("invalid", 400);
    const { seconds, inputTokens, outputTokens, threadId } = body.data;
    if (!seconds && !inputTokens && !outputTokens) return NextResponse.json({ ok: true });
    // A chat the call never wrote to has no row to hang it from.
    const thread = await prisma.polarThread.findUnique({
        where: { id: threadId },
        select: { userId: true }
    });
    // The key a call opens with (`voice/live`), so an organization's is counted
    // against its limits.
    const credential = await polarCredentialFor(user.id, model.provider, "own").catch(() => null);
    await recordPolarUsage({
        userId: user.id,
        threadId: thread?.userId === user.id ? threadId : null,
        messageId: null,
        provider: model.provider,
        model: model.id,
        payer: "own",
        keyId: credential?.keyId ?? null,
        usage: { inputTokens, outputTokens, costUsd: null },
        audioSeconds: seconds,
        surface: "voice"
    });
    return NextResponse.json({ ok: true });
}
