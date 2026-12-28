"use client";

/**
 * The devices screen's pages: the first of what is being asked for, the next as
 * the end comes into sight, and what is on screen read again after a change.
 * The devices themselves stay with the screen, which is told what each read
 * brought through `onRead`.
 */

import * as actions from "../actions";
import type { DeviceView } from "../../lib/device-kinds";
import type { DeviceSummary } from "../../lib/device-page";
import { useCallback, useEffect, useRef, useState } from "react";
import type { DeviceAccountView } from "../../lib/device-accounts";
import {
    DEVICE_SCREEN_PAGE,
    DEVICE_SCREEN_REFRESH_MAX,
    type DevicePageAsk
} from "../../lib/device-page-query";

/** Typing settles for this long before the server is asked. */
const SEARCH_DELAY_MS = 250;
/** Changes nobody here holds are caught up on at most this often. */
const REFRESH_EVERY_MS = 30_000;

export interface PageRead {
    readonly items: DeviceView[];
    /** The list is this page; it is added after; or it replaces the start. */
    readonly mode: "replace" | "append" | "start";
    readonly startedAt: number;
    readonly summary?: DeviceSummary;
    readonly accounts?: DeviceAccountView[];
}

type Ask = Omit<DevicePageAsk, "cursor" | "limit">;

/** What makes one list different from another. */
function listOf(ask: Ask): string {
    const { occupied: _occupied, ...list } = ask;
    return JSON.stringify(list);
}

export function useDevicePages({
    ask,
    cacheKey,
    ready
}: {
    ask: Ask;
    cacheKey: string;
    ready: boolean;
}) {
    const onRead = useRef<(read: PageRead) => void>(() => undefined);
    const onError = useRef<(message: string) => void>(() => undefined);
    const [next, setNext] = useState<string | null>(null);
    const [loading, setLoading] = useState(true);
    const [tab, setTab] = useState<string | null>(null);
    const [answeredFor, setAnsweredFor] = useState<string | null>(null);
    const latest = useRef(ask);
    latest.current = ask;
    /** Raised by every new list, so an answer to an older one is dropped. */
    const round = useRef(0);
    const count = useRef(0);
    const cursor = useRef<string | null>(null);
    const fetching = useRef(false);
    /** The list last read, so the tab the server opened is not asked again. */
    const read = useRef("");

    const request = useCallback(async (more: { cursor: string | null; limit?: number }) => {
        try {
            return await actions.devicePageAction({ ...latest.current, ...more });
        } catch {
            return null;
        }
    }, []);

    const load = useCallback(
        async (mode: "replace" | "start") => {
            const mine = mode === "replace" ? ++round.current : round.current;
            const limit =
                mode === "start"
                    ? Math.min(
                          Math.max(count.current, DEVICE_SCREEN_PAGE),
                          DEVICE_SCREEN_REFRESH_MAX
                      )
                    : undefined;
            const startedAt = Date.now();
            const result = await request({ cursor: null, limit });
            if (mine !== round.current) return;
            setLoading(false);
            if (!result) return;
            if (result.error) onError.current(result.error);
            const page = result.page;
            if (!page) return;
            const further = mode === "start" && count.current > page.items.length;
            // Past what one refresh reads, the rest and its cursor stay.
            if (!further) {
                count.current = page.items.length;
                cursor.current = page.next;
                setNext(page.next);
            }
            read.current = listOf({
                ...latest.current,
                tab: latest.current.tab ?? (isSearch(latest.current) ? null : page.tab)
            });
            setTab(page.tab);
            setAnsweredFor(cacheKey);
            onRead.current({
                items: page.items,
                mode: further ? "start" : "replace",
                startedAt,
                summary: result.summary,
                accounts: result.accounts
            });
        },
        [request, cacheKey]
    );

    const key = `${cacheKey}|${listOf(ask)}`;
    const shown = useRef("");
    useEffect(() => {
        if (!ready) return;
        if (shown.current.startsWith(`${cacheKey}|`) && read.current === listOf(latest.current))
            return;
        const typing = shown.current !== "" && latest.current.query !== "";
        shown.current = key;
        read.current = "";
        setLoading(true);
        setNext(null);
        cursor.current = null;
        count.current = 0;
        const wait = setTimeout(() => void load("replace"), typing ? SEARCH_DELAY_MS : 0);
        return () => clearTimeout(wait);
    }, [key, ready, cacheKey, load]);

    const loadMore = useCallback(() => {
        const from = cursor.current;
        if (!from || fetching.current) return;
        fetching.current = true;
        const mine = round.current;
        const startedAt = Date.now();
        void request({ cursor: from }).then((result) => {
            fetching.current = false;
            if (mine !== round.current || !result) return;
            if (result.error) onError.current(result.error);
            const page = result.page;
            if (!page) return;
            count.current += page.items.length;
            cursor.current = page.next;
            setNext(page.next);
            onRead.current({ items: page.items, mode: "append", startedAt });
        });
    }, [request]);

    const refresh = useCallback(async () => {
        if (read.current) await load("start");
    }, [load]);

    const last = useRef(0);
    const waiting = useRef<ReturnType<typeof setTimeout> | null>(null);
    const refreshSoon = useCallback(() => {
        if (waiting.current) return;
        const wait = Math.max(1000, last.current + REFRESH_EVERY_MS - Date.now());
        waiting.current = setTimeout(() => {
            waiting.current = null;
            last.current = Date.now();
            void refresh();
        }, wait);
    }, [refresh]);
    useEffect(
        () => () => {
            if (waiting.current) clearTimeout(waiting.current);
        },
        []
    );

    return {
        more: next !== null,
        loading,
        tab,
        answeredFor,
        loadMore,
        refresh,
        refreshSoon,
        onRead,
        onError
    };
}

function isSearch(ask: Ask): boolean {
    return ask.query !== "" || ask.typed || ask.accountId !== null;
}
