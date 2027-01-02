/**
 * One AI provider as a record: the shape every curated provider must have,
 * whether it came with the image (`model-providers.ts`) or arrived later in the
 * signed provider feed (`provider-feed.ts`).
 *
 * The long tail of providers is data, not code. What code owns is the small
 * set of ways a provider is spoken to - by name through the public model index,
 * or by an endpoint speaking the OpenAI or Anthropic wire - and a record picks
 * one of those. A record that names anything else, or that a newer catalog
 * wrote with fields this build cannot honor (`requires`), is skipped on its
 * own and never takes the rest of the list down with it. The same rule the
 * published app catalog follows (`runtime-catalog-schema.ts`), and the one
 * VS Code's marketplace applies with `engines.vscode`.
 *
 * Client-safe and pure: nothing here reads the store or the network.
 */

import { z } from "zod";
import type { ModelProviderSeed } from "@/lib/integrations/model-providers";

/**
 * The catalog level this build reads. A record whose `requires` is higher was
 * written for a newer Polaris (a wire or a field this one does not know) and is
 * skipped until the install updates. Raise it when a field is added that an
 * older build would misread rather than ignore.
 */
export const PROVIDER_CATALOG_LEVEL = 2;

/** Why a provider stopped being offered, as the screens word it. */
export const LIFECYCLE_REASONS = ["shutdown", "renamed", "merged", "unsupported", "unlisted"] as const;
export type LifecycleReason = (typeof LIFECYCLE_REASONS)[number];

/**
 * Where a provider is in its life. Absent is active.
 *
 * - deprecated: still works for whoever already has a key, but is no longer
 *   offered to somebody connecting a new one, and the keys screen says so and
 *   names the replacement.
 * - removed: no run is handed its key any more. The stored key is kept and
 *   stays readable, so its owner can see why it stopped and move it.
 */
export interface ProviderLifecycle {
    state: "deprecated" | "removed";
    /** The day it changed, as YYYY-MM-DD. */
    since: string;
    reason: LifecycleReason;
    /** The provider to move to, by slug. */
    replacement?: string;
}

const SLUG = /^[a-z0-9][a-z0-9.-]{0,79}$/;
const ENV_VAR = /^[A-Z][A-Z0-9_]{1,80}$/;

const httpsUrl = z
    .string()
    .url()
    .max(500)
    .refine((value) => value.startsWith("https://"));

export const providerLifecycleSchema = z.object({
    state: z.enum(["deprecated", "removed"]),
    since: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    reason: z.enum(LIFECYCLE_REASONS),
    replacement: z.string().regex(SLUG).optional()
});

/** One curated provider record. Mirrors `ModelProviderSeed`. */
export const providerRecordSchema = z
    .object({
        slug: z.string().regex(SLUG),
        name: z.string().trim().min(1).max(120),
        kind: z.enum(["lab", "host", "gateway", "listed"]),
        envVar: z.string().regex(ENV_VAR),
        summary: z.string().max(300),
        docsUrl: httpsUrl,
        keyUrl: httpsUrl.optional(),
        probe: httpsUrl.optional(),
        defaultModel: z.object({
            label: z.string().min(1).max(200),
            slug: z.string().min(3).max(300)
        }),
        free: z
            .object({
                kind: z.enum(["free", "trial"]),
                // The badge promises the shape of the offer, never a figure.
                note: z
                    .string()
                    .min(1)
                    .max(200)
                    .refine((note) => !/\d/.test(note), { message: "numbers" })
            })
            .optional(),
        outsideIndex: z.boolean().optional(),
        baseUrl: httpsUrl.optional(),
        wire: z.enum(["openai", "anthropic"]).optional(),
        anthropicBaseUrl: httpsUrl.optional(),
        /** Only these two: a record never names a header that means something
         *  else on the request. */
        keyHeader: z.enum(["api-key", "x-api-key"]).optional(),
        /** A logo key the shared logo lookup (`IntegrationLogo`) knows, when it
         *  is not the slug itself. Never a URL: logos ship with the image. */
        logo: z.string().regex(SLUG).optional(),
        status: providerLifecycleSchema.optional(),
        /** The catalog level needed to read this record. */
        requires: z.number().int().min(1).max(1000).optional()
    })
    .superRefine((record, ctx) => {
        // A provider no runtime can resolve by name must say where it is.
        if (record.outsideIndex && (!record.baseUrl || !record.wire))
            ctx.addIssue({ code: "custom", path: ["baseUrl"], message: "endpoint" });
        if (record.baseUrl && !record.wire)
            ctx.addIssue({ code: "custom", path: ["wire"], message: "wire" });
        if (!record.defaultModel.slug.startsWith(`${record.slug}/`))
            ctx.addIssue({ code: "custom", path: ["defaultModel", "slug"], message: "prefix" });
        if (record.status?.replacement === record.slug)
            ctx.addIssue({ code: "custom", path: ["status", "replacement"], message: "self" });
    });

