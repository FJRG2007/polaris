/**
 * What Polar spends, and whether it may spend more.
 *
 * Every answer records the provider's own token counts (the AI SDK's
 * `totalUsage`, summed over every step of the turn) in `PolarUsage`. The cost
 * is worked out from the model catalog's prices, which `model-catalog.ts`
 * downloads from https://models.dev/api.json - an index that copies each
 * provider's published per-million-token prices (input and output, USD). A
 * model the index carries no price for gets no cost at all: tokens only, never
 * a guess. Cached-input and reasoning discounts are not modeled, so the cost
 * is an estimate and the screen says so.
 *
 * The ceilings are the administrator's existing agent usage rules
 * (`agent-usage-limits.ts`): a "tokens" rule on everyone, a person, a role or a
 * group also bounds what that person spends through Polar on the key this
 * Polaris shares. A transcription counts toward the same ceiling at
 * `AUDIO_TOKENS_PER_SECOND` per second of audio. A person's own key is their
 * own money and is never capped here. Repository and GitHub-organisation rules are about agent runs and do
 * not apply to a chat.
 *
 * Server-only.
 */

import { countSpend } from "@/lib/polar/company/limits";
import { noteKeyTokens } from "@/lib/polar/router/limits";
import { prisma } from "@polaris/db";
import type { LanguageModelUsage } from "ai";
import type { Payer } from "@/lib/polar/shared";
import type { PolarModelOption } from "@/lib/polar/models";
import { since, appliesToPerson, roleAndGroupIds } from "@/lib/agents/agent-usage-limits";
import type { LimitPeriod, LimitSubject } from "@polaris/core";
import { toolNameOf, type ActivityPart } from "@/components/polar/motion/orb-activity";

/** What one answer spent, as its message metadata carries it. */
export interface AnswerUsage {
    inputTokens: number;
    outputTokens: number;
    /** Input read from the provider's prompt cache, when it reports it. */
    cachedTokens?: number;
    /** Output spent thinking, when the provider reports it. */
    reasoningTokens?: number;
    /** What the turn's last step read and wrote: the conversation as the
     *  next turn will send it, for the context bar. */
    contextTokens?: number;
    /** Estimated from the catalog's prices; null when it has none. */
    costUsd: number | null;
}

const PER_MILLION = 1_000_000;

/** A count the provider reported, or undefined when it did not. */
function reported(value: number | undefined): number | undefined {
    return typeof value === "number" && Number.isFinite(value)
        ? Math.max(0, Math.round(value))
        : undefined;
}

/**
 * The tokens and estimated cost of a turn on this model. The cached and
 * reasoning counts are the AI SDK's `inputTokenDetails.cacheReadTokens` and
 * `outputTokenDetails.reasoningTokens` (ai-sdk.dev/docs/reference/ai-sdk-core/stream-text,
 * `LanguageModelUsage`), kept only when the provider filled them in.
 */
export function answerUsage(
    usage:
        | (Pick<LanguageModelUsage, "inputTokens" | "outputTokens"> & {
              inputTokenDetails?: Partial<LanguageModelUsage["inputTokenDetails"]>;
              outputTokenDetails?: Partial<LanguageModelUsage["outputTokenDetails"]>;
          })
        | undefined,
    option: Pick<PolarModelOption, "costInput" | "costOutput">
): AnswerUsage {
    const inputTokens = Math.max(0, Math.round(usage?.inputTokens ?? 0));
    const outputTokens = Math.max(0, Math.round(usage?.outputTokens ?? 0));
    const cachedTokens = reported(usage?.inputTokenDetails?.cacheReadTokens);
    const reasoningTokens = reported(usage?.outputTokenDetails?.reasoningTokens);
    const { costInput, costOutput } = option;
    return {
        inputTokens,
        outputTokens,
        ...(cachedTokens !== undefined ? { cachedTokens } : {}),
        ...(reasoningTokens !== undefined ? { reasoningTokens } : {}),
        costUsd:
            typeof costInput === "number" && typeof costOutput === "number"
                ? (inputTokens * costInput + outputTokens * costOutput) / PER_MILLION
                : null
    };
}

/** The context a turn ends with, from its last step's counts, or nothing
 *  when the provider reported none. */
export function stepContext(
    step: { inputTokens?: number | undefined; outputTokens?: number | undefined } | undefined
): { contextTokens: number } | Record<string, never> {
    const input = reported(step?.inputTokens);
    if (input === undefined) return {};
    return { contextTokens: input + (reported(step?.outputTokens) ?? 0) };
}

