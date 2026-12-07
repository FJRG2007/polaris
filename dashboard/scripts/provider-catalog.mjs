#!/usr/bin/env node
/**
 * Write and sign the published AI provider feed.
 *
 *   node scripts/provider-catalog.mjs <out-dir>
 *
 * The feed is the curated provider table the dashboard image carries
 * (`apps/web/src/lib/integrations/model-providers.ts`), read here with Node's
 * own TypeScript type stripping so there is one table and not two. An
 * installed Polaris reads the result at runtime (`provider-feed.ts`), so a
 * provider added, corrected, deprecated or removed on main reaches it without
 * a dashboard update.
 *
 * Signed with the add-ons key the app catalog uses (DEVICE_ADDONS_SIGNING_KEY,
 * a PKCS#8 PEM, key id `addons-2026-11`), whose public half the dashboard
 * already trusts. It cannot be read as either other catalog: it says
 * `"kind": "ai-providers"` and has no `apps` or `plugins` list.
 *
 * The dashboard validates every record with its own schema and skips a bad
 * one; this script refuses the obviously broken ones so they never ship.
 */

import { join, resolve, dirname } from "node:path";
import { mkdirSync, writeFileSync } from "node:fs";
import { createPrivateKey, sign } from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";

const KEY_ID = "addons-2026-11";
const SLUG = /^[a-z0-9][a-z0-9.-]{0,79}$/;
const ENV_VAR = /^[A-Z][A-Z0-9_]{1,80}$/;

/** The table, as the image carries it. */
export async function curatedProviders(dashboard) {
    const file = join(dashboard, "apps", "web", "src", "lib", "integrations", "model-providers.ts");
    const module = await import(pathToFileURL(file).href);
    return module.MODEL_PROVIDER_SEEDS;
}

/**
 * The feed document for `providers`. Throws, naming the record, for one that
 * is plainly not a provider: a bad record must stop the publish.
 */
export function buildFeed(providers, issued) {
    if (!Array.isArray(providers) || providers.length === 0) throw new Error("no providers to publish");
    const seen = new Set();
    for (const record of providers) {
        const name = record?.slug ?? "?";
        if (!SLUG.test(record?.slug ?? "")) throw new Error(`provider ${name}: bad slug`);
        if (seen.has(record.slug)) throw new Error(`provider ${name}: listed twice`);
        seen.add(record.slug);
        if (!ENV_VAR.test(record.envVar ?? "")) throw new Error(`provider ${name}: bad envVar`);
        if (typeof record.name !== "string" || !record.name.trim()) throw new Error(`provider ${name}: no name`);
        if (!String(record.defaultModel?.slug ?? "").startsWith(`${record.slug}/`))
            throw new Error(`provider ${name}: default model outside the provider`);
        for (const key of ["docsUrl", "keyUrl", "probe", "baseUrl", "anthropicBaseUrl"]) {
            if (record[key] !== undefined && !String(record[key]).startsWith("https://"))
                throw new Error(`provider ${name}: ${key} is not https`);
        }
    }
    return Buffer.from(`${JSON.stringify({ schema: 1, kind: "ai-providers", issued, providers }, null, 2)}\n`);
}

/** The signature file the dashboard checks (`catalogSigned`). */
export function signatureFile(bytes, pem, keyId = KEY_ID) {
    return JSON.stringify({ keyId, signature: sign(null, bytes, createPrivateKey(pem)).toString("base64") });
}

const invoked = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invoked) {
    const [out] = process.argv.slice(2);
    if (!out) throw new Error("usage: provider-catalog.mjs <out-dir>");
    const pem = process.env.DEVICE_ADDONS_SIGNING_KEY;
    if (!pem) throw new Error("DEVICE_ADDONS_SIGNING_KEY is not set");
    const dashboard = resolve(dirname(fileURLToPath(import.meta.url)), "..");
    const bytes = buildFeed(await curatedProviders(dashboard), new Date().toISOString());
    mkdirSync(out, { recursive: true });
    writeFileSync(join(out, "ai-providers.json"), bytes);
    writeFileSync(join(out, "ai-providers.json.sig"), signatureFile(bytes, pem));
    console.log(`ai-providers.json: ${bytes.byteLength} bytes`);
}
