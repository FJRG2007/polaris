import { once } from "node:events";
import { createHmac } from "node:crypto";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { askCheck, newCheckSecret } from "@/lib/polar/checkpoints/send";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import { checkAddress, checkInputSchema } from "@/lib/polar/checkpoints/schema";
import { forgetBreakers, mayAsk, noteAnswer } from "@/lib/polar/checkpoints/breaker";

/** A real service on this machine, answering what each test says. */
let server: Server;
let url: string;
let answer: { status: number; body: string; delayMs?: number; headers?: Record<string, string> };
let heard: Array<{ headers: IncomingHttpHeaders; body: string }>;

beforeEach(async () => {
    heard = [];
    answer = { status: 200, body: `{"action":"allow"}` };
    server = createServer((request, response) => {
        const chunks: Buffer[] = [];
        request.on("data", (chunk: Buffer) => chunks.push(chunk));
        request.on("end", () => {
            heard.push({ headers: request.headers, body: Buffer.concat(chunks).toString("utf8") });
            const { status, body, delayMs = 0, headers = {} } = answer;
            setTimeout(() => response.writeHead(status, headers).end(body), delayMs);
        });
    }).listen(0, "127.0.0.1");
    await once(server, "listening");
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/check`;
});
afterEach(() => {
    server.closeAllConnections();
    server.close();
});

const target = (over: Partial<Parameters<typeof askCheck>[0]> = {}) => ({
    url,
    secret: newCheckSecret(),
    headers: [],
    timeoutMs: 2000,
    instance: true,
    ...over
});

describe("asking an external check", () => {
    it("signs what it sends, so the service can prove it came from here", async () => {
        const to = target({ headers: [{ name: "X-Key", value: "fixture-value" }] });
        const result = await askCheck(to, "id-1", `{"type":"prompt"}`);
        expect(result).toMatchObject({ verdict: { allowed: true } });
        const [{ headers, body }] = heard as [(typeof heard)[number]];
        expect(body).toBe(`{"type":"prompt"}`);
        expect(headers["x-key"]).toBe("fixture-value");
        const key = Buffer.from(to.secret.slice("whsec_".length), "base64");
        const signed = `${headers["webhook-id"]}.${headers["webhook-timestamp"]}.${body}`;
        expect(headers["webhook-signature"]).toBe(`v1,${createHmac("sha256", key).update(signed).digest("base64")}`);
    });

    it("reads a refusal with its reason and reference", async () => {
        answer.body = JSON.stringify({ action: "deny", deny_reason: "Contains a client file", reference_id: "case-12" });
        expect(await askCheck(target(), "id", "{}")).toMatchObject({
            verdict: { allowed: false, reason: "Contains a client file", reference: "case-12" }
        });
    });

    it("keeps the refusal when only its reference is malformed", async () => {
        answer.body = JSON.stringify({ action: "deny", reference_id: "not a reference!" });
        expect(await askCheck(target(), "id", "{}")).toMatchObject({ verdict: { allowed: false, reference: "" } });
    });

    it.each([
        ["an error status", { status: 403, body: `{"action":"deny"}` }, { failure: "http", status: 403 }],
        ["something that is not a verdict", { status: 200, body: `{"action":"maybe"}` }, { failure: "unreadable" }],
        ["a page", { status: 200, body: "<html></html>" }, { failure: "unreadable" }],
        ["an endless answer", { status: 200, body: "x".repeat(70_000) }, { failure: "unreadable" }],
        ["a redirect", { status: 302, body: "", headers: { location: "/other" } }, { failure: "http", status: 302 }]
    ])("takes %s as no answer, never as a verdict", async (_name, given, expected) => {
        answer = given;
        expect(await askCheck(target(), "id", "{}")).toMatchObject(expected);
        expect(heard).toHaveLength(1);
    });

    it("gives up after its time", async () => {
        answer.delayMs = 3000;
        expect(await askCheck(target({ timeoutMs: 500 }), "id", "{}")).toMatchObject({ failure: "timeout" });
    });

    it("says the connection failed when nothing listens", async () => {
        server.closeAllConnections();
        await new Promise((resolve) => server.close(resolve));
        expect(await askCheck(target(), "id", "{}")).toMatchObject({ failure: "network" });
    });

    it("never reaches a private address for an organization's check", async () => {
        const inside = url.replace("http:", "https:");
        expect(await askCheck(target({ url: inside, instance: false }), "id", "{}")).toMatchObject({ failure: "refused" });
        expect(heard).toHaveLength(0);
    });

    it("stops with the person who asked", async () => {
        answer.delayMs = 2000;
        const gone = new AbortController();
        const asked = askCheck(target(), "id", "{}", gone.signal);
        setTimeout(() => gone.abort(), 50);
        await expect(asked).rejects.toThrow();
    });
});

describe("what a check may be set to", () => {
    it("takes plain http only on the instance's own network list", () => {
        expect(checkAddress("http://dlp.lan/check", true)).not.toBeNull();
        expect(checkAddress("http://dlp.lan/check", false)).toBeNull();
        expect(checkAddress("https://user:pass@dlp.example.com", true)).toBeNull();
        expect(checkAddress("ftp://dlp.example.com", true)).toBeNull();
    });

    it("refuses a header the request writes itself, or one that splits it", () => {
        const base = {
            name: "Check",
            mode: "on",
            phases: ["prompt"],
            timeoutMs: 5000,
            onFailure: "block",
            includePerson: false,
            teams: [],
            url: "https://dlp.example.com"
        };
        const withHeader = (name: string, value: string) =>
            checkInputSchema.safeParse({ ...base, headers: [{ name, value }] }).success;
        expect(withHeader("X-Api-Key", "fixture")).toBe(true);
        expect(withHeader("webhook-signature", "v1,forged")).toBe(false);
        expect(withHeader("Host", "other.example.com")).toBe(false);
        expect(withHeader("X-Api-Key", "a\r\nX-Other: b")).toBe(false);
    });
});

describe("an address that stopped answering", () => {
    beforeEach(forgetBreakers);

    it("is left alone for a minute, then tried by one call", () => {
        for (let failure = 0; failure < 5; failure++) {
            expect(mayAsk("c", 0)).toBe(true);
            noteAnswer("c", false, 0);
        }
        expect(mayAsk("c", 30_000)).toBe(false);
        expect(mayAsk("c", 60_000)).toBe(true);
        expect(mayAsk("c", 60_001)).toBe(false);
        noteAnswer("c", true, 60_100);
        expect(mayAsk("c", 60_101)).toBe(true);
    });
});
