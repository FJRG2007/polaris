/**
 * One question to an external check: signed, bounded in time and size, and
 * answered with a verdict or with why there is none.
 *
 * Signed the Standard Webhooks way (id, timestamp and body, HMAC-SHA256), so a
 * service verifies it with a library it already has.
 *
 * Server-only.
 */

import { createHmac, randomBytes } from "node:crypto";
import { configuredRequest, readCapped, RefusedAddressError } from "@/lib/safe-fetch";
import { checkAddress, readVerdict, type CheckHeader, type Verdict } from "@/lib/polar/checkpoints/schema";

const ANSWER_MOST = 64 * 1024;
export const FRAME_MOST = 16 * 1024 * 1024;
const RETRY_AFTER_MS = 100;

export type CheckFailure = "refused" | "timeout" | "network" | "http" | "unreadable" | "too_large" | "paused";

export interface CheckTarget {
    url: string;
    secret: string;
    headers: readonly CheckHeader[];
    timeoutMs: number;
    /** An administrator's own check may live on the instance's network. */
    instance: boolean;
}

export type CheckAnswer = { ms: number } & ({ verdict: Verdict } | { failure: CheckFailure; status?: number });

export const newCheckSecret = (): string => `whsec_${randomBytes(32).toString("base64")}`;

export function signFrame(secret: string, id: string, timestamp: number, body: string): string {
    const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
    return `v1,${createHmac("sha256", key).update(`${id}.${timestamp}.${body}`).digest("base64")}`;
}

export async function askCheck(
    target: CheckTarget,
    id: string,
    body: string,
    signal?: AbortSignal,
    request: typeof configuredRequest = configuredRequest
): Promise<CheckAnswer> {
    const started = Date.now();
    const failed = (failure: CheckFailure, status?: number): CheckAnswer => ({
        ms: Date.now() - started,
        failure,
        ...(status ? { status } : {})
    });
    if (Buffer.byteLength(body) > FRAME_MOST) return failed("too_large");
    if (!checkAddress(target.url, target.instance)) return failed("refused");
    const timestamp = Math.floor(started / 1000);
    const headers = {
        ...Object.fromEntries(target.headers.map((header) => [header.name, header.value])),
        "content-type": "application/json",
        "user-agent": "Polaris/1.0 (+check)",
        "webhook-id": id,
        "webhook-timestamp": String(timestamp),
        "webhook-signature": signFrame(target.secret, id, timestamp, body)
    };
    for (let attempt = 0; ; attempt++) {
        const left = target.timeoutMs - (Date.now() - started);
        if (left <= 0) return failed("timeout");
        try {
            const response = await request(
                target.url,
                { method: "POST", headers, body, timeoutMs: left, ...(signal ? { signal } : {}) },
                { allowPrivate: target.instance }
            );
            if (response.status !== 200) {
                await response.body?.cancel().catch(() => undefined);
                return failed("http", response.status);
            }
            const bytes = await readCapped(response as unknown as Parameters<typeof readCapped>[0], ANSWER_MOST);
            const verdict = bytes && readVerdict(Buffer.from(bytes).toString("utf8"));
            return verdict ? { ms: Date.now() - started, verdict } : failed("unreadable");
        } catch (error) {
            // The person left: there is nothing to decide.
            if (signal?.aborted) throw error;
            if (error instanceof RefusedAddressError) return failed("refused");
            if ((error as Error).name === "TimeoutError") return failed("timeout");
            // Once more, for a connection that never opened.
            if (attempt > 0) return failed("network");
            await new Promise((resolve) => setTimeout(resolve, RETRY_AFTER_MS));
        }
    }
}
