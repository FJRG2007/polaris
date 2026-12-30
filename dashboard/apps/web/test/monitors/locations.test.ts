/**
 * Checking from servers: the command is quoted, its answer reads right, and one
 * place's trouble alone is not an outage.
 */

import { describe, expect, it } from "vitest";
import { quoteArg } from "@polaris/deploy";
import { checkInput } from "@/lib/monitors/schemas";
import type { CheckSpec } from "@/lib/monitors/checks";
import { combine, readRemote, remoteCommand } from "@/lib/monitors/locations";

const spec = (over: Partial<CheckSpec>) =>
    ({ kind: "http", timeoutMs: 5000, expectStatus: null, port: null, ...over }) as CheckSpec;
const up = { ok: true, latencyMs: 10, error: null };
const down = { ok: false, latencyMs: null, error: "timeout" as const };

describe("the command a server runs", () => {
    it("keeps what was typed as one argument", () => {
        const target = "https://a.example/?q=$(id)&x=1";
        expect(remoteCommand(spec({ target })).endsWith(quoteArg(target))).toBe(true);
        expect(quoteArg(target).startsWith(String.fromCharCode(39))).toBe(true);
        expect(remoteCommand(spec({ kind: "icmp", target: "-f" }))).toContain("-- -f");
    });

    it("reads status, latency and a missing tool", () => {
        expect(readRemote(spec({}), 0, "200 0.120")).toEqual({ ok: true, latencyMs: 120, error: null });
        expect(readRemote(spec({}), 0, "503 0.1")?.error).toBe("status");
        expect(readRemote(spec({}), 28, "")?.error).toBe("timeout");
        expect(readRemote(spec({}), 127, "")).toBeNull();
        expect(readRemote(spec({ kind: "tcp" }), 0, "7\n")?.latencyMs).toBe(7);
    });
});

describe("adding places up", () => {
    it("is down when most that answered fail", () => {
        expect(combine([up, down])?.ok).toBe(true);
        expect(combine([down, down, up])?.ok).toBe(false);
        expect(combine([down, null])?.ok).toBe(false);
        expect(combine([null])).toBeNull();
    });
});

describe("what a monitor from servers may ask", () => {
    const server = "01900000-0000-7000-8000-000000000001";
    it("refuses what reads the answer", () => {
        const base = { kind: "http", target: "https://example.com", locations: [server] };
        expect(checkInput.safeParse(base).success).toBe(true);
        expect(checkInput.safeParse({ ...base, keyword: "ok" }).success).toBe(false);
        expect(checkInput.safeParse({ ...base, method: "POST" }).success).toBe(false);
    });
});
