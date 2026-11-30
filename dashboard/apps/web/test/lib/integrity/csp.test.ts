import { beforeEach, describe, expect, it, vi } from "vitest";

const store = vi.hoisted(() => ({ value: null as string | null }));
vi.mock("@/lib/setting-store", () => ({
    getSetting: async () => store.value,
    setSetting: async (_key: string, value: string | null) => {
        store.value = value;
    }
}));

import { NextRequest } from "next/server";
import { middleware } from "@/middleware";
import * as reports from "@/lib/integrity/csp-reports";
import { POST } from "@/app/api/csp-report/route";
import { cspNonce, pagePolicyHeaders, strictCsp, trustedTypesCsp } from "@/lib/integrity/csp";

/** One policy's directives by name. */
function directives(policy: string): Map<string, string[]> {
    return new Map(
        policy
            .split(";")
            .map((part) => part.trim().split(/\s+/))
            .filter((tokens) => tokens[0])
            .map(([name, ...values]) => [name as string, values])
    );
}

describe("strict script policy", () => {
    it("gives each response its own nonce", () => {
        const a = cspNonce();
        expect(a).not.toBe(cspNonce());
        expect(atob(a)).toHaveLength(16);
    });

    // The guard: this fails when the policy is loosened. Changing what it
    // expects is a security decision (docs/integrity.md), not a test fix.
    it("never loosens", () => {
        const nonce = cspNonce();
        const policy = directives(strictCsp(nonce));
        expect(policy.get("script-src")).toEqual([`'nonce-${nonce}'`, "'strict-dynamic'", "'wasm-unsafe-eval'", "https:"]);
        expect(policy.get("object-src")).toEqual(["'none'"]);
        expect(policy.get("base-uri")).toEqual(["'none'"]);
        expect(policy.get("report-uri")).toEqual(["/api/csp-report"]);
        expect(policy.get("report-to")).toEqual(["csp"]);
        for (const loose of ["'unsafe-inline'", "'unsafe-eval'", "*", "data:", "blob:", "http:"]) {
            expect(policy.get("script-src")).not.toContain(loose);
        }
        expect(directives(trustedTypesCsp()).get("require-trusted-types-for")).toEqual(["'script'"]);
    });

    it("serves both policies on every page, and the nonce to the layout", () => {
        const response = middleware(new NextRequest("https://polaris.example/chat?x=1"));
        const header = response.headers.get("content-security-policy-report-only") ?? "";
        const [script, trusted] = header.split(",").map((part) => part.trim());
        const nonce = /'nonce-([^']+)'/.exec(script ?? "")?.[1] ?? "";
        expect(nonce).not.toBe("");
        expect(script).toBe(strictCsp(nonce));
        expect(trusted).toBe(trustedTypesCsp());
        expect(response.headers.get("reporting-endpoints")).toBe('csp="https://polaris.example/api/csp-report"');
        expect(response.headers.get("x-middleware-request-x-nonce")).toBe(nonce);
        expect(pagePolicyHeaders(nonce, "https://polaris.example")).toHaveLength(2);
        // Report-only until docs/integrity.md says otherwise: nothing here may enforce.
        expect(response.headers.get("content-security-policy")).toBeNull();
        expect(pagePolicyHeaders(nonce, "https://polaris.example").map(([name]) => name.toLowerCase())).not.toContain("content-security-policy");
    });
});