export async function recordPolarUsage(input: {
    userId: string;
    /** Null for a transcription, which belongs to no one chat. */
    threadId: string | null;
    messageId: string | null;
    provider: string;
    model: string;
    payer: Payer;
    usage: AnswerUsage;
    /** A transcription's length; absent for a chat answer. */
    audioSeconds?: number;
    /** The stored key that paid (`ChatCredential.keyId`), when one did. */
    keyId?: string | null;
    /** Where the call came from (`PolarUsage.surface`). Defaults to "chat". */
    surface?: PolarUsageSurface;
    /** Set when a fallback answered: what was asked first, and why it moved on. */
    fellBack?: { from: string; kind: string } | null;
    /** How long a streamed answer took, in ms; absent when it was not timed. */
    timing?: AnswerTiming | null;
    /** The model group the call went through, when one did. */
    groupId?: string | null;
    /** Who called through the gateway (`lib/polar/gateway`), when it was. */
    gateway?: GatewayUsageClient | null;
    /** Answered from the gateway's response cache: no provider was called. */
    cached?: boolean;
    /** Models that refused before this one answered. */
    fallbacks?: number;
}): Promise<void> {
    await prisma.polarUsage.create({
        data: {
            userId: input.userId,
            threadId: input.threadId,
            messageId: input.messageId,
            provider: input.provider,
            model: input.model,
            payer: input.payer,
            inputTokens: input.usage.inputTokens,
            outputTokens: input.usage.outputTokens,
            cachedTokens: input.usage.cachedTokens ?? 0,
            costUsd: input.usage.costUsd,
            audioSeconds: Math.max(0, Math.round(input.audioSeconds ?? 0)),
            keyId: input.keyId ?? null,
            surface: input.surface ?? "chat",
            fellBackFrom: input.fellBack?.from ?? null,
            fellBackKind: input.fellBack?.kind ?? null,
            firstTokenMs: input.timing?.firstTokenMs ?? null,
            answerMs: input.timing?.answerMs ?? null,
            apiKeyId: input.gateway?.apiKeyId ?? null,
            urlTokenId: input.gateway?.urlTokenId ?? null,
            profileId: input.gateway?.profileId ?? null,
            groupId: input.groupId ?? null,
            cached: input.cached === true,
            tags: input.gateway?.tags ?? [],
            fallbacks: input.fallbacks ?? 0
        }
    });
    // What the company pays for moves its limits (`company/limits.ts`).
    if (input.cached !== true) {
        await countSpend(input.userId, {
            payer: input.payer,
            keyId: input.keyId,
            provider: input.provider,
            model: input.model,
            tokens:
                input.usage.inputTokens +
                input.usage.outputTokens +
                Math.max(0, Math.round(input.audioSeconds ?? 0)) * AUDIO_TOKENS_PER_SECOND,
            costUsd: input.usage.costUsd
        }).catch((error: unknown) => {
            console.error("polar: could not count a call against the company limits", error);
        });
    }
    // The key's tokens-a-minute limit counts what it just spent.
    if (input.keyId && input.cached !== true) {
        noteKeyTokens(input.keyId, input.usage.inputTokens + input.usage.outputTokens);
    }
}

/** The gateway caller a usage row names: the Polaris API key or URL token,
 *  and the client profile it was bound to. */
export interface GatewayUsageClient {
    apiKeyId: string | null;
    urlTokenId: string | null;
    profileId: string | null;
    /** The request's own tags (`gateway/tags.ts`). */
    tags?: string[];
}

/** How long one answer took: to its first token (null when it wrote none) and to its end. */
export interface AnswerTiming {
    firstTokenMs: number | null;
    answerMs: number;
}

/** The longest time a column holds, about 24 days: past it a reading is not a response time. */
const TIMING_MAX = 2_147_483_647;

/**
 * An answer's timing from the moment it was asked, the moment its first token
 * arrived and the moment it ended, all `Date.now()` readings. Pure.
 */
export function answerTiming(startedAt: number, firstTokenAt: number | undefined, endedAt: number): AnswerTiming {
    const span = (at: number) => Math.min(TIMING_MAX, Math.max(0, Math.round(at - startedAt)));
    return { firstTokenMs: firstTokenAt === undefined ? null : span(firstTokenAt), answerMs: span(endedAt) };
}

/** Where a recorded call came from. */
export const POLAR_USAGE_SURFACES = ["chat", "helper", "api", "voice", "translate", "widget"] as const;
export type PolarUsageSurface = (typeof POLAR_USAGE_SURFACES)[number];

/**
 * What a routed answer records about how it was routed: the stored key that
 * paid, and - when a fallback answered - the model first asked and the kind
 * of refusal that moved the call on. Pure.
 */
