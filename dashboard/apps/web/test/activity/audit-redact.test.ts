/**
 * What of an audit entry's metadata may leave the server: credentials, key
 * material and host paths never do, whatever field they sit in, and everything
 * a reader needs to understand the entry still does.
 */

import { describe, expect, it } from "vitest";
import { REDACTED, redactAuditMetadata, redactAuditObject } from "@/lib/audit-redact";

describe("audit metadata redaction", () => {
    it("removes a value whose field names a credential", () => {
        const out = redactAuditObject({
            token: "abc",
            apiKey: "k-1",
            client_secret: "s",
            "recovery-codes": ["1", "2"],
            password: "hunter2",
            privateKey: { kty: "EC" }
        });
        expect(out).toEqual({
            token: REDACTED,
            apiKey: REDACTED,
            client_secret: REDACTED,
            "recovery-codes": REDACTED,
            password: REDACTED,
            privateKey: REDACTED
        });
    });

    it("keeps a flag or a count that only says whether", () => {
        expect(redactAuditObject({ password: true, secrets: 3, hasPassword: false })).toEqual({
            password: true,
            secrets: 3,
            hasPassword: false
        });
    });

    it("judges a field by its words, not by letters inside them", () => {
        expect(redactAuditObject({ footprint: "small", seeded: "yes", keyName: "deploy" })).toEqual(
            {
                footprint: "small",
                seeded: "yes",
                keyName: "deploy"
            }
        );
    });

    it("removes a credential whatever its field is called", () => {
        const out = redactAuditObject({
            note: "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl",
            header: "Bearer abc.def",
            pem: "-----BEGIN PRIVATE KEY-----\nMIIE",
            blob: "a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4"
        }) as Record<string, string>;
        expect(Object.values(out).every((value) => value === REDACTED)).toBe(true);
    });

    it("keeps an identifier, a name and a path inside somebody's Drive", () => {
        const kept = {
            id: "018f0000-0000-7000-8000-000000000001",
            name: "Quarterly report.pdf",
            path: "/Documents/2026/report.pdf",
            via: "dbsc",
            alg: "ES256"
        };
        expect(redactAuditObject(kept)).toEqual(kept);
    });

    it("removes a path on the host's own disk", () => {
        expect(
            redactAuditObject({ dir: "/var/lib/polaris/data", win: "C:\\polaris\\data" })
        ).toEqual({
            dir: REDACTED,
            win: REDACTED
        });
    });

    it("keeps where a URL points but not who it signed in as or its query", () => {
        expect(redactAuditObject({ url: "https://user:pw@example.test/reset?code=123" })).toEqual({
            url: "https://example.test/reset"
        });
    });

    it("walks nested objects and arrays", () => {
        expect(redactAuditObject({ hosts: [{ name: "a", token: "t" }] })).toEqual({
            hosts: [{ name: "a", token: REDACTED }]
        });
    });

    it("serializes again, and drops what is not a document at all", () => {
        expect(redactAuditMetadata('{"via":"dbsc","token":"x"}')).toBe(
            `{"via":"dbsc","token":"${REDACTED}"}`
        );
        expect(redactAuditMetadata("")).toBe("");
        expect(redactAuditMetadata(null)).toBe("");
        expect(redactAuditMetadata("not json, maybe a secret")).toBe("");
    });
});
