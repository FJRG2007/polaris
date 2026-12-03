/**
 * Which engine runs a Polar Code session: the person's setting ("Automatic",
 * Polaris native, or one of the coding CLIs), the composer's override for one
 * session, and what the pick can actually run on.
 *
 * Automatic keeps today's behavior - `resolveCodeEngine()` in
 * code-sources.ts - until `NATIVE_SESSIONS_ENABLED` is turned on, after which
 * it sends API keys and Polar's own providers to the native engine and keeps
 * subscriptions and machine sign-ins on their vendor's CLI.
 *
 * An engine that cannot run the pick is listed with the reason, never offered
 * and then refused; and the server resolves the choice again on every start
 * (`engineFor`), falling back to Automatic when a stored choice no longer
 * fits. Pure and client-safe.
 */

import { z } from "zod";
import type { CodeSource } from "@/lib/polar/agents/code-sources";

/**
 * The rollout switch, on. A model paid by an API key - a linked key or one of
 * Polar's own providers (Numes, Venice, any key provider) - always runs on
 * Polaris's own agent, with Polar's tools; a coding CLI (OpenCode and the
 * rest) only ever runs a subscription or a machine's own sign-in, which only
 * the vendor's tool can use. The owner's decision of 2026-12-03, after an
 * API-key model was sent to OpenCode and sat on "Starting" through OpenCode's
 * own first start (BUG-0279). Off, Automatic resolves exactly as
 * `resolveCodeEngine()` does; kept as a switch so the tests can say both.
 */
export const NATIVE_SESSIONS_ENABLED = true;

/**
 * Whether the native engine can be started yet: its bundle, catalog row and
 * launch are wired (`lib/agents/native-launch.ts`, the boot's
 * `INSTALL_NATIVE`). While false, "Polaris native" is listed but disabled
 * with that reason.
 */
export const NATIVE_RUNTIME_READY = true;

/** Where a session runs, as the start names it. */
export type EnginePlace = "local" | "host" | "computer";

/**
 * Whether the native engine starts on this placement. Containers and enrolled
 * servers boot it themselves; a person's computer only when its desktop app
 * announces the runner feature `native-agent` (`computerNative`), since it is
 * the desktop app that fetches the bundle, checks its digest and starts it.
 * An older app keeps the engine disabled there, with the update as the reason.
 */
export function nativeRunsOn(place: EnginePlace | null | undefined, computerNative: boolean = false): boolean {
    return place !== "computer" || computerNative;
}

/** The native engine's id, beside the catalog's CLI ids. */
export const NATIVE_ENGINE = "polaris-native";
/** The stored value for Automatic is null; this is how the client names it. */
export const AUTO_ENGINE = "auto";

/** A stored or sent choice: Automatic, native, or a catalog CLI id. */
export const sessionEngineSchema = z
    .string()
    .trim()
    .min(1)
    .max(40)
    .regex(/^[a-z0-9][a-z0-9-]*$/);

export type EngineDisabledReason = "notReady" | "cannotServe" | "notInstalled" | "notOnComputer" | "nativeOnly";

export interface EngineOption {
    readonly id: string;
    readonly disabled: EngineDisabledReason | null;
}

type SourceFacts = Pick<CodeSource, "key" | "kind" | "engines">;

/** Whether the native engine can run this source at all: a linked API key or
 *  Polar's own providers. Never a subscription or a machine's own sign-in,
 *  which only the vendor's tool can use, and never the deployment's
 *  environment (`server:<engine>`), whose credential may be either and lives
 *  only in that CLI's environment. */
export function nativeCanServe(source: SourceFacts): boolean {
    return source.kind === "apiKey" || source.kind === "polar";
}

/** The CLIs that can run this source, preferred first, without Polar's chat runtime. */
function cliEngines(source: SourceFacts): string[] {
    return source.engines.filter((engine) => engine !== "polar");
}

