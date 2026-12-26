/**
 * Signing the app in through the system browser: the browser is sent only a
 * challenge and a state, a code is taken back only for the state this app is
 * waiting for, and it is traded together with the verifier the app kept.
 */

import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
    BROWSER_SIGN_IN_TTL_MS,
    answers,
    browserSignInUrl,
    exchangeLoad,
    readSignInLink,
    signInLinkIn,
    startBrowserSignIn
} from "@/main/browser-sign-in";

const SERVER = "https://polaris.example.test";
const CODE = "A".repeat(43);

describe("a sign-in through the system browser", () => {
    it("sends the browser the verifier's SHA-256, never the verifier", () => {
        const flow = startBrowserSignIn(SERVER, 0);
        const url = new URL(browserSignInUrl(flow));
        expect(url.origin + url.pathname).toBe(`${SERVER}/oauth/desktop`);
        expect(url.searchParams.get("challenge")).toBe(createHash("sha256").update(flow.verifier).digest("base64url"));
        expect(url.searchParams.get("state")).toBe(flow.state);
        expect(url.toString()).not.toContain(flow.verifier);
    });

    it("starts each one with a fresh secret", () => {
        expect(startBrowserSignIn(SERVER).verifier).not.toBe(startBrowserSignIn(SERVER).verifier);
    });

    it("reads a sign-in link and nothing else", () => {
        expect(readSignInLink(`polaris://signin?code=${CODE}&state=state-0123456789abcdef`)).toEqual({
            code: CODE,
            state: "state-0123456789abcdef"
        });
        expect(readSignInLink(`polaris://open?code=${CODE}&state=state-0123456789abcdef`)).toBeNull();
        expect(readSignInLink("polaris://signin?code=short&state=state-0123456789abcdef")).toBeNull();
        expect(readSignInLink(`https://signin?code=${CODE}&state=state-0123456789abcdef`)).toBeNull();
        expect(signInLinkIn(["app.exe", `polaris://signin?code=${CODE}&state=state-0123456789abcdef`])).not.toBeNull();
    });

    it("takes a code only for the state it is waiting for, while it waits", () => {
        const flow = startBrowserSignIn(SERVER, 0);
        expect(answers(flow, { code: CODE, state: flow.state }, 1000)).toBe(true);
        const other = flow.state.endsWith("x") ? "y" : "x";
        expect(answers(flow, { code: CODE, state: `${flow.state.slice(0, -1)}${other}` }, 1000)).toBe(false);
        expect(answers(flow, { code: CODE, state: flow.state }, BROWSER_SIGN_IN_TTL_MS + 1)).toBe(false);
        expect(answers(null, { code: CODE, state: flow.state }, 1000)).toBe(false);
    });

    it("trades the code with the verifier from the app's own load, in the body", () => {
        const flow = startBrowserSignIn(SERVER, 0);
        const load = exchangeLoad(flow, { code: CODE, state: flow.state });
        expect(load.url).toBe(`${SERVER}/api/desktop/sign-in`);
        expect(new URLSearchParams(load.body).get("verifier")).toBe(flow.verifier);
        expect(load.url).not.toContain(CODE);
    });
});
