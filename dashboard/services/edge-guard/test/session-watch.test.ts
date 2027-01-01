/** A visitor who got in is asked for the browser check again once they move like a program. */

import { describe, expect, it } from "vitest";
import { evaluate, type GuardDecision } from "../src/authz.js";
import { createSessionWatch, isPageRequest, NO_WAF_PROTECTIONS } from "@polaris/core";
import { edgeChallengeAnswered, encodeGuardRule, EDGE_CHALLENGE_BITS, EDGE_PASS_COOKIE } from "@polaris/core/waf";

const wafHeader = encodeGuardRule({
    deny: [],
    requireLogin: false,
    rules: [],
    protections: { ...NO_WAF_PROTECTIONS, sessionWatch: true }
});

function visitor() {
    const sessions = createSessionWatch();
    let cookie = "";
    const ask = (now: number, destination = "document", ip = "198.51.100.7"): GuardDecision =>
        evaluate(
            {
                wafHeader,
                forwardedFor: ip,
                forwardedProto: "https",
                forwardedHost: "shop.example.com",
                forwardedUri: "/p",
                forwardedMethod: "GET",
                userAgent: "Mozilla/5.0",
                accept: "text/html",
                cookie,
                headerOf: (name) => (name === "sec-fetch-dest" ? destination : undefined)
            },
            { secret: "s", authorizeUrl: "https://polaris", cookieName: "c", now, nonce: "n", sessions }
        );
    /** What the page in the browser does with a check. */
    const solve = (decision: GuardDecision) => {
        const challenge = (decision as { challenge: string }).challenge;
        let counter = 0;
        while (!edgeChallengeAnswered(challenge, String(counter), EDGE_CHALLENGE_BITS)) counter += 1;
        cookie = `${EDGE_PASS_COOKIE}=${challenge}.${counter}`;
    };
    return { ask, solve };
}

describe("somebody going through the pages", () => {
    it("is left alone while their browser loads what the pages bring", () => {
        const { ask } = visitor();
        // Uneven, the way a person reads.
        for (let page = 0, now = 1_000; page < 60; page++, now += 2 + ((page * 7) % 13)) {
            expect(ask(now).status).toBe(200);
            expect(ask(now, "image").status).toBe(200);
        }
    });

    it("is asked for the check when nothing but pages is asked for", () => {
        const { ask } = visitor();
        const answers = Array.from({ length: 20 }, (_, page) => ask(1_000 + page * 2 + (page % 3)).status);
        expect(answers.indexOf(503)).toBe(14);
        expect(answers.slice(14).every((status) => status === 503)).toBe(true);
    });

    it("is asked when the pages come to the beat of a clock, files or not", () => {
        const { ask } = visitor();
        const answers = Array.from({ length: 15 }, (_, page) => {
            ask(1_000 + page * 10, "script");
            return ask(1_000 + page * 10).status;
        });
        expect(answers.at(-1)).toBe(503);
    });

    it("goes on once the check is passed, and a check from before does not do", () => {
        const { ask, solve } = visitor();
        let last = ask(1_000);
        for (let page = 1; page < 15; page++) last = ask(1_000 + page * 2 + (page % 3));
        const old = last;
        expect(old.status).toBe(503);
        solve(old);
        expect(ask(1_040).status).toBe(200);
        // Not asked again and again while it keeps the same pace.
        for (let page = 0; page < 40; page++) expect(ask(1_041 + page).status).toBe(200);

        // Half an hour later the same behaviour is judged afresh, and that pass is older.
        const answers = Array.from({ length: 15 }, (_, page) => ask(3_000 + page * 2 + (page % 3)).status);
        expect(answers.at(-1)).toBe(503);
    });

    it("is not held for what another address does, nor for slow visits", () => {
        const { ask } = visitor();
        for (let page = 0; page < 20; page++) ask(1_000 + page * 2 + (page % 3));
        expect(ask(1_060, "document", "198.51.100.8").status).toBe(200);
        const slow = visitor();
        for (let page = 0; page < 60; page++) expect(slow.ask(1_000 + page * 60).status).toBe(200);
    });
});

it("tells a page from what a page uses", () => {
    expect(isPageRequest({ method: "GET", destination: "document" })).toBe(true);
    expect(isPageRequest({ method: "GET", destination: "empty", accept: "text/html" })).toBe(false);
    expect(isPageRequest({ method: "GET", accept: "text/html,*/*" })).toBe(true);
    expect(isPageRequest({ method: "POST", accept: "text/html" })).toBe(false);
    expect(isPageRequest({ method: "GET", accept: "*/*" })).toBe(false);
});

it("forgets the visitor unseen for longest instead of growing", () => {
    const sessions = createSessionWatch(2);
    for (let page = 0; page < 14; page++) sessions.look("a", true, 1_000 + page * 2 + (page % 3));
    sessions.look("b", true, 1_050);
    sessions.look("c", true, 1_050);
    expect(sessions.look("a", true, 1_051)).toBeNull();
});
