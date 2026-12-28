/**
 * `AbortSignal.any` for every runtime the clients run in.
 *
 * Older Android System WebViews (Chromium 113 on the test emulator) have no
 * `AbortSignal.any`, so code that calls it throws before it fetches anything.
 * Where the runtime has it, it is used; elsewhere one controller follows every
 * signal and aborts with the first one's reason. Client-safe.
 */

export function anySignal(signals: readonly AbortSignal[]): AbortSignal {
    const native = (AbortSignal as { any?: (signals: AbortSignal[]) => AbortSignal }).any;
    if (typeof native === "function") return native.call(AbortSignal, [...signals]);
    const controller = new AbortController();
    const done = signals.find((signal) => signal.aborted);
    if (done) {
        controller.abort(done.reason);
        return controller.signal;
    }
    const stop = () => {
        for (const signal of signals) signal.removeEventListener("abort", onAbort);
    };
    function onAbort(this: AbortSignal) {
        stop();
        controller.abort(this.reason);
    }
    for (const signal of signals) signal.addEventListener("abort", onAbort, { once: true });
    return controller.signal;
}

/** `AbortSignal.timeout` where the runtime lacks it, with the same reason. */
export function timeoutSignal(ms: number): AbortSignal {
    const native = (AbortSignal as { timeout?: (ms: number) => AbortSignal }).timeout;
    if (typeof native === "function") return native.call(AbortSignal, ms);
    const controller = new AbortController();
    setTimeout(() => controller.abort(new DOMException("timed out", "TimeoutError")), ms);
    return controller.signal;
}
