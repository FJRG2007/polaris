/**
 * How long a session may say "Starting" before Polaris says why instead.
 *
 * A session used to be able to sit on "Starting" for six hours: the only thing
 * that ever ended one was the silence sweep, which waits that long and then
 * fails only a session whose terminal is gone. A start lost to a restart of
 * the dashboard, a boot that hung inside its container, and an agent that
 * never came up all looked the same on screen - a word that never changed,
 * with nothing to read and nothing to press (BUG-0279).
 *
 * Three bounds, each with the sentence it ends on:
 * - the start call itself (`START_TIMEOUT_MS`): container, placement and
 *   claim, which take seconds, are given minutes and then refused;
 * - a start that never got a machine (`ORPHANED_AFTER_MS`): no start can
 *   still be running past its own timeout, so a row in that state was lost -
 *   the dashboard restarted under it - and is failed;
 * - a boot that got a machine but whose agent never came up
 *   (`BOOT_DEADLINE_MS`): failed with the last step its boot printed.
 *
 * Pure, so the verdicts are asserted in a test.
 */

/** The longest a start call may take before it is refused. A fresh image
 *  pull on a slow line is the slowest thing in it. */
export const START_TIMEOUT_MS = 10 * 60 * 1000;

/** When a session that still has no machine was lost rather than slow: past
 *  any start's own timeout, with a sweep's worth of margin. */
export const ORPHANED_AFTER_MS = START_TIMEOUT_MS + 60 * 1000;

/** How long an agent has to come up once its machine exists: a clone, an
 *  install and the agent's own first start, on a slow network. */
export const BOOT_DEADLINE_MS = 15 * 60 * 1000;

export const BOOT_DEADLINE_MINUTES = BOOT_DEADLINE_MS / 60_000;
export const START_TIMEOUT_MINUTES = START_TIMEOUT_MS / 60_000;

/** On a session that never got a machine because its start was lost. */
export const START_LOST =
    "This session never got a machine: Polaris was interrupted while starting it. Send a message to start it again.";

/** On a session whose start call ran past `START_TIMEOUT_MS`. */
export const START_TIMED_OUT = `The machine for this session took more than ${START_TIMEOUT_MINUTES} minutes to come up, so Polaris stopped waiting. Send a message to try again.`;

/** The longest boot step quoted back. */
const STEP_MAX = 200;

/**
 * What a stalled boot ends on: the bound, and the last step its boot printed
 * when there is one. Only the boot script's own lines (`polaris: ...`) are
 * quoted - they were written to be read; anything else on a terminal is a
 * tool's output and stays off the session.
 */
export function bootStalled(screen: string): string {
    const step = lastBootLine(screen);
    const said = `The agent did not come up within ${BOOT_DEADLINE_MINUTES} minutes, so Polaris stopped the session. Send a message to try again.`;
    return step ? `${said} Last step: ${step}` : said;
}

/** The last `polaris: ` line of a screen, capitalized, or null. */
export function lastBootLine(screen: string): string | null {
    const line = screen
        .split("\n")
        .map((entry) => entry.trim())
        .filter((entry) => entry.startsWith("polaris: "))
        .map((entry) => entry.slice("polaris: ".length).trim())
        .filter(Boolean)
        .at(-1);
    if (!line) return null;
    // eslint-disable-next-line no-control-regex
    const clean = line.replace(/[\u0000-\u001F\u007F-\u009F]/g, "").slice(0, STEP_MAX);
    return clean.charAt(0).toUpperCase() + clean.slice(1);
}

/** Reject with `refusal()` when `work` has not settled within `ms`. The work
 *  itself is not canceled: whatever it leaves behind is the caller's to
 *  tidy, which is why a late finish has to check it still matters. */
export function withDeadline<T>(work: Promise<T>, ms: number, refusal: () => Error): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(refusal()), ms);
    });
    return Promise.race([work, deadline]).finally(() => clearTimeout(timer));
}
