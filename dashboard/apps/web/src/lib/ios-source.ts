/**
 * The AltStore and SideStore app source this server publishes, so a phone can
 * add one address and be offered each new version. The file itself is written by
 * the release job from the built app (`.github/workflows/mobile.yml`) and
 * relayed from the newest `ios-v*` release, whose own address changes with
 * every version.
 */

import { z } from "zod";

/** The address the downloads page hands to SideStore and AltStore. */
export const IOS_SOURCE_ROUTE = "/api/polaris/ios-source";

/** A source with one version is a couple of KiB. */
const MAX_BYTES = 64 * 1024;
const FETCH_TIMEOUT_MS = 10_000;

const version = z
    .object({
        version: z.string().min(1),
        downloadURL: z.string().url().startsWith("https://"),
        size: z.number().int().positive()
    })
    .passthrough();

const app = z
    .object({ bundleIdentifier: z.string().min(1), versions: z.array(version).min(1) })
    .passthrough();

const source = z
    .object({
        name: z.string().min(1),
        identifier: z.string().min(1),
        apps: z.array(app).min(1)
    })
    .passthrough();

/** One slot: a release asset's address names its tag, so its bytes never change. */
let held: { url: string; body: string } | null = null;

/** The source file at `url`, or null when it cannot be fetched or is not one. */
export async function iosSource(url: string): Promise<string | null> {
    if (held?.url === url) return held.body;
    try {
        const response = await fetch(url, {
            redirect: "follow",
            signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)
        });
        if (!response.ok) return null;
        if (Number(response.headers.get("content-length") ?? 0) > MAX_BYTES) return null;
        const body = await response.text();
        if (body.length > MAX_BYTES || !source.safeParse(JSON.parse(body)).success) return null;
        held = { url, body };
        return body;
    } catch {
        return null;
    }
}
