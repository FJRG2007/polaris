"use client";

/** Calls to the party routes. A refusal comes back as its code, never thrown. */

import type { Refusal } from "../../lib/party/http";

export type Failure = Refusal | "failed";
export type Answer<T> = { ok: true; data: T } | { ok: false; error: Failure };

export async function call<T>(
    path: string,
    method: "GET" | "POST" | "PUT" | "DELETE" = "GET",
    body?: unknown
): Promise<Answer<T>> {
    try {
        const response = await fetch(`/api/arcade/${path}`, {
            method,
            cache: "no-store",
            headers: body === undefined ? undefined : { "Content-Type": "application/json" },
            body: body === undefined ? undefined : JSON.stringify(body)
        });
        const data = (await response.json()) as T & { error?: Refusal };
        if (!response.ok) return { ok: false, error: data.error ?? "failed" };
        return { ok: true, data };
    } catch {
        return { ok: false, error: "failed" };
    }
}
