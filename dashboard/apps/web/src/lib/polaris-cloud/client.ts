/**
 * Calls to Polaris Cloud.
 *
 * Linking is unauthenticated (it is what creates the credential). Every call after
 * that carries a short token the instance signs with its own Ed25519 key: the
 * service only ever holds the public half, so there is no shared secret to leak
 * from either side, and each token is single use (`jti`) and lives five minutes at
 * most.
 *
 * Every answer is validated against `contract.ts` before it is returned, and every
 * failure becomes a `CloudApiError` carrying the service's stable code - a network
 * failure included, as `unavailable` - so callers branch on one thing.
 */

import { z } from "zod";
import { createPrivateKey, randomBytes, sign, type KeyObject } from "node:crypto";
import {
    CLOUD_API_BASE,
    CLOUD_ERROR_CODES,
    CLOUD_TOKEN_AUDIENCE,
    cloudErrorSchema,
    type CloudErrorCode
} from "./contract";

/** How long one call may take before it counts as the service being away. */
const TIMEOUT_MS = 10_000;

/** How long a token is valid. The service accepts up to five minutes. */
const TOKEN_LIFETIME_SECONDS = 120;

/** The longest service sentence kept, so a stored error never grows. */
const MESSAGE_MAX = 300;

export class CloudApiError extends Error {
    constructor(
        readonly code: CloudErrorCode,
        message: string,
        readonly status: number | null = null,
        /** Seconds the service asked to wait before polling again, when it said. */
        readonly interval: number | null = null
    ) {
        super(message);
        this.name = "CloudApiError";
    }

    /** Whether trying again later can help. */
    get transient(): boolean {
        return this.code === "unavailable" || this.code === "rateLimited";
    }
}

/** The instance's credential: its id and the private key it signs with. */
export interface CloudCredential {
    readonly instanceId: string;
    readonly privateKeyPem: string;
}

function base64url(value: Buffer | string): string {
    return Buffer.from(value).toString("base64url");
}

/** A signed, single-use token for one call. Exported for the contract test. */
export function instanceToken(
    credential: CloudCredential,
    now: number = Date.now(),
    key: KeyObject = createPrivateKey(credential.privateKeyPem)
): string {
    const iat = Math.floor(now / 1000);
    const header = base64url(JSON.stringify({ alg: "EdDSA", typ: "JWT" }));
    const payload = base64url(
        JSON.stringify({
            iss: credential.instanceId,
            sub: credential.instanceId,
            aud: CLOUD_TOKEN_AUDIENCE,
            iat,
            exp: iat + TOKEN_LIFETIME_SECONDS,
            jti: randomBytes(24).toString("base64url")
        })
    );
    const signature = sign(null, Buffer.from(`${header}.${payload}`), key);
    return `${header}.${payload}.${base64url(signature)}`;
}

function codeOf(value: string): CloudErrorCode | null {
    return (CLOUD_ERROR_CODES as readonly string[]).includes(value)
        ? (value as CloudErrorCode)
        : null;
}

/** A sentence for a status the service sent without a readable body. */
function fallbackFor(status: number): { code: CloudErrorCode; message: string } {
    if (status === 401) return { code: "unauthorized", message: "Polaris Cloud did not accept this instance's credential." };
    if (status === 429) return { code: "rateLimited", message: "Polaris Cloud asked to slow down. It is tried again shortly." };
    if (status >= 500) return { code: "unavailable", message: "Polaris Cloud is not answering right now. It is tried again shortly." };
    return { code: "invalidRequest", message: "Polaris Cloud refused the request." };
}

export interface CloudCall<T extends z.ZodTypeAny> {
    readonly method: "GET" | "POST" | "PUT" | "DELETE";
    readonly path: string;
    readonly body?: unknown;
    readonly credential?: CloudCredential;
    /** What a successful answer must look like; omitted for an empty answer. */
    readonly schema?: T;
}

/** One call. Resolves with the validated answer, or throws a `CloudApiError`. */
export async function cloudCall<T extends z.ZodTypeAny>(call: CloudCall<T>): Promise<z.infer<T>> {
    const headers: Record<string, string> = { accept: "application/json" };
    if (call.body !== undefined) headers["content-type"] = "application/json";
    if (call.credential) headers.authorization = `Bearer ${instanceToken(call.credential)}`;
    let response: Response;
    try {
        response = await fetch(`${CLOUD_API_BASE}${call.path}`, {
            method: call.method,
            headers,
            body: call.body === undefined ? undefined : JSON.stringify(call.body),
            cache: "no-store",
            redirect: "error",
            signal: AbortSignal.timeout(TIMEOUT_MS)
        });
    } catch {
        throw new CloudApiError("unavailable", "Polaris Cloud could not be reached. It is tried again shortly.");
    }
    if (!response.ok) {
        const fallback = fallbackFor(response.status);
        const parsed = cloudErrorSchema.safeParse(await response.json().catch(() => null));
        const code = (parsed.success && codeOf(parsed.data.error)) || fallback.code;
        const message = (parsed.success && parsed.data.message?.trim()) || fallback.message;
        const interval = (parsed.success && parsed.data.interval) || null;
        throw new CloudApiError(code, message.slice(0, MESSAGE_MAX), response.status, interval);
    }
    if (!call.schema || response.status === 204) return undefined as z.infer<T>;
    const parsed = call.schema.safeParse(await response.json().catch(() => null));
    if (!parsed.success) {
        throw new CloudApiError("unavailable", "Polaris Cloud answered in a way this version does not understand. Update Polaris from Settings.", response.status);
    }
    return parsed.data;
}