/** A record that was not taken, and why, for the log line that says so. */
export interface SkippedRecord {
    slug: string;
    why: string;
}

/**
 * The records this build can use, in order, each slug once (the first wins).
 * Anything malformed or written for a newer build is skipped and named. Pure.
 */
export function readProviderRecords(raw: readonly unknown[]): {
    records: ModelProviderSeed[];
    skipped: SkippedRecord[];
} {
    const records: ModelProviderSeed[] = [];
    const skipped: SkippedRecord[] = [];
    const seen = new Set<string>();
    for (const item of raw) {
        const slug =
            item && typeof item === "object" && typeof (item as { slug?: unknown }).slug === "string"
                ? String((item as { slug: string }).slug).slice(0, 80)
                : "?";
        const parsed = providerRecordSchema.safeParse(item);
        if (!parsed.success) {
            const issue = parsed.error.issues[0];
            skipped.push({ slug, why: `${issue?.path.join(".") || "record"}: ${issue?.message ?? "invalid"}` });
            continue;
        }
        if ((parsed.data.requires ?? 1) > PROVIDER_CATALOG_LEVEL) {
            skipped.push({ slug, why: `needs catalog level ${parsed.data.requires}` });
            continue;
        }
        if (seen.has(parsed.data.slug)) {
            skipped.push({ slug, why: "duplicate slug" });
            continue;
        }
        seen.add(parsed.data.slug);
        records.push(parsed.data as ModelProviderSeed);
    }
    return { records, skipped };
}

/** The published feed: `{ schema, kind, issued, providers }`. */
export const providerFeedSchema = z.object({
    schema: z.literal(1),
    kind: z.literal("ai-providers"),
    issued: z.string().datetime(),
    providers: z.array(z.unknown()).max(20_000)
});

export type ProviderFeed = { issued: string; providers: ModelProviderSeed[]; skipped: SkippedRecord[] };

/** A feed document read, or null when its envelope is not one. Pure. */
export function readProviderFeed(payload: unknown): ProviderFeed | null {
    const parsed = providerFeedSchema.safeParse(payload);
    if (!parsed.success) return null;
    const { records, skipped } = readProviderRecords(parsed.data.providers);
    return { issued: parsed.data.issued, providers: records, skipped };
}

/**
 * The curated list: the feed's records over the image's, slug by slug, with
 * the image's own kept for any slug the feed does not carry. Pure.
 */
export function mergeCurated(
    bundled: readonly ModelProviderSeed[],
    feed: readonly ModelProviderSeed[] | null
): ModelProviderSeed[] {
    if (!feed || feed.length === 0) return [...bundled];
    const fromFeed = new Set(feed.map((record) => record.slug));
    return [...feed, ...bundled.filter((record) => !fromFeed.has(record.slug))];
}

/** Whether a provider is offered to somebody connecting a new key. */
export function isOffered(status: ProviderLifecycle | undefined): boolean {
    return !status;
}

/** Whether a run may still be handed a key for it. */
export function isRunnable(status: ProviderLifecycle | undefined): boolean {
    return status?.state !== "removed";
}
