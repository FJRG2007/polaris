/**
 * Work a request starts and nobody waits for: delivering a task to its agent,
 * sweeping a queue, handling what a hook reported.
 *
 * Next's own `after()` begins it when the response closes, and listens for
 * that only once it is called. A browser tab closed while the action was still
 * running, or a hook that stopped waiting, closed it before then: the event
 * had already passed and the work never ran, with nothing logged. A task
 * handed over by somebody who closed the page at once sat there all night.
 * So the work also begins on its own a moment later, and only once.
 */

import { after } from "next/server";

/** How long the response gets to close before the work stops waiting for it. */
const WAIT_MS = 3_000;

/** Runs `work` once the response is sent, or shortly after this call when the
 *  other side has already gone. Must be called inside a request. */
export function afterResponse(work: () => unknown): void {
    let begun = false;
    const once = async (): Promise<void> => {
        if (begun) return;
        begun = true;
        clearTimeout(timer);
        await work();
    };
    const timer = setTimeout(() => {
        once().catch((error: unknown) => console.error("polaris: work after a response failed", error));
    }, WAIT_MS);
    timer.unref();
    after(once);
}
