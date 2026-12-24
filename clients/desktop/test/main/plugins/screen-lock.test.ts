import { describe, expect, it } from "vitest";
import { watchScreenLock, type LockSource } from "@/main/plugins/screen-lock";

function fakeSource(reading: () => ReturnType<LockSource["getSystemIdleState"]>) {
    const listeners: Record<string, () => void> = {};
    const source: LockSource = { on: (event, listener) => void (listeners[event] = listener), getSystemIdleState: () => reading() };
    let tick = () => {};
    const every = (run: () => void) => ((tick = run), {});
    return { source, every, fire: (event: string) => listeners[event]!(), tick: () => tick() };
}

describe("the screen lock", () => {
    it("starts from what the system says and follows the lock events", () => {
        const seen: boolean[] = [];
        const fake = fakeSource(() => "active");
        watchScreenLock(fake.source, (locked) => seen.push(locked), fake.every, () => {});
        fake.fire("lock-screen");
        fake.fire("lock-screen");
        // A system whose reading does not say "locked" does not undo the event.
        fake.tick();
        fake.fire("unlock-screen");
        expect(seen).toEqual([false, true, false]);
    });

    it("finds a lock only the reading reports, and its end", () => {
        let state: ReturnType<LockSource["getSystemIdleState"]> = "active";
        const seen: boolean[] = [];
        const fake = fakeSource(() => state);
        watchScreenLock(fake.source, (locked) => seen.push(locked), fake.every, () => {});
        state = "locked";
        fake.tick();
        state = "unknown";
        fake.tick();
        state = "idle";
        fake.tick();
        expect(seen).toEqual([false, true, false]);
    });

    it("starts locked when the computer already is", () => {
        const seen: boolean[] = [];
        const fake = fakeSource(() => "locked");
        watchScreenLock(fake.source, (locked) => seen.push(locked), fake.every, () => {});
        expect(seen).toEqual([true]);
    });
});
