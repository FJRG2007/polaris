/**
 * Which models a Fusion request runs on, for one person, and who pays: the
 * server half of `fusion.ts`. Server-only.
 *
 * The panel is, in order: the request's own `fusion.panel`, the named preset
 * (`fusion:<name>`, or the request's `fusion.preset`), the person's default
 * preset, and otherwise one Polar picks - the first model Automatic would
 * try on each of up to three different providers, so a person who never set
 * Fusion up still gets a panel of different models. The judge is the
 * request's or the preset's, else Automatic at its deepest.
 *
 * Every member is resolved through `resolvePolarModel` for this person, so a
 * member they may not use, or hold no key for, is not on the panel: Fusion
 * never reaches a model, or spends a key, the person could not have picked by
 * hand. A member on the deployment's shared key is left off once the
 * administrator's ceiling is reached. Each run is held to a per-person rate
 * on top of the caller's own, since one run is several calls.
 */

import { APICallError } from "ai";
import { rateLimit } from "@/lib/rate-limit-service";
import type { PolarAccess } from "@/lib/polar/access";
import { automaticChoice, type ModelChoice } from "@/lib/polar/shared";
import {
    automaticCandidates,
    failingProviders,
    garbledModels,
    unpaidProviders,
    unusableModels,
    type TurnSignals
} from "@/lib/polar/automatic";
import { answerUsage, polarLimitReached, recordPolarUsage, routeRecord, type PolarUsageSurface } from "@/lib/polar/usage";
import { qualitySettings } from "@/lib/polar/quality/settings";
import {
    FUSION_PROVIDER,
    fusionPresetOf,
    memberRefOf,
    type FusionMemberRef,
    type FusionRequest
} from "@/lib/polar/quality/settings-shared";
import { FUSION_PANEL_MOST, fusionModel, type FusionMember, type FusionStrategy, type ModelUsage } from "@/lib/polar/quality/fusion";
import type { LanguageModelV4 } from "@/lib/polar/credit";
import type { ModelRefusal, ResolvedModel } from "@/lib/polar/models";

/** Fusion runs one person may start a minute: each is up to six calls. */
export const FUSION_RUNS_PER_MINUTE = 20;
/** Models Polar puts on a panel it picks itself. */
export const FUSION_AUTO_PANEL = 3;

/** What a caller may add to a Fusion resolution. */
export interface FusionOptions {
    /** The request's own panel, judge or strategy (compatible API). */
    request?: FusionRequest;
    /** Where the panel's calls are recorded as coming from. */
    surface?: PolarUsageSurface;
}

export function isFusionChoice(choice: Pick<ModelChoice, "provider">): boolean {
    return choice.provider === FUSION_PROVIDER;
}

/** The choice a Fusion model id names, or null for any other id. */
export function fusionChoiceOf(id: string): ModelChoice | null {
    const preset = fusionPresetOf(id);
    if (preset === null) return null;
    return {
        kind: "language",
        provider: FUSION_PROVIDER,
        model: preset ? `fusion:${preset}` : "fusion",
        intelligence: "balanced",
        payer: null
    };
}

/** V4 usage as the usage record reads it. */
function usageOf(usage: ModelUsage) {
    return {
        inputTokens: usage.inputTokens.total ?? 0,
        outputTokens: usage.outputTokens.total ?? 0,
        inputTokenDetails: { cacheReadTokens: usage.inputTokens.cacheRead },
        outputTokenDetails: { reasoningTokens: usage.outputTokens.reasoning }
    };
}

/** The panel Polar picks: Automatic's order, one model per provider first. Pure. */
export function automaticPanel(
    candidates: readonly { provider: string; model: string }[],
    most = FUSION_AUTO_PANEL
): FusionMemberRef[] {
    const picked: FusionMemberRef[] = [];
    const providers = new Set<string>();
    for (const candidate of candidates) {
        if (picked.length >= most) break;
        if (providers.has(candidate.provider) || candidate.provider === FUSION_PROVIDER) continue;
        providers.add(candidate.provider);
        picked.push({ provider: candidate.provider, model: candidate.model });
    }
    // Fewer providers than places: different models of the same ones.
    for (const candidate of candidates) {
        if (picked.length >= most) break;
        if (candidate.provider === FUSION_PROVIDER) continue;
        if (picked.some((entry) => entry.provider === candidate.provider && entry.model === candidate.model)) continue;
        picked.push({ provider: candidate.provider, model: candidate.model });
    }
    return picked;
}

