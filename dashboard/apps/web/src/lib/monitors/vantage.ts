/**
 * A check made from several places: what each place's answer means, and the one
 * verdict they give together. A thing is down when more than half of the places
 * that could tell say so, so one place losing its own line is not an outage.
 *
 * Pure.
 */

import { z } from "zod";
import { SAFE_METHODS, statusMatches } from "./checks";
import type { CheckError, CheckKind, CheckOutcome, CheckSpec } from "./checks";

export const MAX_VANTAGES = 5;

/** The kinds another server can be asked about. */
export function asksElsewhere(kind: string): boolean {
    const kinds: readonly CheckKind[] = ["http", "tcp", "ping", "tls"];
    return kinds.includes(kind as CheckKind);
}

/** One place's answer. `ok` is null when it could not tell. */
export interface PlaceResult {
    readonly id: string;
    readonly name: string;
    readonly ok: boolean | null;
    readonly latencyMs: number | null;
    readonly error: CheckError | null;
}

const stored = z.array(
    z.object({
        id: z.string(),
        name: z.string(),
        ok: z.boolean().nullable(),
        latencyMs: z.number().nullable(),
        error: z.string().nullable()
    })
);

/** What the last run kept, or nothing when it kept nothing readable. */
export function readPlaces(text: string | null): PlaceResult[] {
    if (!text) return [];
    try {
        const parsed = stored.safeParse(JSON.parse(text));
        return parsed.success ? (parsed.data as PlaceResult[]) : [];
    } catch {
        return [];
    }
}

/** What a server answered, against what the check expects. Its status is only
 *  judged for a plain read: the servers never send the check's headers or body. */
export function judgePlace(
    spec: CheckSpec,
    place: {
        readonly id: string;
        readonly name: string;
        readonly answer: {
            readonly verdict: "up" | "down";
            readonly ms: number | null;
            readonly status: number | null;
        } | null;
    }
): PlaceResult {
    const { id, name, answer } = place;
    if (!answer) return { id, name, ok: null, latencyMs: null, error: null };
    if (answer.verdict === "down")
        return { id, name, ok: false, latencyMs: null, error: "network" };
    const { status } = answer;
    const plain = SAFE_METHODS.includes(spec.method ?? "GET") && !spec.headers;
    // A redirect the check follows is judged where it leads, by the check from here.
    const leads = spec.followRedirects && status !== null && status >= 300 && status < 400;
    const wrong =
        status !== null && plain && !leads && !statusMatches(status, spec.expectStatus ?? null);
    return { id, name, ok: !wrong, latencyMs: answer.ms, error: wrong ? "status" : null };
}

/** The verdict of this Polaris and the other places together. */
export function together(here: CheckOutcome, places: readonly PlaceResult[]): CheckOutcome {
    const told = places.filter((place) => place.ok !== null);
    const failing = told.filter((place) => !place.ok);
    const down = failing.length + (here.ok ? 0 : 1);
    const ok = down * 2 <= told.length + 1;
    if (ok === here.ok) return here;
    if (!ok) return { ok, latencyMs: null, error: failing[0]!.error };
    const fastest = told.flatMap((place) => (place.ok ? (place.latencyMs ?? []) : []));
    return { ok, latencyMs: fastest.length > 0 ? Math.min(...fastest) : null, error: null };
}
