/**
 * Whether a container that should be up keeps going down, and why.
 *
 * The engine starts a container again on its own, so from outside a service that dies
 * every minute reads as running at almost any moment. What gives it away is the count
 * of restarts the engine keeps: read once a minute, a count that went up is a run that
 * ended, and the reason is what the engine says of the last one while it is still down.
 *
 * Pure, so the rules are pinned by a test.
 */

import type { ContainerState } from "@polaris/deploy";

/** Why the last run ended, as far as the engine says. */
export const CRASH_REASONS = ["memory", "error", "killed", "stopped", "finished", "unknown"] as const;
export type CrashReason = (typeof CRASH_REASONS)[number];

/** `restarted`: it went down and is up again. `looping`: it does so again and again.
 *  `down`: it went down and nothing started it. */
export const CRASH_STATES = ["restarted", "looping", "down"] as const;
export type CrashState = (typeof CRASH_STATES)[number];

/** This many restarts in one spell is not bad luck. */
export const LOOP_RESTARTS = 3;
/** Up for this long since the last one, and the spell is over. */
export const STEADY_MS = 10 * 60_000;

/** A spell under way, as it was last left. */
export interface Spell {
    readonly state: CrashState;
    readonly reason: CrashReason;
    readonly exitCode: number | null;
    /** Restarts since it began. */
    readonly restarts: number;
    /** The engine's own count when it was last read. */
    readonly lastCount: number;
}

export type Verdict =
    /** Nothing to say: up as it should be, or not readable. */
    | { readonly kind: "fine" }
    /** The spell goes on exactly as it was. */
    | { readonly kind: "same" }
    /** It went down, for the first time or again. */
    | { readonly kind: "crashed"; readonly spell: Spell }
    /** It has stayed up long enough. */
    | { readonly kind: "over" };

/** The reason a run that has ended ended. */
export function reasonOf(state: ContainerState): CrashReason {
    if (state.oomKilled) return "memory";
    if (state.exitCode === undefined) return "unknown";
    if (state.exitCode === 0) return "finished";
    // 128 plus the signal: 9 is what nothing can refuse, 2 and 15 ask it to stop.
    if (state.exitCode === 137) return "killed";
    if (state.exitCode === 130 || state.exitCode === 143) return "stopped";
    return "error";
}

const isDown = (state: ContainerState) =>
    state.status === "exited" || state.status === "dead" || state.status === "restarting";

/**
 * What this reading says.
 *
 * `count` is the engine's count at the last reading of this container, null when it was
 * never read: a count alone says nothing about when. `wasDown` is whether the last
 * reading found it down as well, so one taken in the second a container is being
 * replaced is not an outage. `mayFinish` is a service set to be left alone once it has
 * done its work: one that ends well is done, not down.
 */
export function judge(
    spell: Spell | null,
    count: number | null,
    wasDown: boolean,
    state: ContainerState,
    now: Date,
    mayFinish = false
): Verdict {
    const before = spell?.lastCount ?? count;
    // A container made again starts its count over.
    const more = before === null ? 0 : Math.max(0, state.restartCount - before);
    if (mayFinish && state.status === "exited" && state.exitCode === 0)
        return { kind: spell ? "over" : "fine" };
    const down = isDown(state);
    const stays = down && state.status !== "restarting" && wasDown;

    if (more > 0 || (stays && spell?.state !== "down")) {
        const restarts = (spell?.restarts ?? 0) + more;
        // Only a run that is over has a reason; one seen after it started again keeps
        // the last reason known.
        const reason = down ? reasonOf(state) : (spell?.reason ?? "unknown");
        return {
            kind: "crashed",
            spell: {
                state: stays ? "down" : restarts >= LOOP_RESTARTS ? "looping" : "restarted",
                reason: reason === "unknown" ? (spell?.reason ?? reason) : reason,
                exitCode: down ? (state.exitCode ?? null) : (spell?.exitCode ?? null),
                restarts,
                lastCount: state.restartCount
            }
        };
    }
    if (!spell) return { kind: "fine" };
    if (down) return { kind: "same" };
    const started = state.startedAt ? Date.parse(state.startedAt) : Number.NaN;
    if (state.status === "running" && now.getTime() - started >= STEADY_MS) return { kind: "over" };
    return { kind: "same" };
}

/** What a program prints on its way out, when it says so. */
const SAYS_WHY =
    /\b(?:error|exception|fatal|panic(?:ked)?|segmentation fault|killed|cannot|refused|denied|not found|failed|traceback)\b/i;
/** The rest of a stack trace says where, not why. */
const STACK_FRAME = /^\s*(?:at\s+\S|File "|\.{3}\s+\d+\s+more|goroutine \d+)/;
const LINE_MAX = 300;

/** The line that best explains it among the last ones printed, or null. */
export function explainingLine(lines: readonly string[]): string | null {
    for (let at = lines.length - 1; at >= 0; at -= 1) {
        const line = (lines[at] ?? "").trim();
        if (!line || STACK_FRAME.test(line) || !SAYS_WHY.test(line)) continue;
        return line.length > LINE_MAX ? `${line.slice(0, LINE_MAX - 3)}...` : line;
    }
    return null;
}
