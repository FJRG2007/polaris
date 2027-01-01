/** Only a device holding a certificate the right scope issued gets in. */

import { createHash } from "node:crypto";
import { evaluate } from "../src/authz.js";
import { describe, expect, it } from "vitest";
import { encodeGuardRule, type GuardRule } from "@polaris/core/waf";
import { buildWafIntel, indexWafIntel, NO_WAF_PROTECTIONS } from "@polaris/core";

const der = Buffer.from("a certificate, as far as the guard is concerned +/?");
const body = der.toString("base64");
const print = createHash("sha256").update(der).digest("hex");
// Through JSON, which is how it reaches the guard.
const intel = indexWafIntel(
    JSON.parse(JSON.stringify(buildWafIntel([], 1_000, [], [], [[print, "project:p1"]])))
);
const RULE: GuardRule = {
    deny: ["203.0.113.9"],
    requireLogin: false,
    rules: [],
    protections: { ...NO_WAF_PROTECTIONS, clientCert: true }
};

function ask(rule: Partial<GuardRule>, cert?: string, ip = "198.51.100.7", known = intel) {
    return evaluate(
        {
            wafHeader: encodeGuardRule({ ...RULE, ...rule }),
            forwardedFor: ip,
            forwardedProto: "https",
            forwardedHost: "app.example.com",
            forwardedUri: "/",
            headerOf: (name) => (name === "x-forwarded-tls-client-cert" ? cert : undefined)
        },
        { secret: "s", authorizeUrl: "https://polaris", cookieName: "c", now: 1, intel: known }
    );
}

describe("a service that asks for a client certificate", () => {
    const clientCert = ["project:p1"];

    it("opens to one its scope issued, however the edge escaped it", () => {
        expect(ask({ clientCert }, encodeURIComponent(body)).status).toBe(200);
        expect(ask({ clientCert }, body).status).toBe(200);
        expect(ask({ clientCert }, `${encodeURIComponent(body)},AAAA`).status).toBe(200);
    });

    it("stays closed without one, with another scope's, and once it is revoked", () => {
        const closed = { status: 403, cause: "certificate" };
        expect(ask({ clientCert })).toMatchObject(closed);
        expect(ask({ clientCert }, "%zz")).toMatchObject(closed);
        expect(ask({ clientCert: ["global:"] }, body)).toMatchObject(closed);
        const gone = indexWafIntel(buildWafIntel([], 1_000));
        expect(ask({ clientCert }, body, undefined, gone)).toMatchObject(closed);
    });

    it("stays closed where the edge cannot ask for one", () => {
        expect(ask({}, body)).toMatchObject({ status: 403, cause: "certificate" });
    });

    it("still refuses a blocked address that has one", () => {
        expect(ask({ clientCert }, body, "203.0.113.9")).toMatchObject({ reason: "denied ip" });
    });

    it("never asks on Polaris's own addresses", () => {
        expect(ask({ dashboard: true }).status).toBe(200);
    });

    it("tells a guard that predates it to refuse everybody", () => {
        const sent = JSON.parse(
            Buffer.from(encodeGuardRule({ ...RULE, clientCert }), "base64").toString()
        ) as { d: string[] };
        expect(sent.d).toEqual(["0.0.0.0/0", "::/0"]);
    });
});