/** A refusal the router and the compatible API read as a rate limit. */
function rateRefusal(retryAfterMs: number): APICallError {
    return new APICallError({
        message: "Too many Fusion requests from this account. Try again shortly.",
        url: "polar://fusion",
        requestBodyValues: {},
        statusCode: 429,
        responseHeaders: { "retry-after": String(Math.max(1, Math.ceil(retryAfterMs / 1000))) },
        responseBody: JSON.stringify({ error: { type: "rate_limit_error", message: "Too many Fusion requests." } }),
        isRetryable: false
    });
}

/**
 * The Fusion model for a choice, as a resolved model whose head is the
 * judge: the judge writes the answer, so the answer's own usage is the
 * judge's and is recorded with it by the caller; each panel answer is
 * recorded here.
 */
export async function resolveFusion(
    userId: string,
    choice: ModelChoice,
    signals: TurnSignals,
    access: PolarAccess,
    options: FusionOptions = {}
): Promise<ResolvedModel | ModelRefusal> {
    const models = await import("@/lib/polar/models");
    const named = fusionPresetOf(choice.model);
    if (named === null) return "unknown_model";
    const request = options.request ?? {};
    const settings = await qualitySettings(userId);
    const presetName = request.preset ?? (named || settings.defaultPreset);
    const preset = presetName ? settings.presets.find((entry) => entry.name === presetName) : undefined;
    if (presetName && !preset && (request.preset || named)) return "unknown_model";

    let panelRefs: FusionMemberRef[];
    if (request.panel) {
        const refs = request.panel.map(memberRefOf);
        if (refs.some((ref) => ref === null)) return "unknown_model";
        panelRefs = refs as FusionMemberRef[];
    } else if (preset) {
        panelRefs = preset.panel;
    } else {
        const listed = await models.polarModelOptions(userId, access);
        const now = Date.now();
        panelRefs = automaticPanel(
            automaticCandidates(
                listed,
                { ...signals, agentic: false },
                failingProviders(userId, now),
                unpaidProviders(userId, now),
                garbledModels(userId, now),
                unusableModels(userId, now)
            )
        );
    }
    panelRefs = panelRefs.filter((ref) => ref.provider !== FUSION_PROVIDER).slice(0, FUSION_PANEL_MOST);
    const judgeRef = request.judge ? memberRefOf(request.judge) : (preset?.judge ?? null);
    if (request.judge && !judgeRef) return "unknown_model";
    if (judgeRef?.provider === FUSION_PROVIDER) return "unknown_model";
    const strategy: FusionStrategy = request.strategy ?? preset?.strategy ?? "synthesize";

    const asChoice = (ref: FusionMemberRef): ModelChoice => ({
        kind: "language",
        provider: ref.provider,
        model: ref.model,
        intelligence: choice.intelligence,
        payer: null
    });
    const [judge, ...resolvedPanel] = await Promise.all([
        models.resolvePolarModel(userId, judgeRef ? asChoice(judgeRef) : automaticChoice("deep"), signals, access, {
            fallBack: true
        }),
        ...panelRefs.map((ref) => models.resolvePolarModel(userId, asChoice(ref), signals, access, { fallBack: false }))
    ]);
    if (typeof judge === "string") return judge;
    let panel = resolvedPanel.filter((entry): entry is ResolvedModel => typeof entry !== "string");
    if (panel.some((entry) => entry.credential.source === "instance") && (await polarLimitReached(userId))) {
        panel = panel.filter((entry) => entry.credential.source !== "instance");
    }
    if (panel.length === 0) return typeof resolvedPanel[0] === "string" ? resolvedPanel[0] : "no_key";

    const surface = options.surface ?? "chat";
    const members: FusionMember[] = panel.map((resolved) => ({
        model: resolved.model as LanguageModelV4,
        record: (usage) => {
            const answered = models.answeredBy(resolved);
            void recordPolarUsage({
                userId,
                threadId: null,
                messageId: null,
                provider: answered.option.provider,
                model: answered.option.model,
                payer: answered.credential.source,
                usage: answerUsage(usageOf(usage), answered.option),
                ...routeRecord(resolved),
                surface
            }).catch((error: unknown) => {
                console.error("polar: fusion usage not recorded", error instanceof Error ? error.message : error);
            });
        }
    }));
    const model = fusionModel({
        modelId: choice.model,
        panel: members,
        judge: { model: judge.model as LanguageModelV4 },
        strategy,
        admit: async () => {
            const limited = await rateLimit(`polar-fusion:${userId}`, FUSION_RUNS_PER_MINUTE, 60_000);
            if (!limited.ok) throw rateRefusal(limited.retryAfterMs);
        }
    });
    // No plan of its own: a stand-in added later wraps the whole fusion as
    // one step (`withStandIn`), and who answered is the judge's stand-ins.
    return {
        model,
        option: judge.option,
        credential: judge.credential,
        standIns: judge.standIns,
        automatic: judge.automatic
    };
}
