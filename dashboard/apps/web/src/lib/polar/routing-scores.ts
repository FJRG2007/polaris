/**
 * What the routing screen shows of each model's live record: this person's
 * success rate over the last week (`router/outcomes.ts`), the deployment's
 * timings and reliability (`router/stats.ts`), and the score each strategy
 * gives it (`router/scoring.ts`).
 *
 * Server-only.
 */

import type { PolarAccess } from "@/lib/polar/access";
import { polarModelOptions, type PolarModelOption } from "@/lib/polar/models";
import { routeOutcomes } from "@/lib/polar/router/outcomes";
import { hydrateRouteStats, statsOf } from "@/lib/polar/router/stats";
import { candidateOf } from "@/lib/polar/router/profile-route";
import { profilesOf, ROUTE_STRATEGIES, type PolarRouting, type RouteStrategy } from "@/lib/polar/routing";
import { confidence, displayParts, reliabilityMean, strategyScore, type ScoreParts } from "@/lib/polar/router/scoring";

/** How far back the success rate looks. */
export const SCORE_WINDOW_MS = 7 * 86_400_000;
/** Most models the screen lists. */
export const SCORE_ROWS_MOST = 40;

/** One model's row on the screen. */
export interface RouteScoreRow {
    provider: string;
    model: string;
    /** The catalog's name; the id when the model is no longer offered. */
    name: string;
    /** This person's steps on it this week. */
    attempts: number;
    successRate: number | null;
    avgLatencyMs: number | null;
    /** Deployment-wide median timings. */
    latencyMs: number | null;
    ttftMs: number | null;
    /** Posterior mean of answering, 0..1, and how much evidence it rests on. */
    reliability: number;
    confidence: number;
    parts: ScoreParts;
    /** 0..1 under each strategy. */
    scores: Record<RouteStrategy, number>;
}

/** The rows for these models, best by `strategy` first. Pure apart from the
 *  stats it reads. */
export function scoreRows(
    models: ReadonlyArray<{ option: PolarModelOption | null; provider: string; model: string }>,
    outcomes: ReadonlyMap<string, { attempts: number; successRate: number | null; avgLatencyMs: number | null }>
): RouteScoreRow[] {
    return models.slice(0, SCORE_ROWS_MOST).map(({ option, provider, model }) => {
        const stats = statsOf(provider, model);
        const candidate = option
            ? candidateOf(option)
            : {
                  provider,
                  model,
                  contextTokens: 0,
                  reasoning: false,
                  tools: true,
                  vision: false,
                  costInput: null,
                  costOutput: null,
                  free: false,
                  headroom: 1
              };
        const parts = displayParts(candidate, stats);
        const own = outcomes.get(`${provider}/${model}`);
        return {
            provider,
            model,
            name: option?.name ?? `${provider}/${model}`,
            attempts: own?.attempts ?? 0,
            successRate: own?.successRate ?? null,
            avgLatencyMs: own?.avgLatencyMs ?? null,
            latencyMs: stats.latencyMs === null ? null : Math.round(stats.latencyMs),
            ttftMs: stats.ttftMs === null ? null : Math.round(stats.ttftMs),
            reliability: reliabilityMean(stats),
            confidence: confidence(stats),
            parts,
            scores: Object.fromEntries(
                ROUTE_STRATEGIES.map((strategy) => [strategy, strategyScore(parts, strategy)])
            ) as Record<RouteStrategy, number>
        };
    });
}

/**
 * The rows for one person: every model on any of their profiles' lists, then
 * the models their calls used this week, most used first - at most
 * `SCORE_ROWS_MOST`. Reads: one grouped outcome query on the person's own
 * rows, the stats read back once per process, and the model list.
 */
export async function routeScoresFor(
    userId: string,
    routing: PolarRouting,
    access: PolarAccess,
    now = Date.now()
): Promise<RouteScoreRow[]> {
    const [outcomes, options] = await Promise.all([
        routeOutcomes({ scope: { userId }, since: new Date(now - SCORE_WINDOW_MS), take: 500 }),
        polarModelOptions(userId, access),
        hydrateRouteStats()
    ]);
    const optionOf = (provider: string, model: string) =>
        options.find((entry) => entry.provider === provider)?.models.find((entry) => entry.model === model) ?? null;
    const seen = new Set<string>();
    const models: Array<{ option: PolarModelOption | null; provider: string; model: string }> = [];
    const add = (provider: string, model: string) => {
        const key = `${provider}/${model}`;
        if (seen.has(key) || models.length >= SCORE_ROWS_MOST) return;
        seen.add(key);
        models.push({ option: optionOf(provider, model), provider, model });
    };
    for (const profile of profilesOf(routing)) for (const target of profile.fallbacks) add(target.provider, target.model);
    for (const entry of outcomes) add(entry.provider, entry.model);
    const byModel = new Map(outcomes.map((entry) => [`${entry.provider}/${entry.model}`, entry]));
    return scoreRows(models, byModel);
}
