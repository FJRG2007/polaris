"use client";

/**
 * The exchange rates the search calculator converts with, on the reader's side:
 * the last ones read are kept in this browser and answer at once, and they are
 * asked for again (`/api/search/rates`) only when a question needs a currency
 * and what is kept is an hour old or missing. Nothing is requested for a search
 * that has no money in it.
 */

import * as core from "@polaris/core";
import { useEffect, useState } from "react";

const STORAGE_KEY = "polaris:search:currency-rates";
const FRESH_MS = 60 * 60 * 1000;
/** How long a failed request waits before the next one. */
const RETRY_MS = 5 * 60 * 1000;

interface Kept {
    readonly rates: core.CurrencyRates;
    readonly at: number;
}

let memory: Kept | null | undefined;
let inflight: Promise<Kept | null> | null = null;
let failedAt = Number.NEGATIVE_INFINITY;

function kept(): Kept | null {
    if (memory !== undefined) return memory;
    memory = null;
    try {
        const raw = window.localStorage.getItem(STORAGE_KEY);
        if (raw) {
            const parsed = JSON.parse(raw) as { rates?: unknown; at?: unknown };
            const rates = core.parseCurrencyRates(parsed.rates);
            if (rates && typeof parsed.at === "number") memory = { rates, at: parsed.at };
        }
    } catch {
        // Storage blocked or holding something else: ask the server instead.
    }
    return memory;
}

function refresh(): Promise<Kept | null> {
    inflight ??= fetch("/api/search/rates", { headers: { accept: "application/json" } })
        .then(async (response) => {
            if (!response.ok) throw new Error(String(response.status));
            const body = (await response.json()) as { rates?: unknown };
            const rates = core.parseCurrencyRates(body.rates);
            if (!rates) throw new Error("no rates");
            memory = { rates, at: Date.now() };
            try {
                window.localStorage.setItem(STORAGE_KEY, JSON.stringify(memory));
            } catch {
                // Kept for this visit only.
            }
            return memory;
        })
        .catch(() => {
            failedAt = Date.now();
            return memory ?? null;
        })
        .finally(() => {
            inflight = null;
        });
    return inflight;
}

/** The rates to work with, or null; `wanted` when what is typed needs one. */
export function useCurrencyRates(wanted: boolean): core.CurrencyRates | null {
    const [rates, setRates] = useState<core.CurrencyRates | null>(null);

    useEffect(() => {
        if (!wanted) return;
        const current = kept();
        if (current) setRates(current.rates);
        const now = Date.now();
        if ((current && now - current.at < FRESH_MS) || now - failedAt < RETRY_MS) return;
        let live = true;
        void refresh().then((next) => {
            if (live && next) setRates(next.rates);
        });
        return () => {
            live = false;
        };
    }, [wanted]);

    return rates;
}

/** Forgets what was read and any failed request, for tests. */
export function forgetCurrencyRates(): void {
    memory = undefined;
    inflight = null;
    failedAt = Number.NEGATIVE_INFINITY;
}