export function routeRecord(resolved: {
    option: { provider: string; model: string };
    credential: { keyId?: string };
    routed?: {
        steps?: readonly { groupId?: string }[];
        answered: () => {
            option: { provider: string; model: string };
            credential: { keyId?: string };
            groupId?: string;
        } | null;
        firstRefusal: () => string | null;
    };
}): { keyId: string | null; fellBack: { from: string; kind: string } | null; groupId?: string } {
    const answered = resolved.routed?.answered() ?? null;
    const paid = answered ?? resolved;
    const moved =
        answered !== null &&
        (answered.option.provider !== resolved.option.provider ||
            answered.option.model !== resolved.option.model ||
            answered.credential.keyId !== resolved.credential.keyId);
    const kind = resolved.routed?.firstRefusal() ?? null;
    const groupId = answered ? answered.groupId : resolved.routed?.steps?.[0]?.groupId;
    return {
        ...(groupId ? { groupId } : {}),
        keyId: paid.credential.keyId ?? null,
        fellBack:
            moved && kind
                ? { from: `${resolved.option.provider}/${resolved.option.model}`, kind }
                : null
    };
}

/** The first moment of the current calendar month, in UTC. */
export function monthStart(now = new Date()): Date {
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

export interface UsageByModel {
    provider: string;
    model: string;
    payer: Payer;
    answers: number;
    inputTokens: number;
    outputTokens: number;
    /** The priced answers' cost; `unpriced` counts the answers left out. */
    costUsd: number;
    unpriced: number;
}

export interface UsageByTool {
    tool: string;
    calls: number;
}

export interface MonthUsage {
    from: string;
    models: UsageByModel[];
    /** The tools Polar called most this month, most called first. */
    tools: UsageByTool[];
    /** The chats that spent anything this month. */
    chats: number;
}

/** How many tools the month's listing names at most. */
export const MONTH_TOOLS_SHOWN = 20;
/** The longest tool name kept; a longer one is cut. */
const TOOL_NAME_CHARS = 120;

/** How often an answer called each tool, from its message parts. Pure. */
export function toolCallCounts(parts: readonly ActivityPart[]): UsageByTool[] {
    const counts = new Map<string, number>();
    for (const part of parts) {
        const tool = toolNameOf(part)?.slice(0, TOOL_NAME_CHARS);
        if (tool) counts.set(tool, (counts.get(tool) ?? 0) + 1);
    }
    return [...counts].map(([tool, calls]) => ({ tool, calls }));
}

/** Record the tools one answer called. Nothing is written for an answer that
 *  called none. */
export async function recordPolarToolUse(input: {
    userId: string;
    threadId: string | null;
    parts: readonly ActivityPart[];
}): Promise<void> {
    const counts = toolCallCounts(input.parts);
    if (counts.length === 0) return;
    await prisma.polarToolUse.createMany({
        data: counts.map((count) => ({ userId: input.userId, threadId: input.threadId, ...count }))
    });
}

/** This person's Polar spend since the month began, per model and payer. */
export async function polarMonthUsage(userId: string, now = new Date()): Promise<MonthUsage> {
    const from = monthStart(now);
    const where = { userId, createdAt: { gte: from } };
    const [rows, unpriced, tools, chats] = await Promise.all([
        prisma.polarUsage.groupBy({
            by: ["provider", "model", "payer"],
            where,
            _count: { _all: true },
            _sum: { inputTokens: true, outputTokens: true, costUsd: true }
        }),
        prisma.polarUsage.groupBy({
            by: ["provider", "model", "payer"],
            where: { ...where, costUsd: null },
            _count: { _all: true }
        }),
        prisma.polarToolUse.groupBy({
            by: ["tool"],
            where,
            _sum: { calls: true },
            orderBy: { _sum: { calls: "desc" } },
            take: MONTH_TOOLS_SHOWN
        }),
        // One row per chat, grouped in the database.
        prisma.polarUsage.groupBy({ by: ["threadId"], where: { ...where, threadId: { not: null } } })
    ]);
    const missing = new Map(
        unpriced.map((row) => [
            `${row.provider}\u0000${row.model}\u0000${row.payer}`,
            row._count._all
        ])
    );
    const models = rows
        .map((row) => ({
            provider: row.provider,
            model: row.model,
            payer: row.payer as Payer,
            answers: row._count._all,
            inputTokens: row._sum.inputTokens ?? 0,
            outputTokens: row._sum.outputTokens ?? 0,
            costUsd: row._sum.costUsd ?? 0,
            unpriced: missing.get(`${row.provider}\u0000${row.model}\u0000${row.payer}`) ?? 0
        }))
        .sort((a, b) => b.inputTokens + b.outputTokens - (a.inputTokens + a.outputTokens));
    return {
        from: from.toISOString(),
        models,
        tools: tools.map((row) => ({ tool: row.tool, calls: row._sum.calls ?? 0 })),
        chats: chats.length
    };
}

/** What one chat has spent, every answer and compaction in it. */
export interface ThreadUsage {
    answers: number;
    inputTokens: number;
    outputTokens: number;
    /** The priced answers' cost; `unpriced` counts the answers left out. */
    costUsd: number;
    unpriced: number;
}

/** This person's spend in one of their chats. Owner-scoped: another person's
 *  chat sums to nothing. */
export async function polarThreadUsage(userId: string, threadId: string): Promise<ThreadUsage> {
    const where = { userId, threadId };
    const [totals, unpriced] = await Promise.all([
        prisma.polarUsage.aggregate({
            where,
            _count: { _all: true },
            _sum: { inputTokens: true, outputTokens: true, costUsd: true }
        }),
        prisma.polarUsage.count({ where: { ...where, costUsd: null } })
    ]);
    return {
        answers: totals._count._all,
        inputTokens: totals._sum.inputTokens ?? 0,
        outputTokens: totals._sum.outputTokens ?? 0,
        costUsd: totals._sum.costUsd ?? 0,
        unpriced
    };
}

export interface SharedKeySpender {
    userId: string;
    name: string;
    answers: number;
    tokens: number;
    costUsd: number;
}

export interface SharedKeySpend {
    from: string;
    answers: number;
    tokens: number;
    costUsd: number;
    unpriced: number;
    people: SharedKeySpender[];
}

/** How many people the administrator's list names. */
const SPENDERS_SHOWN = 10;

/** What Polar spent on the key this Polaris shares since the month began:
 *  totals and the people who spent the most. For the administrator. */
export async function sharedKeySpend(now = new Date()): Promise<SharedKeySpend> {
    const from = monthStart(now);
    const where = { payer: "instance", createdAt: { gte: from } };
    const [totals, unpriced, people] = await Promise.all([
        prisma.polarUsage.aggregate({
            where,
            _count: { _all: true },
            _sum: { inputTokens: true, outputTokens: true, costUsd: true }
        }),
        prisma.polarUsage.count({ where: { ...where, costUsd: null } }),
        prisma.polarUsage.groupBy({
            by: ["userId"],
            where,
            _count: { _all: true },
            _sum: { inputTokens: true, outputTokens: true, costUsd: true },
            orderBy: { _sum: { outputTokens: "desc" } },
            take: SPENDERS_SHOWN
        })
    ]);
    const names = new Map(
        (
            await prisma.user.findMany({
                where: { id: { in: people.map((row) => row.userId) } },
                select: { id: true, name: true, email: true }
            })
        ).map((user) => [user.id, user.name || user.email])
    );
    return {
        from: from.toISOString(),
        answers: totals._count._all,
        tokens: (totals._sum.inputTokens ?? 0) + (totals._sum.outputTokens ?? 0),
        costUsd: totals._sum.costUsd ?? 0,
        unpriced,
        people: people.map((row) => ({
            userId: row.userId,
            name: names.get(row.userId) ?? row.userId,
            answers: row._count._all,
            tokens: (row._sum.inputTokens ?? 0) + (row._sum.outputTokens ?? 0),
            costUsd: row._sum.costUsd ?? 0
        }))
    };
}

/**
 * What one second of a transcription weighs against a token ceiling: Gemini's
 * own audio rate (ai.google.dev/gemini-api/docs/audio, "each second of audio as
 * 32 tokens"), so dictation on the shared key moves the same budget a chat does.
 */
export const AUDIO_TOKENS_PER_SECOND = 32;

/** The subjects a chat answers to: the person and what they belong to. */
const CHAT_SUBJECTS: readonly LimitSubject[] = ["everyone", "user", "role", "group"];

/** A ceiling this person has reached, with the numbers the screen shows. */
export interface PolarLimitHit {
    used: number;
    amount: number;
    period: LimitPeriod;
}

/**
 * The first token ceiling this person has reached on the shared key, counting
 * transcriptions by their length, or null
 * when they may go on. Reads one table and stops when no rule is about tokens,
 * which is the common case. Windows roll, as the agent rules' do.
 */
export async function polarLimitReached(
    userId: string,
    now = Date.now()
): Promise<PolarLimitHit | null> {
    const rules = await prisma.agentUsageLimit.findMany({
        where: { metric: "tokens", subjectType: { in: [...CHAT_SUBJECTS] } }
    });
    if (rules.length === 0) return null;
    const member = await roleAndGroupIds(userId);
    for (const rule of rules) {
        if (!appliesToPerson(rule, userId, member)) continue;
        const period = rule.period as LimitPeriod;
        const spent = await prisma.polarUsage.aggregate({
            where: {
                userId,
                payer: "instance",
                createdAt: { gte: since(period, now) }
            },
            _sum: { inputTokens: true, outputTokens: true, audioSeconds: true }
        });
        const used =
            (spent._sum.inputTokens ?? 0) +
            (spent._sum.outputTokens ?? 0) +
            (spent._sum.audioSeconds ?? 0) * AUDIO_TOKENS_PER_SECOND;
        if (used >= rule.amount) return { used, amount: rule.amount, period };
    }
    return null;
}
