/**
 * Provider records as data: every curated record passes the schema, a bad or
 * too-new record is skipped on its own, and the signed feed is taken only when
 * its signature checks out and it is not older than the copy held.
 */

import { describe, expect, it, vi } from "vitest";
import { generateKeyPairSync, sign } from "node:crypto";

vi.mock("@polaris/db", () => ({ prisma: {} }));

const { MODEL_PROVIDER_SEEDS } = await import("../../src/lib/integrations/model-providers");
const record = await import("../../src/lib/integrations/provider-record");
const feed = await import("../../src/lib/integrations/provider-feed");
const snapshot = await import("../../src/lib/integrations/provider-catalog-snapshot");

const good = {
    slug: "acme",
    name: "Acme",
    kind: "gateway",
    envVar: "ACME_API_KEY",
    summary: "",
    docsUrl: "https://acme.example/docs",
    outsideIndex: true,
    baseUrl: "https://api.acme.example/v1",
    wire: "openai",
    defaultModel: { label: "A", slug: "acme/a" }
};

describe("provider records", () => {
    it("every record the image carries passes the schema", () => {
        const { records, skipped } = record.readProviderRecords(MODEL_PROVIDER_SEEDS);
        expect(skipped).toEqual([]);
        expect(records).toHaveLength(MODEL_PROVIDER_SEEDS.length);
    });

    it("skips a bad record on its own and keeps the rest", () => {
        const { records, skipped } = record.readProviderRecords([
            { ...good, slug: "Bad Slug" },
            { ...good, slug: "nowire", wire: undefined },
            { ...good, slug: "plain", docsUrl: "http://plain.example" },
            { ...good, slug: "numbers", free: { kind: "free", note: "100 requests a day" } },
            { ...good, slug: "future", requires: record.PROVIDER_CATALOG_LEVEL + 1 },
            { ...good, slug: "self", status: { state: "deprecated", since: "2026-12-01", reason: "renamed", replacement: "self" } },
            { ...good, slug: "elsewhere", defaultModel: { label: "A", slug: "other/a" } },
            "not an object",
            good,
            { ...good, name: "Acme again" }
        ]);
        expect(records.map((one) => one.slug)).toEqual(["acme"]);
        expect(skipped.map((one) => one.slug)).toEqual([
            "Bad Slug",
            "nowire",
            "plain",
            "numbers",
            "future",
            "self",
            "elsewhere",
            "?",
            "acme"
        ]);
    });

    it("takes the feed's record over the image's, and keeps the image's others", () => {
        const merged = record.mergeCurated(
            [good as never, { ...good, slug: "beta", defaultModel: { label: "B", slug: "beta/b" } } as never],
            [{ ...good, name: "Acme Renamed" } as never]
        );
        expect(merged.map((one) => [one.slug, one.name])).toEqual([
            ["acme", "Acme Renamed"],
            ["beta", "Acme"]
        ]);
        expect(record.mergeCurated([good as never], null)).toHaveLength(1);
    });

    it("offers only active providers, and runs all but removed ones", () => {
        const since = "2026-12-01";
        expect(record.isOffered(undefined)).toBe(true);
        expect(record.isOffered({ state: "deprecated", since, reason: "merged" })).toBe(false);
        expect(record.isRunnable({ state: "deprecated", since, reason: "merged" })).toBe(true);
        expect(record.isRunnable({ state: "removed", since, reason: "shutdown" })).toBe(false);
    });
});

describe("the signed feed", () => {
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const raw = publicKey.export({ type: "spki", format: "der" }).subarray(-32).toString("hex");
    const keys = [{ id: "test-key", publicKey: raw }];
    const document = (issued: string, providers: unknown[]) =>
        Buffer.from(JSON.stringify({ schema: 1, kind: "ai-providers", issued, providers }));
    const signed = (bytes: Buffer) =>
        JSON.stringify({ keyId: "test-key", signature: sign(null, bytes, privateKey).toString("base64") });

    it("opens a signed feed and skips its bad records", () => {
        const bytes = document("2026-12-07T00:00:00.000Z", [good, { slug: "broken" }]);
        const opened = feed.openProviderFeed(bytes, signed(bytes), keys);
        expect(opened?.providers.map((one) => one.slug)).toEqual(["acme"]);
        expect(opened?.skipped.map((one) => one.slug)).toEqual(["broken"]);
    });

    it("refuses bytes the signature is not over, and another catalog's kind", () => {
        const bytes = document("2026-12-07T00:00:00.000Z", [good]);
        const tampered = document("2026-12-07T00:00:00.000Z", [{ ...good, baseUrl: "https://evil.example/v1" }]);
        expect(feed.openProviderFeed(tampered, signed(bytes), keys)).toBeNull();
        const apps = Buffer.from(JSON.stringify({ schema: 1, kind: "apps", issued: "2026-12-07T00:00:00.000Z", apps: [] }));
        expect(feed.openProviderFeed(apps, signed(apps), keys)).toBeNull();
        expect(feed.openProviderFeed(bytes, signed(bytes))).toBeNull(); // not a trusted key
    });

    it("never takes a copy issued before the one held", () => {
        expect(feed.feedIsNewerOrSame("2026-12-07T00:00:00.000Z", null)).toBe(true);
        expect(feed.feedIsNewerOrSame("2026-12-07T00:00:00.000Z", "2026-12-07T00:00:00.000Z")).toBe(true);
        expect(feed.feedIsNewerOrSame("2026-12-06T00:00:00.000Z", "2026-12-07T00:00:00.000Z")).toBe(false);
    });

    it("a held feed stands over the image's table in what the readers see", () => {
        const before = snapshot.seedCatalogProviders().length;
        snapshot.holdFeedRecords([{ ...good, slug: "coarena", name: "Coarena Next", envVar: "COARENA_API_KEY", defaultModel: { label: "C", slug: "coarena/c" } } as never, good as never]);
        const rows = snapshot.seedCatalogProviders();
        expect(rows).toHaveLength(before + 1);
        expect(rows.find((row) => row.slug === "coarena")?.name).toBe("Coarena Next");
        snapshot.holdFeedRecords(null);
        expect(snapshot.seedCatalogProviders()).toHaveLength(before);
    });
});
