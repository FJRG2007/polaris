/**
 * The request the iPhone app puts in the passkey sheet's fragment, and the
 * answer handed back to it.
 */

import { describe, expect, it } from "vitest";
import { appPasskeyReturn, fromBase64Url, readAppPasskeyRequest, toBase64Url } from "@/lib/mobile/app-passkey";

const fragment = (body: unknown) => `#${toBase64Url(new TextEncoder().encode(JSON.stringify(body)))}`;
const get = { type: "get", why: "free", publicKey: { challenge: "AAEC", rpId: "polaris.example.com" } };

describe("the app's passkey request", () => {
    it("reads a sign-in and a registration", () => {
        expect(readAppPasskeyRequest(fragment(get))?.type).toBe("get");
        const create = {
            type: "create",
            why: "domain",
            publicKey: {
                challenge: "AAEC",
                rp: { id: "polaris.example.com", name: "Polaris" },
                user: { id: "dXNlcg", name: "a@example.com", displayName: "A" },
                pubKeyCredParams: [{ type: "public-key", alg: -7 }]
            }
        };
        expect(readAppPasskeyRequest(fragment(create))?.type).toBe("create");
    });

    it("refuses what is not one", () => {
        for (const text of ["", "#", "#not json", fragment({ type: "get" }), fragment({ ...get, type: "delete" })])
            expect(readAppPasskeyRequest(text)).toBeNull();
        expect(readAppPasskeyRequest(`#${"A".repeat(70_000)}`)).toBeNull();
    });

    it("answers only to the app's own scheme, whatever the request says", () => {
        const back = new URL(appPasskeyReturn({ ok: false, name: "NotAllowedError" }));
        expect(back.protocol).toBe("polaris-passkey:");
        const body = JSON.parse(new TextDecoder().decode(fromBase64Url(back.hash.slice(1))));
        expect(body).toEqual({ ok: false, name: "NotAllowedError" });
    });
});
