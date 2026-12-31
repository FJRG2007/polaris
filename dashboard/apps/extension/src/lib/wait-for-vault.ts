/**
 * Waiting for the vault to open, from a page.
 *
 * Nothing tells a page that the vault was unlocked: the popup is another window,
 * it may be opened from the toolbar rather than the bar's button, and the page
 * that drew the bar may not be the one the form was sent from. So a bar that says
 * "Unlock Polaris" asks from the moment it is on screen until the answer changes.
 */

export const LOOK_MS = 1500;
/** As long as the worker holds what is waiting. */
export const WAIT_MS = 5 * 60 * 1000;

/** Ask `look` until it answers true. Returns the way to stop. */
export function waitForVault(look: () => Promise<boolean>): () => void {
    const started = Date.now();
    let busy = false;
    const timer = setInterval(() => {
        if (Date.now() - started > WAIT_MS) return clearInterval(timer);
        if (busy) return;
        busy = true;
        void look()
            .then((done) => {
                if (done) clearInterval(timer);
            })
            .finally(() => {
                busy = false;
            });
    }, LOOK_MS);
    return () => clearInterval(timer);
}
