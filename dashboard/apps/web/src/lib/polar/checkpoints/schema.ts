/**
 * What an external check is, validated the same way on the screen and on the
 * server: an address of the company's own that is asked before a message, a
 * tool call or an answer goes on.
 */

import { z } from "zod";

export const CHECK_PHASES = ["prompt", "tool_call", "answer"] as const;
export type CheckPhase = (typeof CHECK_PHASES)[number];
export const CHECK_MODES = ["on", "monitor", "off"] as const;
export type CheckMode = (typeof CHECK_MODES)[number];

/** Checks one list may hold: each one adds its wait to every call. */
export const CHECKS_MOST = 10;
export const HEADERS_MOST = 16;

/** Written by the request itself, so a header of the same name is refused. */
const RESERVED =
    /^(webhook-.*|content-.*|host|connection|transfer-encoding|accept-encoding|user-agent|cookie|expect|upgrade|te|trailer|proxy-.*)$/i;

export const headerSchema = z.object({
    name: z
        .string()
        .trim()
        .regex(/^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,100}$/)
        .refine((name) => !RESERVED.test(name)),
    value: z
        .string()
        .trim()
        .min(1)
        .max(2000)
        .regex(/^[\x20-\x7e]+$/)
});
export type CheckHeader = z.infer<typeof headerSchema>;

export const checkInputSchema = z.object({
    name: z.string().trim().min(1).max(80),
    mode: z.enum(CHECK_MODES),
    phases: z.array(z.enum(CHECK_PHASES)).min(1).max(CHECK_PHASES.length),
    timeoutMs: z.number().int().min(500).max(10_000),
    /** What happens to the call when the address does not answer. */
    onFailure: z.enum(["block", "allow"]),
    /** Send who is asking: their name, email and teams. */
    includePerson: z.boolean(),
    /** Empty is everyone the list covers. */
    teams: z.array(z.string().uuid()).max(50),
    /** Null keeps the stored one, which never comes back to the screen. */
    url: z.string().trim().min(1).max(2000).nullable(),
    headers: z.array(headerSchema).max(HEADERS_MOST).nullable()
});
export type CheckInput = z.infer<typeof checkInputSchema>;

/** The address as it may be used, or null. Plain http is only for a server on
 *  the instance's own network, which only an administrator may name. */
export function checkAddress(address: string, instance: boolean): URL | null {
    let url: URL;
    try {
        url = new URL(address);
    } catch {
        return null;
    }
    if (url.username || url.password) return null;
    if (url.protocol === "https:") return url;
    return instance && url.protocol === "http:" ? url : null;
}

const verdictSchema = z.object({
    action: z.enum(["allow", "deny"]),
    deny_reason: z.string().nullish().catch(null),
    reference_id: z.string().nullish().catch(null)
});

export interface Verdict {
    allowed: boolean;
    reason: string;
    /** The service's own id for the refusal, for the log. */
    reference: string;
}

/** The service's answer, or null when it is not one. */
export function readVerdict(body: string): Verdict | null {
    let parsed: unknown;
    try {
        parsed = JSON.parse(body);
    } catch {
        return null;
    }
    const verdict = verdictSchema.safeParse(parsed);
    if (!verdict.success) return null;
    const reference = verdict.data.reference_id ?? "";
    return {
        allowed: verdict.data.action === "allow",
        reason: (verdict.data.deny_reason ?? "").trim().slice(0, 500),
        reference: /^[A-Za-z0-9._:/-]{1,50}$/.test(reference) ? reference : ""
    };
}
