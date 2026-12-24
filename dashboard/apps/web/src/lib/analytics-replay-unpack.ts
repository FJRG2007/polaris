/**
 * A replay chunk's bytes as events, for the server. Kept apart from the model so the
 * browser, which only needs the model, never pulls in zlib.
 */

import { gunzipSync, gzipSync } from "node:zlib";
import { REPLAY_CAPS, replayEventsSchema, type ReplayEvent } from "./analytics-replay-model";

/** The bytes of a chunk as a list of events, or why not. Bounded on the way out, not only on the way in. */
export function unpackChunk(body: Uint8Array, encoding: "gzip" | "raw"): { events: ReplayEvent[]; gzipped: Buffer } | { error: string } {
    if (body.length === 0 || body.length > REPLAY_CAPS.chunkBytes) return { error: "size" };
    try {
        const text =
            encoding === "gzip"
                ? gunzipSync(body, { maxOutputLength: REPLAY_CAPS.unpackedBytes }).toString("utf8")
                : Buffer.from(body).toString("utf8");
        if (text.length > REPLAY_CAPS.unpackedBytes) return { error: "size" };
        const parsed = replayEventsSchema.safeParse(JSON.parse(text));
        if (!parsed.success) return { error: "shape" };
        return { events: parsed.data, gzipped: encoding === "gzip" ? Buffer.from(body) : gzipSync(text) };
    } catch {
        return { error: "unreadable" };
    }
}
