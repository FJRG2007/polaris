"use client";

/**
 * The published facts of the open-weight models on screen (parameters,
 * context, quantizations, sizes) and how each fits on the place picked to run
 * it, asked a page of cards at a time. The last answers are kept for the tab
 * and drawn at once, then asked again in the background; the place picked is
 * kept for the browser, and is the place the download dialog offers first.
 */

import { Select, settingType } from "@polaris/ui";
import type { MarketItem } from "@/lib/marketplace/picks";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { localRepoOf, type CardFacts } from "@/components/polar/model-market-card";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { TargetKind, TargetReason } from "@/lib/polar/local-models/targets";
import type { ModelFacts, TargetFit } from "@/lib/polar/local-models/facts";

const ENDPOINT = "/api/polar/marketplace/local";
const CACHE_KEY = "polaris.market.facts";
const TARGET_KEY = "polaris.market.target";
/** Repositories asked at once: the server's `FACTS_MAX_IDS`, one page of cards. */
const FACTS_MAX_IDS = 30;
/** Repositories kept for the tab. */
const CACHE_MAX = 300;

export interface FactsTarget {
    kind: TargetKind;
    id: string;
    name: string | null;
    reason: TargetReason | null;
    measured: boolean;
}

interface FactsEntry {
    facts: ModelFacts | null;
    refusal: string | null;
    fits: Record<string, TargetFit | null>;
    measured?: Record<string, { tokensPerSecond: number; answers: number }>;
}

interface Cached {
    targets: FactsTarget[] | null;
    models: Record<string, FactsEntry>;
}

export const targetKeyOf = (target: Pick<FactsTarget, "kind" | "id">) =>
    `${target.kind}:${target.id}`;

function readCache(): Cached {
    try {
        const raw = window.sessionStorage.getItem(CACHE_KEY);
        const parsed = raw ? (JSON.parse(raw) as Cached) : null;
        if (parsed && typeof parsed.models === "object" && parsed.models !== null) return parsed;
    } catch {
        // A missing or unreadable cache is an empty one.
    }
    return { targets: null, models: {} };
}

function writeCache(value: Cached): void {
    try {
        const ids = Object.keys(value.models).slice(-CACHE_MAX);
        const models = Object.fromEntries(ids.map((id) => [id, value.models[id]!]));
        window.sessionStorage.setItem(CACHE_KEY, JSON.stringify({ ...value, models }));
    } catch {
        // Storage full or blocked: the next visit asks again.
    }
}

/** The place picked first: the one kept, else a ready measured one, else any. Pure. */
export function pickFactsTarget(
    targets: readonly FactsTarget[],
    kept: string | null
): FactsTarget | null {
    return (
        targets.find((target) => targetKeyOf(target) === kept) ??
        targets.find((target) => !target.reason && target.measured) ??
        targets[0] ??
        null
    );
}

