/**
 * What this instance keeps about Polaris Cloud, in three Settings:
 *
 * - `cloud.link` - the credential: the instance id the service gave, the name, and
 *   the Ed25519 private key, sealed with the master key like every other stored
 *   secret. Absent until the instance is linked.
 * - `cloud.pending` - a link waiting for approval: the request id, the PKCE verifier
 *   and the key the link will use, sealed too. Ten minutes at most.
 * - `cloud.status` - what the scheduled pass last saw. No secrets; it is what the
 *   card reads, so the screen never waits on the service.
 *
 * Every read is validated, and a value this version cannot parse reads as absent
 * rather than half-trusted: an unreadable link is "not linked", which the screen
 * can recover from with one button.
 */

import { z } from "zod";
import { CLOUD_ZONE } from "./contract";
import { getSetting, setSetting } from "@/lib/setting-store";
import { openText, sealText } from "@/lib/tls/managed-certificates";

const LINK_KEY = "cloud.link";
const PENDING_KEY = "cloud.pending";
const STATUS_KEY = "cloud.status";

const linkSchema = z.object({
    instanceId: z.string().uuid(),
    name: z.string().min(1).max(63),
    hostname: z.string().min(1).max(253),
    /** Sealed PKCS#8 PEM. */
    key: z.string().min(1),
    linkedAt: z.string(),
    /** Set when the service answered that this credential was unlinked. */
    revoked: z.boolean().default(false)
});
export type StoredLink = z.infer<typeof linkSchema>;

const pendingSchema = z.object({
    requestId: z.string().uuid(),
    authorizeUrl: z.string().url(),
    expiresAt: z.string(),
    /** Sealed PKCS#8 PEM of the key this link will use. */
    key: z.string().min(1),
    /** Sealed PKCS#8 PEM of the PKCE verifier. */
    verifier: z.string().min(1),
    /** Echoed back on the redirect, checked before the code is exchanged. */
    state: z.string().min(16).max(200),
    /** Whether the approval comes back to this dashboard by itself. */
    redirect: z.boolean()
});
export type StoredPending = z.infer<typeof pendingSchema>;

const errorSchema = z.object({
    code: z.string().max(64),
    message: z.string().max(500),
    at: z.string()
});
export type CloudProblem = z.infer<typeof errorSchema>;

const statusSchema = z.object({
    lastHeartbeatAt: z.number().nullable().default(null),
    nextHeartbeatAt: z.number().nullable().default(null),
    retryAt: z.number().nullable().default(null),
    failures: z.number().int().min(0).default(0),
    error: errorSchema.nullable().default(null),
    intervalSeconds: z.number().int().positive().default(300),
    ipv4: z.string().nullable().default(null),
    ipv6: z.string().nullable().default(null),
    published: z.boolean().default(false),
    suspended: z.string().max(500).nullable().default(null),
    warnings: z
        .array(z.object({ code: z.string(), message: z.string(), until: z.string().optional() }))
        .max(20)
        .default([]),
    plan: z.string().max(40).nullable().default(null),
    viewReadAt: z.number().nullable().default(null),
    games: z
        .array(z.object({ label: z.string(), port: z.number().int(), hostname: z.string().nullable() }))
        .max(200)
        .default([]),
    gamesHash: z.string().nullable().default(null),
    gamesError: errorSchema.nullable().default(null),
    certRetryAt: z.number().nullable().default(null),
    certFailures: z.number().int().min(0).default(0),
    certError: errorSchema.nullable().default(null)
});
export type CloudStatus = z.infer<typeof statusSchema>;

export const EMPTY_STATUS: CloudStatus = statusSchema.parse({});

async function readJson<T extends z.ZodTypeAny>(key: string, schema: T): Promise<z.infer<T> | null> {
    const raw = await getSetting(key);
    if (!raw) return null;
    try {
        const parsed = schema.safeParse(JSON.parse(raw));
        return parsed.success ? parsed.data : null;
    } catch {
        return null;
    }
}

export async function readLink(): Promise<StoredLink | null> {
    return readJson(LINK_KEY, linkSchema);
}

export async function writeLink(link: StoredLink | null): Promise<void> {
    await setSetting(LINK_KEY, link ? JSON.stringify(linkSchema.parse(link)) : null);
}

export async function readPending(): Promise<StoredPending | null> {
    return readJson(PENDING_KEY, pendingSchema);
}

export async function writePending(pending: StoredPending | null): Promise<void> {
    await setSetting(PENDING_KEY, pending ? JSON.stringify(pendingSchema.parse(pending)) : null);
}

export async function readStatus(): Promise<CloudStatus> {
    return (await readJson(STATUS_KEY, statusSchema)) ?? EMPTY_STATUS;
}

export async function writeStatus(status: CloudStatus | null): Promise<void> {
    await setSetting(STATUS_KEY, status ? JSON.stringify(statusSchema.parse(status)) : null);
}

/** Read, change and write the status in one step. */
export async function updateStatus(change: (status: CloudStatus) => CloudStatus): Promise<CloudStatus> {
    const next = change(await readStatus());
    await writeStatus(next);
    return next;
}

/** Seal a secret with the master key, as every other stored credential is. */
export function seal(value: string): string {
    return sealText(value);
}

/** Open a sealed value, or throw: a key that cannot be opened is a link that cannot
 *  sign, which the caller reports instead of sending an unsigned call. */
export function unseal(value: string): string {
    const opened = openText(value);
    if (opened === null) throw new Error("A stored Polaris Cloud key could not be opened.");
    return opened;
}

export function problem(code: string, message: string, now: number = Date.now()): CloudProblem {
    return { code: code.slice(0, 64), message: message.slice(0, 500), at: new Date(now).toISOString() };
}

/** The hostname of the linked instance while the link is good: what the zone picker
 *  and the edge add. One setting read, and nothing heavier imported, so the domain
 *  modules can ask without pulling the service in. */
export async function activeCloudHostname(): Promise<string | null> {
    const link = await readLink();
    return link && !link.revoked && link.hostname.endsWith(`.${CLOUD_ZONE}`) ? link.hostname : null;
}
