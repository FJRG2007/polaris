/** From a saved key to a provisioning profile, against a stand-in for Apple and an in-memory account. */

import * as asn1 from "asn1js";
import { generateKeyPairSync } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { store } = vi.hoisted(() => ({
    store: {
        account: null as Record<string, unknown> | null,
        devices: [] as Array<Record<string, unknown>>
    }
}));

vi.mock("@polaris/db", () => ({
    prisma: {
        appleDeveloperAccount: {
            findUnique: async () => store.account && { ...store.account },
            update: async ({ data }: { data: Record<string, unknown> }) => Object.assign(store.account!, data),
            updateMany: async ({ data }: { data: Record<string, unknown> }) => Object.assign(store.account!, data)
        },
        appleDevice: {
            findMany: async () => store.devices.map((device) => ({ ...device })),
            update: async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) =>
                Object.assign(store.devices.find((device) => device["id"] === where.id)!, data),
            updateMany: async ({ where, data }: { where: { appleId: { in: string[] } }; data: object }) => {
                for (const device of store.devices) {
                    if (where.appleId.in.includes(String(device["appleId"]))) Object.assign(device, data);
                }
            }
        }
    }
}));
vi.mock("@polaris/config", () => ({ loadEnv: () => ({ POLARIS_MASTER_KEY: "test" }) }));
vi.mock("@polaris/storage", () => ({
    encryptSecret: (secret: string) => ({ ciphertext: Buffer.from(secret), nonce: Buffer.from("n"), keyId: "k" }),
    decryptSecret: (blob: { ciphertext: Buffer }) => blob.ciphertext.toString()
}));
// The certificate Apple hands back is only read for its end date.
vi.mock("node:crypto", async (original) => ({
    ...(await original<typeof import("node:crypto")>()),
    X509Certificate: class {
        validTo = "Jan 1 00:00:00 2100 GMT";
        toString(): string {
            return "CERT";
        }
    }
}));

import { provision, readProfile } from "@/lib/ios-install/account";

function profileContent(): string {
    const xml = `<plist version="1.0"><dict><key>TeamIdentifier</key><array><string>TEAM123456</string></array>
<key>TeamName</key><string>Example Team</string><key>ExpirationDate</key><date>2100-01-01T00:00:00Z</date></dict></plist>`;
    const explicit = (value: unknown) =>
        new asn1.Constructed({ idBlock: { tagClass: 3, tagNumber: 0 }, value: [value as never] });
    const oid = (value: string) => new asn1.ObjectIdentifier({ value });
    const content = new asn1.Sequence({
        value: [oid("1.2.840.113549.1.7.1"), explicit(new asn1.OctetString({ valueHex: Buffer.from(xml) }))]
    });
    const signed = new asn1.Sequence({
        value: [new asn1.Integer({ value: 1 }), new asn1.Set({ value: [] }), content]
    });
    const outer = new asn1.Sequence({ value: [oid("1.2.840.113549.1.7.2"), explicit(signed)] });
    return Buffer.from(outer.toBER()).toString("base64");
}

const calls: string[] = [];
let takenBundle = false;

beforeEach(() => {
    calls.length = 0;
    takenBundle = false;
    const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    store.account = {
        id: "default",
        keyId: "ABCDE12345",
        issuerId: "11111111-2222-3333-4444-555555555555",
        apiKeyCiphertext: Buffer.from(privateKey.export({ type: "pkcs8", format: "pem" }).toString()),
        apiKeyNonce: Buffer.from("n"),
        apiKeyKeyId: "k"
    };
    store.devices = [{ id: "d1", udid: "00008120-000A1B2C3D4E001E", product: "iPhone15,2" }];
    const resource = (id: string, attributes: object = {}) => ({ data: { id, attributes } });
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
        const path = new URL(url).pathname;
        calls.push(`${init.method} ${path}`);
        const body = init.body ? (JSON.parse(String(init.body)) as { data: { attributes?: { identifier?: string } } }) : null;
        if (init.method === "GET") return Response.json({ data: [] });
        if (path === "/v1/bundleIds" && takenBundle && body?.data.attributes?.identifier === "app.polaris.mobile") {
            return Response.json({ errors: [{ detail: "not available" }] }, { status: 409 });
        }
        if (path === "/v1/certificates") return Response.json(resource("cert", { certificateContent: "AA==" }));
        if (path === "/v1/devices") return Response.json(resource("apple-d1", { status: "ENABLED", deviceClass: "IPHONE" }));
        if (path === "/v1/profiles") return Response.json(resource("profile", { profileContent: profileContent() }));
        return Response.json(resource("bundle"));
    });
});

describe("provisioning", () => {
    it("makes the certificate, the identifier, the device and the profile, once", async () => {
        await provision();
        expect(store.account).toMatchObject({
            certResourceId: "cert",
            bundleIdentifier: "app.polaris.mobile",
            profileResourceId: "profile",
            teamId: "TEAM123456",
            iphoneCount: 1,
            lastError: null
        });
        expect(store.devices[0]).toMatchObject({ appleId: "apple-d1", status: "ENABLED", inProfile: true });
        expect(calls).toContain("POST /v1/bundleIdCapabilities");
    });

    it("takes an identifier of its own when another team holds the published one", async () => {
        takenBundle = true;
        await provision();
        expect(store.account!["bundleIdentifier"]).toMatch(/^app\.polaris\.mobile\.t[0-9a-f]{10}$/);
    });

    it("keeps what Apple refused for the administrator", async () => {
        vi.stubGlobal("fetch", async () => Response.json({ errors: [{ detail: "Forbidden" }] }, { status: 403 }));
        await provision();
        expect(store.account!["lastError"]).toBe("Forbidden");
    });

    it("reads the team and the end date out of a profile", () => {
        expect(readProfile(profileContent())).toEqual({
            teamId: "TEAM123456",
            teamName: "Example Team",
            expiresAt: new Date("2100-01-01T00:00:00Z")
        });
    });
});
