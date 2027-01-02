import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

class FakeEventSource {
    static opened: FakeEventSource[] = [];
    readyState = 0;
    closed = false;
    onopen: (() => void) | null = null;
    onerror: (() => void) | null = null;
    private readonly listeners = new Map<string, (event: { data: string }) => void>();

    constructor(readonly url: string) {
        FakeEventSource.opened.push(this);
    }

    addEventListener(name: string, listener: (event: { data: string }) => void): void {
        this.listeners.set(name, listener);
    }

    emit(name: string, data: string): void {
        this.listeners.get(name)?.({ data });
    }

    close(): void {
        this.closed = true;
    }
}

const CHAT = "/api/chat/stream";
const MAIL = "/api/mail/stream";

const feedsOf = (url: string) => new URL(url, "http://polaris.test").searchParams.getAll("feed");
const turn = () => vi.advanceTimersByTime(0);

beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    FakeEventSource.opened = [];
    vi.stubGlobal("EventSource", FakeEventSource);
});

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

describe("the feeds of a tab over one connection", () => {
    it("opens one connection for what is followed together, and hands each its own frames", async () => {
        const { openFeed } = await import("@/lib/live/mux");
        const chat = openFeed(CHAT);
        const mail = openFeed(MAIL);
        const heard: string[] = [];
        chat.onmessage = (event) => heard.push(`chat ${event.data}`);
        mail.onmessage = (event) => heard.push(`mail ${event.data}`);
        turn();

        expect(FakeEventSource.opened).toHaveLength(1);
        const [connection] = FakeEventSource.opened;
        expect(feedsOf(connection!.url)).toEqual([CHAT, MAIL]);
        connection!.emit("f1", "b");
        connection!.emit("f0", "a");
        expect(heard).toEqual(["mail b", "chat a"]);
    });

    it("connects again without a feed nobody follows, and closes after the last", async () => {
        const { openFeed } = await import("@/lib/live/mux");
        const chat = openFeed(CHAT);
        const mail = openFeed(MAIL);
        turn();
        mail.close();
        turn();

        const [first, second] = FakeEventSource.opened;
        expect(first!.closed).toBe(true);
        expect(feedsOf(second!.url)).toEqual([CHAT]);
        chat.close();
        turn();
        expect(second!.closed).toBe(true);
        expect(FakeEventSource.opened).toHaveLength(2);
    });

    it("tells a late follower of an open feed that it is open, without connecting again", async () => {
        const { openFeed } = await import("@/lib/live/mux");
        openFeed(CHAT);
        turn();
        FakeEventSource.opened[0]!.readyState = 1;
        const late = openFeed(CHAT);
        const opened = vi.fn();
        late.onopen = opened;
        turn();

        expect(opened).toHaveBeenCalledTimes(1);
        expect(FakeEventSource.opened).toHaveLength(1);
    });

    it("tells only the refused feed's follower", async () => {
        const { openFeed } = await import("@/lib/live/mux");
        const chat = openFeed(CHAT);
        const mail = openFeed(MAIL);
        const failed = vi.fn();
        const fine = vi.fn();
        mail.onerror = failed;
        chat.onerror = fine;
        turn();
        FakeEventSource.opened[0]!.emit("refused", "1");

        expect(failed).toHaveBeenCalledTimes(1);
        expect(fine).not.toHaveBeenCalled();
    });
});

describe("a connection the browser gave up on (a web container being replaced)", () => {
    it("is opened again by itself, and its followers are told it is open", async () => {
        const { openFeed } = await import("@/lib/live/mux");
        const chat = openFeed(CHAT);
        const opened = vi.fn();
        chat.onopen = opened;
        turn();
        const first = FakeEventSource.opened[0]!;
        first.readyState = 2;
        first.onerror!();
        vi.advanceTimersByTime(1_000);

        expect(FakeEventSource.opened).toHaveLength(2);
        FakeEventSource.opened[1]!.onopen!();
        expect(opened).toHaveBeenCalledTimes(1);
    });

    it("is left to the browser while it is still retrying", async () => {
        const { openFeed } = await import("@/lib/live/mux");
        openFeed(CHAT);
        turn();
        FakeEventSource.opened[0]!.onerror!();
        vi.advanceTimersByTime(60_000);

        expect(FakeEventSource.opened).toHaveLength(1);
    });
});
