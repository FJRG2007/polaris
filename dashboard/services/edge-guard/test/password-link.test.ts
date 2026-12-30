/** A link that opens a site without its password: for one address, until a moment, and
 *  gone from the address before the app sees it. */

import { describe, expect, it } from "vitest";
import { hashLinkPassword } from "@polaris/core/link-password";
import { takePasswordLink } from "@polaris/core";
import { encodeGuardRule, issuePasswordLink } from "@polaris/core/waf";
import { evaluate, type GuardConfig, type GuardRequest } from "../src/authz.js";

const NOW = 1_800_000_000;
const HOST = "shop.example.com";
const hash = await hashLinkPassword("correct horse");
const cfg: GuardConfig = {
    secret: "test-secret-at-least-16-chars",
    authorizeUrl: "https://polaris",
    cookieName: "polaris.edge",
    now: NOW
};
const until = NOW + 3600;
const proof = issuePasswordLink({ hash, host: HOST, until });

function ask(uri: string, change: Partial<GuardRequest> = {}, at = NOW, held = hash) {
    return evaluate(
        {
            wafHeader: encodeGuardRule({
                deny: [],
                requireLogin: false,
                rules: [],
                password: { hash: held, open: [] }
            }),
            forwardedHost: HOST,
            forwardedProto: "https",
            forwardedUri: uri,
            forwardedMethod: "GET",
            ...change
        } as GuardRequest,
        { ...cfg, now: at }
    );
}

describe("a link instead of the password", () => {
    it("lets its visitor in until it ends, at the address it named", () => {
        const answer = ask(`/cart?a=1+2&polaris-access=${proof}&b=%20`);
        expect(answer).toMatchObject({ status: 302, location: `https://${HOST}/cart?a=1+2&b=%20` });
        const cookie = (answer as { setCookie: string }).setCookie;
        expect(cookie).toContain("Max-Age=3600");
        const value = cookie.split(";")[0]!;
        expect(ask("/cart", { cookie: value })).toEqual({ status: 200 });
        expect(ask("/cart", { cookie: value }, until + 1).status).toBe(401);
        // Left in the address by somebody who already got in, it does no harm.
        expect(ask(`/?polaris-access=${proof}`, { cookie: value })).toEqual({ status: 200 });
    });

    it("is worth nothing late, elsewhere, changed, or after a new password", async () => {
        expect(ask(`/?polaris-access=${proof}`, {}, until).status).toBe(401);
        expect(ask(`/?polaris-access=${proof}`, { forwardedHost: "admin.example.com" }).status).toBe(401);
        expect(ask(`/?polaris-access=${until + 9}.${proof.split(".")[1]}`).status).toBe(401);
        expect(ask("/?polaris-access=").status).toBe(401);
        expect(ask(`/?polaris-access=${proof}`, {}, NOW, await hashLinkPassword("another one")).status).toBe(401);
    });

    it("never sends its visitor to another host", () => {
        expect(ask(`//evil.example/x?polaris-access=${proof}`)).toMatchObject({
            status: 302,
            location: `https://${HOST}//evil.example/x`
        });
    });

    it("leaves other queries alone", () => {
        expect(takePasswordLink("/a?b=polaris-access=1")).toBeNull();
        expect(takePasswordLink("/a")).toBeNull();
        expect(takePasswordLink("/a?polaris-access=x")).toEqual({ proof: "x", rest: "/a" });
    });
});
