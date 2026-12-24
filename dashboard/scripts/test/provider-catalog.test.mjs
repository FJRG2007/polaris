// The published AI provider feed's writer (scripts/provider-catalog.mjs): it
// reads the table the image carries, refuses a broken record, and signs the bytes.
import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { generateKeyPairSync, verify } from "node:crypto";
import { buildFeed, curatedProviders, signatureFile } from "../provider-catalog.mjs";

const ISSUED = "2026-12-07T00:00:00.000Z";
const dashboard = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const record = {
    slug: "acme",
    name: "Acme",
    kind: "gateway",
    envVar: "ACME_API_KEY",
    summary: "",
    docsUrl: "https://acme.example/docs",
    defaultModel: { label: "A", slug: "acme/a" }
};

test("reads the image's own table, so the feed and the image cannot disagree", async () => {
    const providers = await curatedProviders(dashboard);
    assert.ok(providers.length > 50);
    assert.ok(providers.some((provider) => provider.slug === "oneaiapikey"));
    const feed = JSON.parse(buildFeed(providers, ISSUED).toString("utf8"));
    assert.equal(feed.kind, "ai-providers");
    assert.equal(feed.schema, 1);
    assert.equal(feed.providers.length, providers.length);
});

test("refuses a record the dashboard would not read", () => {
    assert.throws(() => buildFeed([{ ...record, slug: "Bad Slug" }], ISSUED), /bad slug/);
    assert.throws(() => buildFeed([record, record], ISSUED), /listed twice/);
    assert.throws(() => buildFeed([{ ...record, defaultModel: { label: "A", slug: "other/a" } }], ISSUED), /outside/);
    assert.throws(() => buildFeed([{ ...record, baseUrl: "http://acme.example" }], ISSUED), /not https/);
    assert.throws(() => buildFeed([], ISSUED), /no providers/);
});

test("signs exactly the bytes it writes", () => {
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const bytes = buildFeed([record], ISSUED);
    const sig = JSON.parse(signatureFile(bytes, privateKey.export({ type: "pkcs8", format: "pem" })));
    assert.equal(sig.keyId, "addons-2026-11");
    assert.ok(verify(null, bytes, publicKey, Buffer.from(sig.signature, "base64")));
});