describe("policy reports", () => {
    beforeEach(() => {
        store.value = null;
    });

    it("keeps what says what to fix, and nothing that identifies anybody", () => {
        const v = reports.reduce(
            {
                directive: "script-src-elem",
                blocked: "",
                document: "https://polaris.example/chat/c/01a00787-2111-7fd3-aa02-2c9b9a929418?token=secret",
                source: "https://polaris.example/_next/static/chunks/a.js?v=secret",
                line: 66,
                sample: "var token = 'secret'"
            },
            1
        );
        expect(v).toMatchObject({ directive: "script-src-elem", blocked: "inline", page: "/chat/c/:id", source: "https://polaris.example/_next/static/chunks/a.js:66", sink: "" });
        expect(JSON.stringify(v)).not.toContain("secret");
        const tt = reports.reduce({ directive: "require-trusted-types-for", blocked: "trusted-types-sink", document: "about:srcdoc", sample: "Element innerHTML|<b>secret" }, 1);
        expect(tt).toMatchObject({ sink: "Element innerHTML", page: "about:srcdoc" });
        expect(reports.reduce({ directive: "<script>" }, 1)).toBeNull();
    });

    it("folds repeats into one row and stays bounded", () => {
        const now = Date.now();
        const one = reports.reduce({ directive: "script-src", blocked: "eval", document: "https://p.example/home" }, now);
        expect(one).not.toBeNull();
        const many = Array.from({ length: reports.MAX_ROWS + 50 }, (_, i) => ({ ...one!, page: `/p${i}`, lastSeen: now - i }));
        expect(reports.merge([one!, one!], now)).toEqual([{ ...one!, count: 2 }]);
        expect(reports.merge(many, now)).toHaveLength(reports.MAX_ROWS);
        expect(reports.merge([{ ...one!, lastSeen: now - 15 * 24 * 3600 * 1000 }], now)).toEqual([]);
    });

    it("keeps every field inside what the store accepts, and one bad stored row costs only itself", async () => {
        const long = reports.reduce(
            { directive: "frame-src", blocked: `about:${"a".repeat(3_000)}`, document: `about:${"b".repeat(3_000)}`, source: `https://p.example/${"c".repeat(600)}`, line: 9_999_999 },
            Date.now()
        );
        expect(long).not.toBeNull();
        expect(long!.blocked.length).toBeLessThanOrEqual(512);
        expect(long!.page.length).toBeLessThanOrEqual(512);
        expect(long!.source.length).toBeLessThanOrEqual(512);
        const good = reports.reduce({ directive: "script-src", blocked: "eval", document: "https://p.example/home" }, Date.now())!;
        store.value = JSON.stringify([good, { ...good, page: "x".repeat(600) }]);
        expect(await reports.violations()).toEqual([good]);
    });

    it("takes both report formats and ignores junk", async () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
        const legacy = { "csp-report": { "document-uri": "https://p.example/a", "effective-directive": "script-src-elem", "blocked-uri": "inline" } };
        const modern = [{ type: "csp-violation", body: { documentURL: "https://p.example/b", effectiveDirective: "script-src", blockedURL: "eval" } }];
        for (const body of [legacy, modern]) {
            expect((await POST(new Request("http://x/api/csp-report", { method: "POST", body: JSON.stringify(body) }))).status).toBe(204);
        }
        await POST(new Request("http://x/api/csp-report", { method: "POST", body: "not json" }));
        await POST(new Request("http://x/api/csp-report", { method: "POST", body: JSON.stringify({ nope: 1 }) }));
        expect(warn).toHaveBeenCalledTimes(2);
        const kept = await reports.violations();
        expect(kept.map((row) => `${row.directive} ${row.blocked} ${row.page}`).sort()).toEqual(["script-src eval /b", "script-src-elem inline /a"]);
        warn.mockRestore();
    });

    it("drops a body past the cap, even one with no length, and caps each sender", async () => {
        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(new Date("2030-01-01T00:00:00Z"));
        const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
        const report = { "csp-report": { "document-uri": "https://p.example/c", "effective-directive": "script-src", "blocked-uri": "eval", "script-sample": "x".repeat(2_000) } };
        const huge = JSON.stringify(Array.from({ length: 20 }, () => report));
        const stream = new ReadableStream<Uint8Array>({
            start(controller) {
                controller.enqueue(new TextEncoder().encode(huge));
                controller.close();
            }
        });
        const chunked = new Request("http://x/api/csp-report", { method: "POST", body: stream, duplex: "half" } as RequestInit);
        expect((await POST(chunked)).status).toBe(204);
        expect(warn).not.toHaveBeenCalled();
        for (let i = 0; i < 30; i++) {
            await POST(new Request("http://x/api/csp-report", { method: "POST", body: JSON.stringify(report) }));
        }
        // 20 per address each minute; the oversized body above spent one.
        expect(warn).toHaveBeenCalledTimes(19);
        warn.mockRestore();
        vi.useRealTimers();
    });
});
