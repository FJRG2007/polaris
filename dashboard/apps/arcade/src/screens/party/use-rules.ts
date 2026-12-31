"use client";

/**
 * The house rules of the next match of a game: the reader's saved ones, shown at
 * once from the browser and then from their account. A save shows at once and
 * goes back if the server refuses it.
 */

import type { PartyKind } from "../../lib/party/schema";
import { useCallback, useEffect, useRef, useState } from "react";
import { defaultRules, sanitizeRules } from "../../lib/party/house-rules";
import type { HouseRules, RuleValue } from "../../lib/party/rules/options";

const URL_PATH = "/api/arcade/rules";
const cacheKey = (kind: PartyKind) => `polaris.arcade.rules.${kind}`;

export function cachedRules(kind: PartyKind): HouseRules {
    try {
        return sanitizeRules(kind, JSON.parse(window.localStorage.getItem(cacheKey(kind)) ?? "null"));
    } catch {
        return defaultRules(kind);
    }
}

function writeCache(kind: PartyKind, rules: HouseRules): void {
    try {
        window.localStorage.setItem(cacheKey(kind), JSON.stringify(rules));
    } catch {
        // No storage (private mode): the account's copy still applies
    }
}

const same = (a: HouseRules, b: HouseRules) => Object.keys(a).every((key) => a[key] === b[key]);

export interface RulesState {
    /** What the next match is opened with. */
    readonly rules: HouseRules;
    /** Whether that is what is saved as the reader's own. */
    readonly isSaved: boolean;
    /** The last save was refused. */
    readonly failed: boolean;
    readonly set: (key: string, value: RuleValue) => void;
    readonly reset: () => void;
    readonly save: () => void;
}

export function useHouseRules(kind: PartyKind): RulesState {
    const [rules, setRules] = useState(() => defaultRules(kind));
    const [saved, setSaved] = useState(rules);
    const [failed, setFailed] = useState(false);
    // A choice made before the account answers is never overwritten by it
    const edited = useRef(false);

    useEffect(() => {
        let live = true;
        edited.current = false;
        const show = (next: HouseRules) => {
            setSaved(next);
            if (!edited.current) setRules(next);
        };
        show(cachedRules(kind));
        const load = async () => {
            const response = await fetch(`${URL_PATH}?kind=${kind}`, { cache: "no-store" });
            if (!response.ok) return;
            const body = (await response.json()) as { rules?: unknown };
            if (!live) return;
            const next = sanitizeRules(kind, body.rules);
            writeCache(kind, next);
            show(next);
        };
        // Offline: the browser's copy stays
        void load().catch(() => undefined);
        return () => {
            live = false;
        };
    }, [kind]);

    const set = useCallback((key: string, value: RuleValue) => {
        edited.current = true;
        setRules((current) => ({ ...current, [key]: value }));
    }, []);
    const reset = useCallback(() => {
        edited.current = true;
        setRules(defaultRules(kind));
    }, [kind]);

    const save = () => {
        const before = saved;
        const next = rules;
        setSaved(next);
        setFailed(false);
        writeCache(kind, next);
        void fetch(URL_PATH, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ kind, rules: next })
        })
            .then((response) => response.ok)
            .catch(() => false)
            .then((ok) => {
                if (ok) return;
                setSaved(before);
                writeCache(kind, before);
                setFailed(true);
            });
    };

    return { rules, isSaved: same(rules, saved), failed, set, reset, save };
}