export function useMarketFacts(
    items: readonly MarketItem[] | null,
    isLocal: (model: MarketItem) => boolean
) {
    const t = useTranslations("modelMarket");
    const [state, setState] = useState<Cached>({ targets: null, models: {} });
    const [kept, setKept] = useState<string | null>(null);
    const asked = useRef(new Set<string>());

    // The tab's last answers and the browser's picked place, after the first paint.
    useEffect(() => {
        setState(readCache());
        try {
            setKept(window.localStorage.getItem(TARGET_KEY));
        } catch {
            // No storage: the first ready place is offered.
        }
    }, []);

    // The places themselves, before any card asks: the orders by machine need
    // them. A failed read counts as none for this visit.
    useEffect(() => {
        void fetch(`${ENDPOINT}?targets=1`, { cache: "no-store" })
            .then(async (response) =>
                response.ok ? ((await response.json()) as { targets?: FactsTarget[] }) : null
            )
            .catch(() => null)
            .then((data) =>
                setState((previous) => ({
                    ...previous,
                    targets: data?.targets ?? previous.targets ?? []
                }))
            );
    }, []);

    const pickTarget = useCallback((key: string) => {
        setKept(key);
        try {
            window.localStorage.setItem(TARGET_KEY, key);
        } catch {
            // Kept for this visit only.
        }
    }, []);

    useEffect(() => {
        if (!items) return;
        const ids = items
            .filter(isLocal)
            .map((model) => localRepoOf(model))
            .filter((id): id is string => id !== null && !asked.current.has(id));
        // Several cards (providers of one model) share one repository: asked once.
        ids.splice(0, ids.length, ...new Set(ids));
        if (ids.length === 0) return;
        for (const id of ids) asked.current.add(id);
        for (let start = 0; start < ids.length; start += FACTS_MAX_IDS) {
            const chunk = ids.slice(start, start + FACTS_MAX_IDS);
            void fetch(`${ENDPOINT}?facts=${encodeURIComponent(chunk.join(","))}`, {
                cache: "no-store"
            })
                .then(async (response) =>
                    response.ok
                        ? ((await response.json()) as {
                              targets: FactsTarget[];
                              models: Record<string, FactsEntry>;
                          })
                        : null
                )
                .catch(() => null)
                .then((data) => {
                    setState((previous) => {
                        const models = { ...previous.models };
                        for (const id of chunk) {
                            const entry = data?.models[id];
                            // A failed ask keeps an answer already held; else it says why.
                            if (entry) models[id] = entry;
                            else if (!models[id])
                                models[id] = { facts: null, refusal: "unavailable", fits: {} };
                        }
                        const next = { targets: data?.targets ?? previous.targets, models };
                        writeCache(next);
                        return next;
                    });
                    if (!data) for (const id of chunk) asked.current.delete(id);
                });
        }
    }, [items, isLocal]);

    const target = useMemo(
        () => (state.targets ? pickFactsTarget(state.targets, kept) : null),
        [state.targets, kept]
    );
    const placeName = useCallback(
        (entry: Pick<FactsTarget, "name">) => entry.name ?? t("download.thisServer"),
        [t]
    );

    const factsFor = useCallback(
        (model: MarketItem): CardFacts | undefined => {
            const repo = localRepoOf(model);
            const entry = repo ? state.models[repo] : undefined;
            // Without an answer yet the card waits; a failed one still says why.
            if (!entry || (state.targets === null && !entry.refusal)) return undefined;
            const key = target ? targetKeyOf(target) : null;
            return {
                facts: entry.facts,
                refusal: entry.refusal,
                fit: key ? (entry.fits[key] ?? null) : null,
                target: target
                    ? {
                          name: placeName(target),
                          measured: target.measured,
                          kind: target.kind,
                          id: target.id,
                          reason: target.reason
                      }
                    : null,
                measured: key ? (entry.measured?.[key] ?? null) : null
            };
        },
        [state, target, placeName]
    );

    return {
        targets: state.targets,
        target,
        targetKey: target ? targetKeyOf(target) : null,
        pickTarget,
        placeName,
        factsFor
    };
}

/** Which place the cards' estimates are for; shown when there is more than one to pick. */
export function FactsTargetPicker({
    targets,
    value,
    onChange,
    placeName
}: {
    targets: readonly FactsTarget[];
    value: string | null;
    onChange: (key: string) => void;
    placeName: (entry: Pick<FactsTarget, "name">) => string;
}) {
    const t = useTranslations("modelMarket");
    if (targets.length < 2) return null;
    return (
        <label className="flex min-w-0 max-w-sm flex-col gap-1">
            <span className={settingType.hint}>{t("card.local.picker")}</span>
            <Select
                aria-label={t("card.local.picker")}
                value={value ?? ""}
                onValueChange={onChange}
                options={targets.map((entry) => ({
                    value: targetKeyOf(entry),
                    label: entry.reason
                        ? `${placeName(entry)} - ${t(`download.reason.${entry.reason}`)}`
                        : `${placeName(entry)} - ${t(`download.kind.${entry.kind}`)}`
                }))}
            />
        </label>
    );
}
