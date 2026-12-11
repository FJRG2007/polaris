/**
 * Whether this computer is locked (Win+L, the macOS lock, a Linux session's
 * lock), told to the device plugins so a device's screen can stop showing
 * what it shows. Electron's `lock-screen` and `unlock-screen` events answer at
 * once on Windows and macOS; `getSystemIdleState` reports "locked" where the
 * system says so, and is read every few seconds to catch a lock the events do
 * not report (most Linux desktops) and to settle on the truth if an event is
 * missed.
 */

/** How often the lock is read again besides the events. */
export const LOCK_POLL_MS = 3_000;

export interface LockSource {
    on(event: "lock-screen" | "unlock-screen", listener: () => void): void;
    getSystemIdleState(idleThreshold: number): "active" | "idle" | "locked" | "unknown";
}

/** Calls `changed` with every change of the lock, starting from what it is now. Answers a function that stops watching. */
export function watchScreenLock(source: LockSource, changed: (locked: boolean) => void, every: (run: () => void, ms: number) => { unref?(): void } & object = setInterval, stop: (timer: object) => void = (timer) => clearInterval(timer as ReturnType<typeof setInterval>)): () => void {
    let locked: boolean | null = null;
    // A lock the reading found is one the reading may end; one the events
    // reported waits for `unlock-screen`, since not every system's reading
    // says "locked" while it is.
    let foundByReading = false;
    const tell = (next: boolean) => {
        if (next === locked) return;
        locked = next;
        changed(next);
    };
    const read = () => {
        let state: ReturnType<LockSource["getSystemIdleState"]>;
        try {
            state = source.getSystemIdleState(1);
        } catch {
            return;
        }
        if (state === "locked") {
            if (locked !== true) foundByReading = true;
            tell(true);
        } else if (state !== "unknown" && (locked === null || (locked && foundByReading))) {
            foundByReading = false;
            tell(false);
        }
    };
    source.on("lock-screen", () => {
        foundByReading = false;
        tell(true);
    });
    source.on("unlock-screen", () => {
        foundByReading = false;
        tell(false);
    });
    read();
    if (locked === null) tell(false);
    const timer = every(read, LOCK_POLL_MS);
    timer.unref?.();
    return () => stop(timer);
}
