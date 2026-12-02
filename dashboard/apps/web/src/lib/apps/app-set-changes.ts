/**
 * One signal for "what the installed apps bring changed": an app was installed
 * or uninstalled, or a manifest it was registered from changed (an update).
 * What keeps a copy of that somewhere this process cannot recompute on the next
 * read - an MCP client's cached `tools/list` - listens here and is told at once,
 * with no restart.
 *
 * Client-safe and dependency-free: the install and catalog paths that fire it
 * are imported everywhere, and a listener pulls in whatever it needs itself.
 */

type Listener = () => void;

const listeners = ((globalThis as Record<symbol, unknown>)[Symbol.for("polaris.app-set-listeners")] ??=
    new Set()) as Set<Listener>;

/** Be told whenever the installed apps or their manifests change. Returns the way to stop. */
export function onAppSetChanged(listener: Listener): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

/** Say the installed apps or their manifests changed. A listener that throws never stops the others. */
export function appSetChanged(): void {
    for (const listener of [...listeners]) {
        try {
            listener();
        } catch (caught) {
            console.error("polaris: an app-set listener failed:", caught);
        }
    }
}
