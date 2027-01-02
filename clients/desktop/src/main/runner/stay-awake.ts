/**
 * Keeps this computer from going to sleep while an agent works on it, so a task
 * left for the night is not found half done. The screen may still turn off.
 *
 * Work is what the agent shows: a tool redraws its screen all the time it is
 * busy and is quiet while it waits. A session that never asks gets longer, on
 * mains power only, since it may be waiting for its plan's limit to reset.
 */

import type { RunnerFrame, ServerFrame } from "./connection";

/** After the last sign of work. */
export const QUIET_MS = 10 * 60_000;
/** The same for a session that never asks: past a plan's five-hour window. */
export const UNATTENDED_MS = 6 * 60 * 60_000;
const LOOK_MS = 60_000;

export interface AwakeDeps {
    /** Asks the system not to sleep; answers how to let it again. */
    readonly hold: () => () => void;
    readonly onBattery: () => boolean;
    readonly now?: () => number;
    readonly every?: (run: () => void, ms: number) => () => void;
}

const everyInterval = (run: () => void, ms: number) => {
    const timer = setInterval(run, ms);
    timer.unref?.();
    return () => clearInterval(timer);
};

export class StayAwake {
    /** When each session, or the chat, last showed work. */
    readonly #worked = new Map<string, number>();
    readonly #unattended = new Set<string>();
    #release: (() => void) | null = null;
    #stop: (() => void) | null = null;

    constructor(private readonly deps: AwakeDeps) {}

    #now(): number {
        return (this.deps.now ?? Date.now)();
    }

    get holding(): boolean {
        return this.#release !== null;
    }

    /** A frame the server sent: how a session asks, and that it has work. */
    command(frame: ServerFrame): void {
        if (frame.type === "session.start" || frame.type === "session.settings") {
            if (frame.permissionMode === "full" || frame.permissionMode === "auto") this.#unattended.add(frame.sessionId);
            else if (frame.permissionMode) this.#unattended.delete(frame.sessionId);
        }
        if (frame.type === "session.start" || frame.type === "prompt") this.#touch(frame.sessionId);
        if (frame.type === "session.stop") this.#end(frame.sessionId);
    }

    /** A frame of work on its way to the server, sent or not. */
    sent(frame: RunnerFrame): void {
        if (frame.type === "session.ended") return this.#end(frame.sessionId);
        this.#touch("sessionId" in frame && typeof frame.sessionId === "string" ? frame.sessionId : "chat");
    }

    /** Nothing is held any more: the app left this Polaris. */
    clear(): void {
        this.#worked.clear();
        this.#unattended.clear();
        this.#look();
    }

    #touch(key: string): void {
        this.#worked.set(key, this.#now());
        if (!this.#release) this.#look();
    }

    #end(key: string): void {
        this.#worked.delete(key);
        this.#unattended.delete(key);
        this.#look();
    }

    #look(): void {
        const now = this.#now();
        const mains = this.#unattended.size > 0 && !this.deps.onBattery();
        const busy = [...this.#worked].some(([key, at]) => now - at < (mains && this.#unattended.has(key) ? UNATTENDED_MS : QUIET_MS));
        if (busy && !this.#release) {
            this.#release = this.deps.hold();
            this.#stop = (this.deps.every ?? everyInterval)(() => this.#look(), LOOK_MS);
        } else if (!busy && this.#release) {
            this.#release();
            this.#stop?.();
            this.#release = this.#stop = null;
        }
    }
}
