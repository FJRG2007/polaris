"use server";

/**
 * The llama.cpp a model server runs: which build, whether a newer one is out, how
 * it updates, and what its loaded models measure. Administrators only, and never
 * while viewing as somebody else.
 */

import { z } from "zod";
import * as core from "@polaris/core";
import { requirePermission } from "@/lib/session";
import { getTranslations } from "@/lib/i18n/request";
import * as llama from "@/lib/polar/local-models/llama";
import * as service from "@/lib/polar/server-models/service";
import * as ollama from "@/lib/polar/local-models/ollama-updates";
import * as engines from "@/lib/polar/local-models/engine-service";
import * as releases from "@/lib/polar/local-models/engine-releases";

export interface EngineStatusView {
    readonly policy: releases.EnginePolicy;
    readonly current: string;
    readonly newest: string | null;
    readonly change: "updated" | "rolled_back" | null;
    readonly changedAt: string | null;
    readonly previous: string | null;
    /** The server's Ollama on the same channel; null when its image is its owner's own. */
    readonly ollama: {
        readonly policy: releases.EnginePolicy;
        readonly current: string;
        readonly newest: string | null;
        readonly change: "updated" | "rolled_back" | null;
    } | null;
    readonly loaded: readonly string[];
    readonly measured: readonly {
        tag: string;
        build: string;
        tokensPerSecond: number;
        ttftMs: number;
        memoryBytes: number | null;
    }[];
}

/** A newer check this soon after the last one adds nothing and spends the release list's allowance. */
const CHECK_EVERY_MS = 10 * 60_000;
let checkedAt = 0;

async function engineFor(serverId: unknown) {
    const user = await requirePermission("system.manage");
    const parsed = core.serverIdSchema.safeParse(serverId);
    if (!parsed.success || user.viewingAs) return null;
    return service.engineOn(parsed.data);
}

/** Null when the server has no model server, or this person may not manage it. */
export async function engineStatusAction(serverId: unknown): Promise<EngineStatusView | null> {
    const engine = await engineFor(serverId);
    if (!engine) return null;
    const [channel, known, measured, runners] = await Promise.all([
        engines.channelOf(engine.id),
        engines.knownReleases(),
        engines.benchmarksOf(engine.id),
        llama.runnersOn(engine.id)
    ]);
    const own = await ollama.ollamaStatus(engine).catch(() => null);
    const change =
        channel.change === "updated" || channel.change === "rolled_back" ? channel.change : null;
    return {
        policy: channel.policy,
        current: releases.settledBuild(channel),
        newest: releases.offeredBuild(channel, known),
        change,
        changedAt: channel.changedAt?.toISOString() ?? null,
        previous: channel.previousBuild,
        ollama: own
            ? {
                  policy: own.policy,
                  current: own.current,
                  newest: own.newest,
                  change:
                      own.change === "updated" || own.change === "rolled_back" ? own.change : null
              }
            : null,
        loaded: runners.filter((runner) => runner.status === "ready").map((runner) => runner.tag),
        measured: measured.map(({ tag, build, tokensPerSecond, ttftMs, memoryBytes }) => ({
            tag,
            build,
            tokensPerSecond,
            ttftMs,
            memoryBytes: memoryBytes ?? null
        }))
    };
}

const stepSchema = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("policy"), policy: z.enum(releases.ENGINE_POLICIES) }).strict(),
    z.object({ kind: z.literal("update") }).strict(),
    z.object({ kind: z.literal("check") }).strict(),
    z.object({ kind: z.literal("ollama-policy"), policy: z.enum(releases.ENGINE_POLICIES) }).strict(),
    z.object({ kind: z.literal("ollama-update") }).strict(),
    z.object({ kind: z.literal("measure"), tag: z.string().min(1).max(240) }).strict()
]);
export type EngineStep = z.infer<typeof stepSchema>;

export async function engineStepAction(
    serverId: unknown,
    step: unknown
): Promise<{ error?: string }> {
    const engine = await engineFor(serverId);
    const t = await getTranslations("polar");
    const parsed = stepSchema.safeParse(step);
    if (!engine || !parsed.success) return { error: t("localEngine.failed.step") };
    try {
        const wanted = parsed.data;
        if (wanted.kind === "policy") await engines.setPolicy(engine.id, wanted.policy);
        if (wanted.kind === "update" && !(await engines.applyOffered(engine.id)))
            return { error: t("localEngine.failed.step") };
        if (wanted.kind === "check" && Date.now() - checkedAt >= CHECK_EVERY_MS) {
            await engines.checkEngineReleases();
            checkedAt = Date.now();
        }
        if (wanted.kind === "ollama-policy")
            await ollama.setOllamaPolicy(engine.id, wanted.policy);
        // Redeploys and checks, which takes minutes: the card reads how it ended.
        if (wanted.kind === "ollama-update")
            void ollama
                .updateOllama(engine, engine.ownerId)
                .catch((error) => console.warn("polar: could not update Ollama", error));
        if (wanted.kind === "measure" && !(await llama.benchmarkRunner(engine, wanted.tag)))
            return { error: t("localEngine.failed.measure") };
        return {};
    } catch (error) {
        console.error("polar: a step on a model engine failed:", error);
        const key = parsed.data.kind === "check" ? "check" : "step";
        return { error: t(`localEngine.failed.${key}`) };
    }
}
