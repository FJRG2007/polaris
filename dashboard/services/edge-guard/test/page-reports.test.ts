/**
 * What pages load from elsewhere: which pages carry the question, what is kept of an
 * answer anybody can write, and who may read it back.
 */

import type { AddressInfo } from "node:net";
import { pageLoads } from "../src/page-reports.js";
import type { GuardConfig } from "../src/authz.js";
import { createGuardServer } from "../src/server.js";
import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createProxyServer, ORIGIN_HEADER } from "../src/proxy.js";
import { encodeGuardRule, signEdgeOrigin, wafBlockLookupToken } from "@polaris/core/waf";
import {
    createPageLoadLog,
    NO_WAF_PROTECTIONS,
    PAGE_REPORT_PATH,
    PAGE_REPORT_POLICY,
    PAGE_SCRIPTS_PATH,
    readPageReport
} from "@polaris/core";

const SECRET = "test-secret-at-least-16-chars";
const HOST = "shop.example.com";
const cfg = (): GuardConfig => ({
    secret: SECRET,
    authorizeUrl: "https://polaris",
    cookieName: "polaris.edge",
    now: Math.floor(Date.now() / 1000)
});
const report = (
    blocked: string,
    directive = "script-src-elem",
    page = `https://${HOST}/cart?id=7`
) =>
    JSON.stringify({
        "csp-report": {
            "document-uri": page,
            "blocked-uri": blocked,
            "effective-directive": directive
        }
    });

describe("reading a report", () => {
    it("lists a script by its address and a connection by who is talked to", () => {
        expect(readPageReport(report("https://cdn.example.net/a.js?v=secret"), HOST)).toEqual({
            kind: "script",
            url: "https://cdn.example.net/a.js",
            page: "/cart"
        });
        expect(
            readPageReport(report("wss://api.example.net/user/42?t=1", "connect-src"), HOST)
        ).toMatchObject({ kind: "connection", url: "wss://api.example.net" });
    });

    it("leaves out the site's own files, inline code, add-ons and what is no report", () => {
        for (const body of [
            report(`https://${HOST}/app.js`),
            report("inline"),
            report("chrome-extension://abc/x.js"),
            report("https://cdn.example.net/a.css", "style-src-elem"),
            report("https://cdn.example.net/a.js", "script-src", "https://other.example/"),
            report(`https://cdn.example.net/${"a".repeat(500)}`),
            "{not json",
            "[]"
        ])
            expect(readPageReport(body, HOST)).toBeNull();
    });
});

describe("the log", () => {
    it("listens only to a site it asked, and holds a bounded list of it", () => {
        const log = createPageLoadLog();
        log.add(HOST, report("https://cdn.example.net/a.js"), "a", 1);
        expect(log.list()).toEqual([]);
        expect(log.due(HOST, 1)).toBe(true);
        expect(log.due(HOST.toUpperCase(), 5_000)).toBe(false);
        for (let index = 0; index < 400; index += 1)
            log.add(HOST, report(`https://cdn.example.net/${index}.js`), "a", 2);
        expect(log.list()).toHaveLength(200);
        for (const visitor of ["a", "b", "c", "d"])
            log.add(HOST, report("https://cdn.example.net/0.js"), visitor, 9);
        expect(log.list()[0]).toMatchObject({ first: 2, last: 9, visitors: 3 });
        expect(log.due(HOST, 10_001)).toBe(true);
    });
});

describe("through the proxy", () => {
    let type = "text/html; charset=utf-8";
    let own: string | undefined;
    const reached: string[] = [];
    const servers: Server[] = [];
    const listen = async (server: Server) => {
        servers.push(server);
        await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
        return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    };
    let origin = "";
    let proxy = "";
    let guard = "";
    beforeAll(async () => {
        origin = await listen(
            createServer((req, res) => {
                reached.push(req.url ?? "");
                res.writeHead(200, {
                    "content-type": type,
                    ...(own ? { "content-security-policy-report-only": own } : {})
                });
                res.end("<html></html>");
            })
        );
        proxy = await listen(createProxyServer(cfg));
        guard = await listen(createGuardServer(cfg));
    });
    afterAll(() => Promise.all(servers.map((each) => new Promise((done) => each.close(done)))));

    const send = (host: string, watchScripts: boolean, path = "/", init: RequestInit = {}) =>
        fetch(`${proxy}${path}`, {
            ...init,
            headers: {
                [ORIGIN_HEADER]: signEdgeOrigin(origin, SECRET),
                "x-polaris-waf": encodeGuardRule({
                    deny: [],
                    requireLogin: false,
                    rules: [],
                    protections: { ...NO_WAF_PROTECTIONS, watchScripts }
                }),
                "x-forwarded-host": host,
                "x-forwarded-for": "203.0.113.9"
            }
        });
    const asked = async (host: string, on = true) =>
        (await send(host, on)).headers.get("content-security-policy-report-only");

    it("asks on a page now and then, beside the site's own trial policy", async () => {
        expect(await asked("off.example.com", false)).toBeNull();
        type = "application/json";
        expect(await asked("one.example.com")).toBeNull();
        type = "text/html; charset=utf-8";
        expect(await asked("one.example.com")).toBe(PAGE_REPORT_POLICY);
        expect(await asked("one.example.com")).toBeNull();
        own = "default-src 'self'";
        expect(await asked("two.example.com")).toBe(`${own}, ${PAGE_REPORT_POLICY}`);
        own = undefined;
    });

    it("keeps the answer, away from the service, and gives it only to Polaris", async () => {
        await asked(HOST);
        reached.length = 0;
        const post = (body: string) =>
            send(HOST, true, PAGE_REPORT_PATH, { method: "POST", body });
        expect((await post(report("https://cdn.example.net/a.js"))).status).toBe(204);
        expect((await post("x".repeat(40_000))).status).toBe(204);
        expect(reached).toEqual([]);
        expect(pageLoads.list().filter((load) => load.host === HOST)).toHaveLength(1);

        const read = (authorization: string) =>
            fetch(`${guard}${PAGE_SCRIPTS_PATH}`, { headers: { authorization } });
        expect((await read("Bearer nope")).status).toBe(401);
        const loads = await (await read(`Bearer ${wafBlockLookupToken(SECRET)}`)).json();
        expect(loads).toContainEqual(
            expect.objectContaining({ host: HOST, url: "https://cdn.example.net/a.js" })
        );
        expect(JSON.stringify(loads)).not.toContain("203.0.113.9");
    });

    it("leaves the address to the service where nothing is watched", async () => {
        reached.length = 0;
        await send(HOST, false, PAGE_REPORT_PATH, { method: "POST", body: "{}" });
        expect(reached).toEqual([PAGE_REPORT_PATH]);
    });
});
