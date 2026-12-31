/** The requests made to App Store Connect, against a stand-in for Apple. */

import { describe, expect, it } from "vitest";
import { createVerify, generateKeyPairSync } from "node:crypto";
import { AppleApiError, appleApi, appStoreConnectToken } from "@/lib/ios-install/apple-api";

const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
const key = {
    keyId: "ABCDE12345",
    issuerId: "11111111-2222-3333-4444-555555555555",
    p8: privateKey.export({ type: "pkcs8", format: "pem" }).toString()
};

function stand(answers: Array<{ status?: number; body?: unknown }>) {
    const calls: Array<{ method: string; url: string; body: unknown }> = [];
    const fetcher = (async (url: string, init: RequestInit) => {
        calls.push({ method: init.method!, url, body: init.body ? JSON.parse(String(init.body)) : undefined });
        const next = answers.shift() ?? {};
        return new Response(next.status === 204 ? null : JSON.stringify(next.body ?? {}), {
            status: next.status ?? 200
        });
    }) as unknown as typeof fetch;
    return { calls, api: appleApi(key, fetcher) };
}

describe("the token", () => {
    it("is ES256 for App Store Connect and lives under twenty minutes", () => {
        const [head, claims, signature] = appStoreConnectToken(key, 1_700_000_000_000).split(".");
        const read = (part: string) => JSON.parse(Buffer.from(part, "base64url").toString());
        expect(read(head!)).toEqual({ alg: "ES256", kid: key.keyId, typ: "JWT" });
        const body = read(claims!);
        expect(body).toMatchObject({ iss: key.issuerId, iat: 1_700_000_000, aud: "appstoreconnect-v1" });
        expect(body.exp - body.iat).toBeLessThanOrEqual(20 * 60);
        const valid = createVerify("sha256")
            .update(`${head}.${claims}`)
            .verify({ key: publicKey, dsaEncoding: "ieee-p1363" }, Buffer.from(signature!, "base64url"));
        expect(valid).toBe(true);
    });
});

describe("the requests", () => {
    it("registers a device and makes an ad hoc profile", async () => {
        const made = { body: { data: { id: "x", attributes: {} } } };
        const { api, calls } = stand([made, made, made]);
        await api.registerDevice("Polaris iPhone", "UDID");
        await api.createCertificate("CSR");
        await api.createProfile({ name: "n", bundleResourceId: "b", certificateId: "c", deviceIds: ["d1", "d2"] });
        expect(calls[0]).toEqual({
            method: "POST",
            url: "https://api.appstoreconnect.apple.com/v1/devices",
            body: { data: { type: "devices", attributes: { name: "Polaris iPhone", platform: "IOS", udid: "UDID" } } }
        });
        expect(calls[1]!.body).toEqual({
            data: { type: "certificates", attributes: { certificateType: "DISTRIBUTION", csrContent: "CSR" } }
        });
        expect(calls[2]!.body).toEqual({
            data: {
                type: "profiles",
                attributes: { name: "n", profileType: "IOS_APP_ADHOC" },
                relationships: {
                    bundleId: { data: { type: "bundleIds", id: "b" } },
                    certificates: { data: [{ type: "certificates", id: "c" }] },
                    devices: {
                        data: [
                            { type: "devices", id: "d1" },
                            { type: "devices", id: "d2" }
                        ]
                    }
                }
            }
        });
    });

    it("follows only Apple's own next page", async () => {
        const page = (next?: string) => ({ body: { data: [{ id: "1" }], links: { next } } });
        const own = stand([page("https://api.appstoreconnect.apple.com/v1/devices?cursor=2"), page()]);
        expect(await own.api.devices()).toHaveLength(2);
        const foreign = stand([page("https://evil.example.com/v1/devices"), page()]);
        expect(await foreign.api.devices()).toHaveLength(1);
        expect(foreign.calls).toHaveLength(1);
    });

    it("picks the exact app identifier, and takes push already being on", async () => {
        const { api } = stand([
            {
                body: {
                    data: [
                        { id: "t", attributes: { identifier: "app.polaris.mobile.tests" } },
                        { id: "a", attributes: { identifier: "app.polaris.mobile" } }
                    ]
                }
            },
            { status: 409, body: { errors: [{ detail: "already enabled" }] } }
        ]);
        expect((await api.findBundleId("app.polaris.mobile"))?.id).toBe("a");
        await expect(api.enableCapability("a", "PUSH_NOTIFICATIONS")).resolves.toBeUndefined();
    });

    it("reports what Apple said", async () => {
        const { api } = stand([{ status: 401, body: { errors: [{ detail: "Provide a valid token" }] } }]);
        await expect(api.check()).rejects.toEqual(new AppleApiError(401, "Provide a valid token"));
    });
});
