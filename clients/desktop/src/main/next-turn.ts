/**
 * Synchronous main-process work split across turns of the event loop, so input,
 * IPC and timers are answered between the pieces.
 */

/** One turn of the event loop: input, IPC and timers are handled before the next item. */
export function nextTurn(): Promise<void> {
    return new Promise((resolve) => setImmediate(resolve));
}

/**
 * `work` for each item, one per turn of the event loop, until `stale` says a
 * newer pass replaced this one. Reading or writing a shortcut is a synchronous
 * shell call on the main process; a Start menu holds hundreds, and read all in
 * one go they held the window for seconds (`shortcut-icon.ts`, `launcher-apps.ts`;
 * docs/bugs/desktop-and-clients/BUG-0382). Free of Electron, for the tests.
 */
export async function eachInTurn<T>(
    items: readonly T[],
    work: (item: T) => void,
    stale: () => boolean = () => false,
    turn: () => Promise<void> = nextTurn
): Promise<void> {
    for (const item of items) {
        await turn();
        if (stale()) return;
        work(item);
    }
}