/**
 * Every engine the menu lists for a pick, each enabled or with the reason it
 * is not. `known` is every CLI id the catalog knows; `installed` the ones
 * present on the placement, or null when that is not known (a fresh container
 * installs its CLI, so nothing is disabled for it).
 */
export function engineOptions(
    source: SourceFacts,
    known: readonly string[],
    installed: ReadonlySet<string> | null,
    nativeReady: boolean = NATIVE_RUNTIME_READY,
    /** Where the session would run; null when not chosen yet. */
    place: EnginePlace | null = null,
    /** On a computer: whether its desktop app starts the native agent. */
    computerNative: boolean = false
): EngineOption[] {
    const serving = new Set(cliEngines(source));
    // A key-paid model is native's alone once the switch is on: no CLI is
    // offered for it, with that reason rather than hidden.
    const nativeOnly = NATIVE_SESSIONS_ENABLED && nativeReady && nativeCanServe(source);
    const native: EngineOption = {
        id: NATIVE_ENGINE,
        disabled: !nativeCanServe(source)
            ? "cannotServe"
            : !nativeReady
              ? "notReady"
              : !nativeRunsOn(place, computerNative)
                ? "notOnComputer"
                : null
    };
    const clis = [...new Set([...cliEngines(source), ...known])].filter((id) => id !== NATIVE_ENGINE).map(
        (id): EngineOption => ({
            id,
            disabled: nativeOnly
                ? "nativeOnly"
                : !serving.has(id)
                  ? "cannotServe"
                  : installed && !installed.has(id)
                    ? "notInstalled"
                    : null
        })
    );
    return [native, ...clis];
}

/**
 * The engine Automatic picks today, and after the switch. `fallback` is what
 * `resolveCodeEngine()` already chose.
 */
export function automaticEngine(
    source: SourceFacts,
    fallback: string,
    enabled: boolean = NATIVE_SESSIONS_ENABLED,
    nativeReady: boolean = NATIVE_RUNTIME_READY,
    place: EnginePlace | null = null,
    computerNative: boolean = false
): string {
    return enabled && nativeReady && nativeRunsOn(place, computerNative) && nativeCanServe(source) ? NATIVE_ENGINE : fallback;
}

/**
 * The engine a start runs on. A key-paid model runs on the native engine,
 * whatever a setting or an override names (`NATIVE_SESSIONS_ENABLED`) - on a
 * computer whose app predates it too, where the start is refused with the
 * update as the reason rather than handed to a CLI. Otherwise the session's
 * override, else the person's setting, when that engine is enabled for the
 * pick; Automatic otherwise.
 */
export function engineFor(input: {
    readonly source: SourceFacts;
    /** What `resolveCodeEngine()` chose. */
    readonly fallback: string;
    readonly setting: string | null;
    readonly override: string | null;
    readonly known: readonly string[];
    readonly installed: ReadonlySet<string> | null;
    readonly enabled?: boolean;
    readonly nativeReady?: boolean;
    /** Where the session runs; null when the start names none. */
    readonly place?: EnginePlace | null;
    /** On a computer: whether its desktop app starts the native agent. */
    readonly computerNative?: boolean;
}): string {
    const nativeReady = input.nativeReady ?? NATIVE_RUNTIME_READY;
    const place = input.place ?? null;
    const computerNative = input.computerNative ?? false;
    if ((input.enabled ?? NATIVE_SESSIONS_ENABLED) && nativeReady && nativeCanServe(input.source)) return NATIVE_ENGINE;
    const options = engineOptions(input.source, input.known, input.installed, nativeReady, place, computerNative);
    const usable = (id: string | null) =>
        id && id !== AUTO_ENGINE && options.some((option) => option.id === id && option.disabled === null) ? id : null;
    return (
        usable(input.override) ??
        usable(input.setting) ??
        automaticEngine(input.source, input.fallback, input.enabled ?? NATIVE_SESSIONS_ENABLED, nativeReady, place, computerNative)
    );
}
