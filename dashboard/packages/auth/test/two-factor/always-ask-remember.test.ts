/**
 * An account that always asks for the second step is never remembered.
 *
 * The challenge screen hides "remember this device" for such an account, but the
 * request is the browser's to make: the hook in front of every way a challenge is
 * answered has to turn the box off itself, before better-auth reads it and mints
 * a pass. Driven through the hook exactly as better-auth calls it, with the
 * challenge cookie signed the way better-auth signs it.
 */

import { createHmac } from "node:crypto";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const SECRET = "test-secret-value-0123456789";

const refusal = vi.hoisted(() => ({ refuses: false, asked: [] as string[] }));

vi.mock("../../src/security-profile.js", async (original) => ({
    ...(await original<typeof import("../../src/security-profile.js")>()),
    refusesRememberedDevice: vi.fn(async (challenge: string) => {
        refusal.asked.push(challenge);
        return refusal.refuses;
    })
}));

type Hook = {
    matcher: (context: { path: string; body?: unknown }) => boolean;
    handler: (context: unknown) => Promise<{ response?: unknown } | undefined>;
};
let hooks: Hook[] = [];

beforeAll(async () => {
    process.env.POLARIS_DATABASE_URL = "postgresql://polaris:polaris@127.0.0.1:5432/polaris";
    process.env.POLARIS_AUTH_SECRET = SECRET;
    process.env.POLARIS_MASTER_KEY = Buffer.alloc(32).toString("base64");
    process.env.POLARIS_APP_URL = "https://polaris.example.com";
    process.env.POLARIS_LOCAL_HOSTNAME = "polaris";
    const { createAuth } = await import("../../src/auth.js");
    const plugins = (createAuth().options.plugins ?? []) as {
        id: string;
        hooks?: { before?: Hook[] };
    }[];
    hooks = plugins.find((entry) => entry.id === "two-factor")?.hooks?.before ?? [];
});

beforeEach(() => {
    refusal.refuses = false;
    refusal.asked = [];
});

/** A cookie value signed as better-call signs one. */
function signed(value: string): string {
    return encodeURIComponent(
        `${value}.${createHmac("sha256", SECRET).update(value).digest("base64")}`
    );
}

/** Run the hooks matching a challenge answer and return what they hand back. */
async function answer(body: Record<string, unknown>, challenge: string | null) {
    const path = "/two-factor/verify-totp";
    const headers = new Headers();
    if (challenge) headers.set("cookie", `polaris.two_factor=${signed(challenge)}`);
    const context = {
        secret: SECRET,
        createAuthCookie: (name: string) => ({ name: `polaris.${name}`, attributes: {} })
    };
    const results = [];
    for (const hook of hooks.filter((entry) => entry.matcher({ path, body }))) {
        results.push(
            (await hook.handler({ path, body, headers, context, returnHeaders: true }))?.response
        );
    }
    return results;
}

describe("remember this device, for an account that always asks", () => {
    it("is turned off before better-auth reads it", async () => {
        refusal.refuses = true;
        const results = await answer({ code: "123456", trustDevice: true }, "challenge-1");
        expect(refusal.asked).toEqual(["challenge-1"]);
        expect(results).toContainEqual({
            context: { body: { code: "123456", trustDevice: false } }
        });
    });

    it("is left as sent for an account that may be remembered", async () => {
        const results = await answer({ code: "123456", trustDevice: true }, "challenge-1");
        expect(refusal.asked).toEqual(["challenge-1"]);
        expect(results.filter(Boolean)).toEqual([]);
    });

    it("is not looked into without a challenge, which better-auth refuses on its own", async () => {
        refusal.refuses = true;
        const results = await answer({ code: "123456", trustDevice: true }, null);
        expect(refusal.asked).toEqual([]);
        expect(results.filter(Boolean)).toEqual([]);
    });
});
