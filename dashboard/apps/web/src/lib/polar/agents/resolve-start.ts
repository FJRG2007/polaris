/**
 * A session start's engine, resolved on the server from the (source, model)
 * the person picked - never a tool the client named. Shared by Polar Code and
 * Tasks' "give to an agent", so both refuse a pick that is not theirs alike.
 */

import * as core from "@polaris/core";
import { getTranslations } from "@/lib/i18n/request";
import type { SessionUser } from "@/lib/session";
import { polarPreferences } from "@/lib/polar/preferences";
import { agentOptionsFor } from "@/lib/agents/agent-readiness";
import { computerFor } from "@/lib/computers/computer-service";
import { engineFor, NATIVE_ENGINE, sessionEngineSchema, type EnginePlace } from "@/lib/polar/native/engine-choice";
import {
    codePickSchema,
    codeSourcesFor,
    isPolarSource,
    POLAR_KEYS_ENGINE,
    POLAR_RUNTIME,
    resolveCodeEngine,
    sourceForWork,
    accountSourceKey,
    machineSourceKey,
    polarSourceKey,
    type CodePick,
    type CodeSource
} from "@/lib/polar/agents/code-sources";

/** A start sent before Code was model-first named the tool and account; it is
 *  read as the source they meant, and the engine is resolved again. */
function legacyPick(body: Record<string, unknown>): CodePick | null {
    const cli = typeof body.cli === "string" ? body.cli : null;
    if (!cli) return null;
    const choice = core.sessionModelChoiceSchema.nullable().safeParse(body.modelChoice ?? null);
    const model = choice.success && choice.data ? choice.data : null;
    const source =
        typeof body.accountId === "string"
            ? accountSourceKey(body.accountId)
            : body.useMachineLogin === true
              ? machineSourceKey(cli)
              : cli === POLAR_KEYS_ENGINE && model
                ? polarSourceKey(model.provider)
                : `tool:${cli}`;
    return { source, provider: model?.provider ?? "", model: model?.model ?? null };
}

/** The placement a start names, or null for none (the start's own default). */
function placeOf(raw: unknown): EnginePlace | null {
    return raw === "local" || raw === "host" || raw === "computer" ? raw : null;
}

/**
 * The model a native session calls through Polaris's compatible API: the
 * picked model under the Polar provider that serves it (a Polar source names
 * its provider, any other source the pick's), paid as the source pays. Null
 * when the pick names no model.
 */
export function nativeModelChoice(
    source: Pick<CodeSource, "polarProvider" | "payer">,
    pick: Pick<CodePick, "provider" | "model">
): core.SessionModelChoice | null {
    const provider = source.polarProvider ?? pick.provider;
    if (!pick.model || !provider) return null;
    return { provider, model: pick.model, payer: source.payer ?? null };
}

/** The Polar source that is every provider: no model there is Automatic. */
const AUTOMATIC_PROVIDER = "auto";

/**
 * The model a source's "default model" stands for on the native engine, which
 * has no default of its own: the best one that provider lists for this person.
 * Sent as nothing it would be Automatic over every provider they have, and a
 * task started on one key would run on, and be paid by, another. "none" when
 * the provider lists no model.
 */
async function defaultNativeChoice(
    userId: string,
    source: Pick<CodeSource, "polarProvider" | "payer">,
    pick: Pick<CodePick, "provider">
): Promise<core.SessionModelChoice | "none" | null> {
    const provider = source.polarProvider ?? pick.provider;
    if (!provider || provider === AUTOMATIC_PROVIDER) return null;
    const [{ polarModelOptions }, { automaticCandidates, PLAIN_TURN }] = await Promise.all([
        import("@/lib/polar/models"),
        import("@/lib/polar/automatic")
    ]);
    const listed = (await polarModelOptions(userId)).filter((option) => option.provider === provider);
    const [best] = automaticCandidates(listed, { ...PLAIN_TURN, tools: true, agentic: true });
    return best ? { provider, model: best.model, payer: source.payer ?? null } : "none";
}

/** Every CLI id the catalog knows, for the engine choice. */
const KNOWN_ENGINES = core.AGENT_CLIS.map((cli) => cli.id);

/**
 * Whether the person's computer a start names runs Polaris's own agent: its
 * desktop app announced `native-agent`. False for anything else, and when it
 * cannot be read, which keeps the engine on its CLI there.
 */
