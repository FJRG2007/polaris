/**
 * In-memory stand-ins for the stores the sign-in check reads: the Setting
 * table and the rate-limit table (with its unique key), so a replayed
 * challenge collides the way it does in PostgreSQL. Each test file mocks the
 * modules with these and calls `resetStores()` before every test.
 */

import { vi } from "vitest";
import { solveChallenge } from "altcha-lib";
import { deriveKey } from "altcha-lib/algorithms/pbkdf2";
import type { CaptchaProof, PowChallenge } from "@/lib/captcha/shared";

export const settings = new Map<string, string>();
export const counters = new Map<string, { count: number; windowStart: Date; expiresAt: Date }>();

export function resetStores(): void {
    settings.clear();
    counters.clear();
}

export const settingStoreMock = {
    getSetting: async (key: string) => settings.get(key) ?? null,
    setSetting: async (key: string, value: string | null) => {
        if (value === null) settings.delete(key);
        else settings.set(key, value);
    },
    swapSetting: async (key: string, expected: string | null, value: string) => {
        if ((settings.get(key) ?? null) !== expected) return false;
        settings.set(key, value);
        return true;
    }
};

export const dbMock = {
    prisma: {
        rateLimitCounter: {
            create: vi.fn(async ({ data }: { data: { key: string; count: number; windowStart: Date; expiresAt: Date } }) => {
                if (counters.has(data.key)) throw Object.assign(new Error("Unique constraint"), { code: "P2002" });
                counters.set(data.key, { count: data.count, windowStart: data.windowStart, expiresAt: data.expiresAt });
                return data;
            }),
            findMany: async ({ where }: { where: { key: { in: string[] } } }) =>
                where.key.in.flatMap((key) => (counters.has(key) ? [counters.get(key)!] : []))
        }
    }
};

export const rateLimitMock = {
    rateLimit: vi.fn(async (key: string, _limit: number, windowMs: number) => {
        const now = new Date();
        const row = counters.get(key);
        if (row) row.count += 1;
        else counters.set(key, { count: 1, windowStart: now, expiresAt: new Date(now.getTime() + windowMs) });
        return { ok: true, retryAfterMs: 0 };
    })
};

export const configMock = { loadEnv: () => ({ POLARIS_MASTER_KEY: Buffer.alloc(32, 7).toString("base64") }) };

/** Do the work a browser would, in Node. */
export async function solve(challenge: PowChallenge): Promise<NonNullable<CaptchaProof["pow"]>> {
    const solution = await solveChallenge({ challenge: challenge as never, deriveKey });
    if (!solution) throw new Error("could not solve the fixture challenge");
    return { challenge, solution } as NonNullable<CaptchaProof["pow"]>;
}

/** A stub `fetch` answering one JSON body (or throwing, for a network failure). */
export function answering(status: number, body: unknown): typeof fetch & { calls: Array<[string, RequestInit]> } {
    const calls: Array<[string, RequestInit]> = [];
    const stub = (async (url: string, init: RequestInit) => {
        calls.push([url, init]);
        return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    }) as unknown as typeof fetch & { calls: Array<[string, RequestInit]> };
    stub.calls = calls;
    return stub;
}

export function offline(): typeof fetch {
    return (async () => {
        throw new TypeError("fetch failed");
    }) as unknown as typeof fetch;
}
