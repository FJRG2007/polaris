/**
 * A signal that aborts when any of `signals` does, with that signal's reason.
 * `AbortSignal.any` where the browser has it; the Android app's WebView before
 * Chrome 116 does not, and a page that called it there threw before it read
 * anything, so it is built by hand in that case.
 */
export function anySignal(signals: readonly AbortSignal[]): AbortSignal {
    if (typeof AbortSignal.any === "function") return AbortSignal.any([...signals]);
    const controller = new AbortController();
    const aborted = signals.find((signal) => signal.aborted);
    if (aborted) {
        controller.abort(aborted.reason);
        return controller.signal;
    }
    const stop = () => {
        for (const signal of signals) signal.removeEventListener("abort", onAbort);
    };
    function onAbort(this: AbortSignal) {
        stop();
        controller.abort(this.reason);
    }
    for (const signal of signals) signal.addEventListener("abort", onAbort);
    return controller.signal;
}