async function computerRunsNative(userId: string, place: EnginePlace | null, runnerId: unknown): Promise<boolean> {
    if (place !== "computer" || typeof runnerId !== "string" || !runnerId) return false;
    try {
        return (await computerFor(userId, runnerId))?.nativeAgent ?? false;
    } catch (error) {
        console.error("[polar] computer capabilities unreadable", error);
        return false;
    }
}

/** The person's stored engine; Automatic when it cannot be read, so a start
 *  never fails over a setting. */
async function engineSetting(userId: string): Promise<string | null> {
    try {
        return (await polarPreferences(userId)).sessionEngine;
    } catch (error) {
        console.error("[polar] session engine setting unreadable", error);
        return null;
    }
}

/**
 * The start body with the engine the pick resolves to, from this person's own
 * sources - never a tool the client named. An error when the pick is not one
 * of theirs any more.
 */
export async function resolvedStart(
    user: SessionUser,
    raw: Record<string, unknown>
): Promise<{ input: Record<string, unknown> } | { error: string }> {
    const {
        pick: rawPick,
        engine: rawEngine,
        cli: _cli,
        accountId: _account,
        useMachineLogin: _machine,
        modelChoice: _model,
        ...rest
    } = raw;
    let pick: CodePick | null = null;
    if (rawPick !== undefined && rawPick !== null) {
        const parsed = codePickSchema.safeParse(rawPick);
        if (!parsed.success) return { error: (await getTranslations("polar"))("code.noSource") };
        pick = parsed.data;
    } else {
        pick = legacyPick(raw);
    }
    // Nothing picked: the start action says what is missing.
    if (!pick) return { input: raw };
    const options = await agentOptionsFor(user.id);
    const sources = codeSourcesFor(options);
    const offered = new Set(options.map((option) => option.cli));
    const source = isPolarSource(pick.source)
        ? {
              key: pick.source,
              kind: "polar" as const,
              engines: [POLAR_RUNTIME, POLAR_KEYS_ENGINE].filter(
                  (engine) => engine === POLAR_RUNTIME || offered.has(engine)
              ),
              accountId: null,
              machine: false,
              payer: null,
              polarProvider: pick.source.slice("polar:".length)
          }
        : pick.source.startsWith("tool:")
          ? sourceForWork(sources, pick.source.slice("tool:".length), null)
          : (sources.find((entry) => entry.key === pick.source) ?? null);
    // A Polar source with no model is Automatic, or its provider's default: the
    // native engine takes either, and only the other tools need one named.
    const resolved = !source
        ? null
        : isPolarSource(source.key) && !pick.model
          ? { cli: NATIVE_ENGINE, accountId: null, useMachineLogin: false, modelChoice: null }
          : resolveCodeEngine(source, { provider: pick.provider, model: pick.model }, { needsSession: true });
    if (!source || !resolved) return { error: (await getTranslations("polar"))("code.noSource") };
    // The person's engine, or this session's override from the composer;
    // either is honored only where it can run the pick, else Automatic.
    const override = sessionEngineSchema.safeParse(rawEngine);
    const place = placeOf(rest.place);
    const engine = engineFor({
        source,
        fallback: resolved.cli,
        setting: await engineSetting(user.id),
        override: override.success ? override.data : null,
        known: KNOWN_ENGINES,
        installed: null,
        place,
        computerNative: await computerRunsNative(user.id, place, rest.runnerId)
    });
    if (engine === NATIVE_ENGINE) {
        const modelChoice =
            nativeModelChoice(source, pick) ?? (await defaultNativeChoice(user.id, source, pick));
        if (modelChoice === "none") return { error: (await getTranslations("polar"))("code.noDefaultModel") };
        return {
            input: {
                ...rest,
                cli: NATIVE_ENGINE,
                // Nothing signs the native agent in: its model calls go through
                // Polaris with the session's token, on the person's own keys.
                accountId: null,
                useMachineLogin: false,
                modelChoice
            }
        };
    }
    // Another CLI that serves the source resolves its own model and sign-in.
    const chosen =
        engine === resolved.cli
            ? resolved
            : (resolveCodeEngine(
                  { ...source, engines: [engine, ...source.engines.filter((entry) => entry !== engine)] },
                  { provider: pick.provider, model: pick.model },
                  { needsSession: true }
              ) ?? resolved);
    return {
        input: {
            ...rest,
            cli: chosen.cli,
            accountId: chosen.accountId,
            useMachineLogin: chosen.useMachineLogin,
            modelChoice: chosen.modelChoice
        }
    };
}
