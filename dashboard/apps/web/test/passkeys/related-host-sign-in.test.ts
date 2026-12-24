// @vitest-environment jsdom
/**
 * Signing in with a passkey on a host the main host lists, request by request.
 *
 * A browser that can use related origins runs the prompt under the main host -
 * unless every credential of the typed account here was made on this very host
 * before, in which case the ceremony stays on the host (both of its requests
 * carry the header, so the challenge and the check agree). With no account
 * typed, a prompt under the main host that finds nothing is followed by one on
 * the host, but only when the host holds passkeys of its own.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const fetches: { path: string; headers?: Record<string, string> }[] = [];
const authClient = vi.hoisted(() => ({
    $fetch: vi.fn(),
    $store: { notify: vi.fn() }
}));
const actions = vi.hoisted(() => ({ passkeysOnlyHere: vi.fn(async () => true) }));

vi.mock("@/lib/auth-client", () => ({ authClient }));
vi.mock("@/app/oauth/login/actions", () => actions);

const { ceremonyFor, signInWithPasskeys } = await import("@/lib/passkey-sign-in");
const { passkeyWorksOn } = await import("@polaris/core");

const MAIN = "polaris.example.com";
const HOST = "localhost";
const MADE_HERE = { id: "bWFkZS1oZXJlLWJlZm9yZQ", transports: ["internal"], rpId: HOST };
const MADE_ON_MAIN = { id: "bWFkZS1vbi10aGUtbWFpbg", transports: ["hybrid"], rpId: MAIN };

let prompts: CredentialRequestOptions[] = [];
let answer: "cancel" | "sign" = "sign";

beforeEach(() => {
    fetches.length = 0;
    prompts = [];
    answer = "sign";
    actions.passkeysOnlyHere.mockClear();
    document.cookie = "polaris-passkey-rp=related; Path=/";
    authClient.$fetch.mockImplementation(
        async (path: string, init: { headers?: Record<string, string> }) => {
            fetches.push({ path, headers: init.headers });
            return path.endsWith("generate-authenticate-options")
                ? { data: { challenge: "AQID", rpId: init.headers ? HOST : MAIN } }
                : { error: null };
        }
    );
    Object.defineProperty(navigator, "credentials", {
        configurable: true,
        value: {
            get: vi.fn(async (options: CredentialRequestOptions) => {
                prompts.push(options);
                if (answer === "cancel") throw new DOMException("cancelled", "NotAllowedError");
                const buffer = new Uint8Array([1, 2, 3]).buffer;
                return {
                    id: "Y3JlZGVudGlhbA",
                    rawId: buffer,
                    type: "public-key",
                    response: {
                        clientDataJSON: buffer,
                        authenticatorData: buffer,
                        signature: buffer
                    },
                    getClientExtensionResults: () => ({})
                };
            })
        }
    });
});

describe("choosing the ceremony", () => {
    it("runs under the main host for credentials made there", () => {
        expect(ceremonyFor([MADE_HERE, MADE_ON_MAIN], HOST)).toEqual({
            allow: [MADE_ON_MAIN],
            stayHere: false
        });
    });

    it("stays on the host when every credential was made on it", () => {
        expect(ceremonyFor([MADE_HERE], HOST)).toEqual({ allow: [MADE_HERE], stayHere: true });
    });

    it("leaves an unnamed account to the browser's chooser", () => {
        expect(ceremonyFor([], HOST)).toEqual({ allow: [], stayHere: false });
    });
});

describe("signing in on a related host", () => {
    it("keeps both requests of a host-bound ceremony on the host", async () => {
        expect(await signInWithPasskeys([MADE_HERE])).toEqual({ error: null });
        expect(fetches.map((entry) => entry.headers)).toEqual([
            { "x-polaris-passkey-rp": "own" },
            { "x-polaris-passkey-rp": "own" }
        ]);
        expect(prompts[0]?.publicKey?.rpId).toBe(HOST);
    });

    it("runs a main-host ceremony without the header", async () => {
        expect(await signInWithPasskeys([MADE_HERE, MADE_ON_MAIN])).toEqual({ error: null });
        expect(fetches.every((entry) => entry.headers === undefined)).toBe(true);
        expect(prompts[0]?.publicKey?.rpId).toBe(MAIN);
        expect(prompts[0]?.publicKey?.allowCredentials).toHaveLength(1);
    });

    it("tries the host's own passkeys after an empty main-host prompt", async () => {
        answer = "cancel";
        await signInWithPasskeys([]);
        expect(actions.passkeysOnlyHere).toHaveBeenCalledOnce();
        expect(prompts.map((prompt) => prompt.publicKey?.rpId)).toEqual([MAIN, HOST]);
    });

    it("does not raise a second prompt when the host holds none of its own", async () => {
        answer = "cancel";
        actions.passkeysOnlyHere.mockResolvedValueOnce(false);
        expect(await signInWithPasskeys([])).toEqual({ error: { code: "AUTH_CANCELLED" } });
        expect(prompts).toHaveLength(1);
    });

    it("never retries in a browser that keeps prompts on the host", async () => {
        document.cookie = "polaris-passkey-rp=; Path=/; Max-Age=0";
        answer = "cancel";
        await signInWithPasskeys([]);
        expect(actions.passkeysOnlyHere).not.toHaveBeenCalled();
        expect(prompts).toHaveLength(1);
    });
});

describe("where a passkey works", () => {
    const passkey = { hosts: [MAIN], relatedHosts: ["example.onpolaris.app"] };

    it("on a related host only in a browser that can use the list", () => {
        expect(passkeyWorksOn(passkey, MAIN, false)).toBe(true);
        expect(passkeyWorksOn(passkey, "example.onpolaris.app", true)).toBe(true);
        expect(passkeyWorksOn(passkey, "example.onpolaris.app", false)).toBe(false);
        expect(passkeyWorksOn(passkey, null, true)).toBe(false);
    });
});
