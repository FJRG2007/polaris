/**
 * The DNS-01 answers for the instance's own name go through Polaris Cloud: each one
 * is its own challenge, removed by the id the service gave it, so the two halves of
 * a wildcard order never take each other's answer away. Only the digest is sent.
 */

import { generateKeyPairSync } from "node:crypto";
import { challengeRecordName } from "@/lib/tls/acme-dns01";
import { afterEach, describe, expect, it, vi } from "vitest";
import { polarisCloudDns01 } from "@/lib/polaris-cloud/certificate";

const { privateKey } = generateKeyPairSync("ed25519");
const credential = {
    instanceId: "0190a7c2-6d6e-7c1a-9f00-00000000000b",
    privateKeyPem: privateKey.export({ format: "pem", type: "pkcs8" }).toString()
};

afterEach(() => vi.unstubAllGlobals());

describe("polarisCloudDns01", () => {
    it("publishes each answer as its own challenge and removes it by id", async () => {
        const calls: { method: string; url: string; body: unknown }[] = [];
        let next = 0;
        vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
            calls.push({ method: init.method ?? "GET", url, body: init.body ? JSON.parse(String(init.body)) : undefined });
            if (init.method === "DELETE") return new Response(null, { status: 204 });
            next += 1;
            return Response.json(
                {
                    id: `0190a7c2-6d6e-7c1a-9f00-00000000010${next}`,
                    fqdn: "_acme-challenge.myhome.onpolaris.app",
                    value: (JSON.parse(String(init.body)) as { value: string }).value,
                    ttl: 60,
                    expiresAt: new Date(Date.now() + 1_800_000).toISOString()
                },
                { status: 201 }
            );
        });
        const provider = polarisCloudDns01(credential);
        expect(provider.kind).toBe("polaris-cloud");
        const name = challengeRecordName("*.myhome.onpolaris.app");
        const wildcard = await provider.present(name, "a".repeat(43));
        const apex = await provider.present(challengeRecordName("myhome.onpolaris.app"), "b".repeat(43));
        expect(wildcard).not.toBe(apex);
        expect(calls[0]).toMatchObject({
            method: "POST",
            url: "https://api.onpolaris.app/v1/acme/challenges",
            body: { fqdn: "_acme-challenge.myhome.onpolaris.app", value: "a".repeat(43) }
        });
        await provider.cleanup(wildcard);
        expect(calls.at(-1)).toMatchObject({
            method: "DELETE",
            url: `https://api.onpolaris.app/v1/acme/challenges/${wildcard}`
        });
    });

    it("says why when the service refuses", async () => {
        vi.stubGlobal("fetch", async () =>
            Response.json({ error: "tooManyChallenges", message: "At most 4 challenges can be published at once." }, { status: 409 })
        );
        await expect(polarisCloudDns01(credential).present("_acme-challenge.myhome.onpolaris.app", "a".repeat(43))).rejects.toMatchObject({
            code: "tooManyChallenges"
        });
    });
});
