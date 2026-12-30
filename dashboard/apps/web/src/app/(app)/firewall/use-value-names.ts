"use client";

/**
 * How the values a rule stores read to a person: a country by its name, and a saved
 * list by the name somebody gave it. The names are read once per visit and shared by
 * everything on the page that shows a rule.
 */

import { regionName } from "@/components/rules/value-pickers";
import { getWafListNamesAction } from "./lists/actions";
import type { ValueNames } from "./rule-language";
import { useLocale, useTranslations } from "@/components/i18n/i18n-provider";
import { useCallback, useEffect, useSyncExternalStore } from "react";

export interface ListName {
    readonly id: string;
    readonly name: string;
}

let known: readonly ListName[] | null = null;
let reading: Promise<void> | null = null;
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

function read(): Promise<void> {
    reading ??= getWafListNamesAction()
        .then((names) => {
            known = names;
            for (const listener of listeners) listener();
        })
        .catch(() => undefined)
        .finally(() => {
            reading = null;
        });
    return reading;
}

/** The saved lists, or null until they have been read. */
export function useListNames(): readonly ListName[] | null {
    const names = useSyncExternalStore(
        subscribe,
        () => known,
        () => null
    );
    useEffect(() => void read(), []);
    return names;
}

export function useValueNames(): ValueNames {
    const locale = useLocale();
    const t = useTranslations("firewall");
    const names = useListNames();
    return useCallback(
        (field, value) => {
            if (field === "country") return regionName(value, locale);
            if (field !== "ip_list") return value;
            if (!names) return "...";
            return names.find((list) => list.id === value)?.name ?? t("lists.unknown");
        },
        [locale, names, t]
    );
}
