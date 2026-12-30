/**
 * The dialog's live test: one read of what was typed, through the vetted
 * prober, never sending what a test must not send.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { checkInput } from "../../src/lib/monitors/schemas";

const probe = vi.hoisted(() => vi.fn());
vi.mock("../../src/lib/monitors/probe", () => ({ probe }));
vi.mock("../../src/lib/monitors/runner", () => ({}));
vi.mock("../../src/lib/monitors/alerts", () => ({}));
vi.mock("../../src/lib/monitors/access", () => ({
    MonitorRefusal: class extends Error {
        constructor(readonly key: string) {
            super(key);
        }
    }
}));
vi.mock("@polaris/db", () => ({ prisma: {} }));
vi.mock("@/lib/notification-service", () => ({}));

const { testMonitor } = await import("../../src/lib/monitors/service");

const manager = { userId: "u1", manager: true, viewer: true, pages: [] };
const input = (extra: Record<string, unknown> = {}) =>
    checkInput.parse({ kind: "http", target: "https://example.com", ...extra });

beforeEach(() => {
    probe.mockReset();
    probe.mockResolvedValue({ kind: "http", status: 200, body: "", latencyMs: 12 });
});

describe("testMonitor", () => {
    it("reports the status, the latency and where a redirect leads", async () => {
        probe.mockResolvedValue({
            kind: "http",
            status: 301,
            body: "",
            latencyMs: 12,
            redirectedTo: "https://example.com/new"
        });
        await expect(testMonitor(manager, input({ followRedirects: false }))).resolves.toEqual({
            ok: true,
            status: 301,
            latencyMs: 12,
            error: null,
            redirectedTo: "https://example.com/new"
        });
    });

    it("never sends a write or a body, and keeps the wait short", async () => {
        await testMonitor(manager, input({ method: "POST", requestBody: "x", timeoutMs: 15000 }));
        expect(probe).toHaveBeenCalledWith(
            expect.objectContaining({ method: "GET", requestBody: "", timeoutMs: 8000 })
        );
    });

    it("answers that it is down rather than failing", async () => {
        probe.mockResolvedValue({ kind: "error", error: "refused", latencyMs: null });
        await expect(testMonitor(manager, input())).resolves.toMatchObject({
            ok: false,
            error: "refused"
        });
    });

    it("is refused to somebody who edits nothing, before anything is dialed", async () => {
        const nobody = { userId: "u2", manager: false, viewer: true, pages: [] };
        await expect(testMonitor(nobody, input())).rejects.toThrow("notAllowed");
        await expect(
            testMonitor({ ...nobody, pages: ["p1"] }, input({ headers: "a: b" }))
        ).rejects.toThrow("advanced");
        expect(probe).not.toHaveBeenCalled();
    });
});
