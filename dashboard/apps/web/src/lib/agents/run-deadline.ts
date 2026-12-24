/** How long one run may take, and when Polaris stops waiting for it. */

/** Ceiling on one run. The runtime has its own, lower by default; this is the
 *  backstop that stops a wedged job holding a runner for a day. */
export const TIMEOUT_MINUTES = 60;

/** After the job's own ceiling, so a run cut at the limit still closes out its calls. */
const GRACE_MS = 5 * 60_000;

/** When a run's key stops working whatever the run says: its ceiling plus a grace. */
export function runKeyExpiry(startedAt: Date): Date {
    return new Date(startedAt.getTime() + TIMEOUT_MINUTES * 60_000 + GRACE_MS);
}
