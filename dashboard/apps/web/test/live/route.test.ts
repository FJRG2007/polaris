import { beforeEach, describe, expect, it, vi } from "vitest";

const reader = vi.hoisted(() => vi.fn());
const handlers = vi.hoisted(() => ({ access: vi.fn(), chat: vi.fn(), mail: vi.fn(), notifications: vi.fn() }));

vi.mock("@/lib/session", () => ({ backgroundUser: reader }));
vi.mock("@/app/api/access/stream/route", () => ({ GET: handlers.access }));
vi.mock("@/app/api/chat/stream/route", () => ({ GET: handlers.chat }));
vi.mock("@/app/api/mail/stream/route", () => ({ GET: handlers.mail }));
vi.mock("@/app/api/notifications/stream/route", () => ({ GET: handlers.notifications }));

const { GET } = await import("@/app/api/live/route");

function answering(...chunks: string[]): Response {
    const encoder = new TextEncoder();
    return new Response(
        new ReadableStream<Uint8Array>({
            start(controller) {
                for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
                controller.close();
            }
        })
    );
}

function ask(...feeds: string[]): Promise<Response> {
    const query = feeds.map((feed) => `feed=${encodeURIComponent(feed)}`).join("&");
    return GET(new Request(`http://polaris.test/api/live?${query}`, { headers: { cookie: "s=1" } }));
}

beforeEach(() => {
    vi.resetAllMocks();
    reader.mockResolvedValue({ id: "reader" });
});

describe("GET /api/live", () => {
    it("hands each feed the request's cookies and names its frames, split anywhere", async () => {
        handlers.chat.mockResolvedValue(answering(":ok\n\ndata: {\"a\"", ":1}\n\n:\n\n"));
        handlers.mail.mockResolvedValue(new Response(null, { status: 403 }));

        const response = await ask("/api/chat/stream", "/api/mail/stream");
        const text = await response.text();

        expect(response.headers.get("content-type")).toContain("text/event-stream");
        expect(text).toContain("event: refused\ndata: 1\n\n");
        expect(text).toContain("event: f0\ndata: {\"a\":1}\n\n");
        expect(text).not.toContain("event: f0\n:");
        const [asked] = handlers.chat.mock.calls[0] as [Request];
        expect(asked.headers.get("cookie")).toBe("s=1");
        expect(new URL(asked.url).pathname).toBe("/api/chat/stream");
    });

    it("answers as the feed did when none would open, so the browser stops asking", async () => {
        handlers.chat.mockResolvedValue(new Response(null, { status: 401 }));
        expect((await ask("/api/chat/stream")).status).toBe(401);
    });

    it("opens nothing for somebody signed out", async () => {
        reader.mockResolvedValue(null);
        expect((await ask("/api/chat/stream")).status).toBe(401);
        expect(handlers.chat).not.toHaveBeenCalled();
    });

    it("refuses anything but one of each feed", async () => {
        for (const feeds of [[], ["/api/users"], ["/api/chat/stream", "/api/chat/stream?x=1"], ["//evil.test/api/chat/stream"]])
            expect((await ask(...feeds)).status).toBe(400);
        expect(handlers.chat).not.toHaveBeenCalled();
    });
});
