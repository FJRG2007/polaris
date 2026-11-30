/**
 * A Code session followed live from two tabs holds one connection between
 * them (BUG-0140). Over HTTP/1.1 a browser keeps six connections to one
 * address; a page already holds four shared streams, so a second tab's own
 * stream on the same session left no connection for any request and its
 * message never reached the session.
 *
 * A tab is a module instance (see test/notifications/shared-stream.test.ts),
 * so the second tab is the module imported again after `vi.resetModules()`.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/reachability", () => ({ noteStreamTrouble: () => undefined }));

type Listener = (event: { data: string }) => void;

class FakeEventSource {
    static opened: FakeEventSource[] = [];
    onmessage: Listener | null = null;
    onerror: (() => void) | null = null;
    onopen: (() => void) | null = null;
    closed = false;
    private readonly named = new Map<string, Listener[]>();

    constructor(readonly url: string) {
        FakeEventSource.opened.push(this);
    }

    addEventListener(name: string, listener: Listener): void {
        this.named.set(name, [...(this.named.get(name) ?? []), listener]);
    }

    /** The server sending `event: <name>` with `data`. */
    emit(name: string, data: string): void {
        for (const listener of this.named.get(name) ?? []) listener({ data });
    }

    close(): void {
        this.closed = true;
    }
}

class FakeChannel {
    static live: FakeChannel[] = [];
    onmessage: ((event: { data: unknown }) => void) | null = null;
    closed = false;

    constructor(readonly name: string) {
        FakeChannel.live.push(this);
    }

    postMessage(message: unknown): void {
        for (const peer of FakeChannel.live) {
            if (peer !== this && !peer.closed && peer.name === this.name) peer.onmessage?.({ data: message });
        }
    }

    close(): void {
        this.closed = true;
    }
}

/** Grants one holder per name; the others wait. */
class FakeLocks {
    private readonly held = new Set<string>();

    request(name: string, _options: unknown, callback: () => Promise<void>): Promise<void> {
        if (this.held.has(name)) return new Promise<void>(() => undefined);
        this.held.add(name);
        return Promise.resolve(callback()).then(() => {
            this.held.delete(name);
        });
    }
}

const SESSION = "4a1157c5-78e4-46a6-892f-b3a88a97303e";
const DRAFT = { id: "msg-fixture", from: 0, text: "Fixture answer" };

let stops: Array<() => void> = [];

/** A tab following the session: its own module instance and what it was told. */
async function tab(): Promise<{ changes: number; drafts: unknown[] }> {
    vi.resetModules();
    const { watchSession } = await import("@/components/polar/session-watch");
    const seen = { changes: 0, drafts: [] as unknown[] };
    stops.push(
        watchSession(
            SESSION,
            "user-fixture",
            () => seen.changes++,
            (frame) => seen.drafts.push(frame)
        )
    );
    await Promise.resolve();
    await Promise.resolve();
    return seen;
}

function open(): FakeEventSource[] {
    return FakeEventSource.opened.filter((source) => !source.closed);
}

beforeEach(() => {
    FakeEventSource.opened = [];
    FakeChannel.live = [];
    stops = [];
    vi.stubGlobal("EventSource", FakeEventSource);
    vi.stubGlobal("BroadcastChannel", FakeChannel);
    vi.stubGlobal("navigator", { locks: new FakeLocks() });
});

afterEach(() => {
    for (const stop of stops) stop();
    vi.unstubAllGlobals();
});

describe("a Code session open on two tabs", () => {
    it("holds one connection to its live stream between them", async () => {
        await tab();
        await tab();
        expect(open().map((source) => source.url)).toEqual([`/api/agents/sessions/${SESSION}/live`]);
    });

    it("tells both tabs of a change and of the answer being written", async () => {
        const first = await tab();
        const second = await tab();
        const [source] = open();
        source!.emit("change", "{}");
        source!.emit("draft", JSON.stringify(DRAFT));
        source!.emit("draft", "not json");
        for (const seen of [first, second]) {
            expect(seen.changes).toBe(1);
            expect(seen.drafts).toEqual([DRAFT]);
        }
    });
});
