"use client";

/**
 * The reader's order for this place's devices: drawn from what this browser last
 * saw, read again behind it, moved at once and put back if the save is refused.
 */

import * as actions from "../actions";
import * as order from "../../lib/device-order";
import { hostUi } from "@polaris/app-host/client";
import { useCallback, useEffect, useRef, useState } from "react";

const { runAction } = hostUi.runAction;
const { readSnapshot, writeSnapshot } = hostUi.snapshotCache;

const CACHE_PREFIX = "places.deviceOrder.";
const KEEP_MS = 30 * 24 * 60 * 60 * 1000;

export function useDeviceOrder(placeId: string, setError: (message: string) => void) {
    /** Null until there is something to draw from. */
    const [keys, setKeys] = useState<readonly string[] | null>(null);
    const held = useRef<readonly string[]>([]);
    const touched = useRef(false);
    const cacheKey = `${CACHE_PREFIX}${placeId}`;
    const show = useCallback(
        (next: readonly string[]) => {
            held.current = next;
            setKeys(next);
            writeSnapshot(cacheKey, next);
        },
        [cacheKey]
    );

    useEffect(() => {
        let current = true;
        touched.current = false;
        const cached = readSnapshot<string[]>(cacheKey, KEEP_MS)?.value ?? null;
        held.current = cached ?? [];
        setKeys(cached);
        void (async () => {
            let read: string[] | undefined;
            try {
                read = (await actions.listDeviceOrderAction()).keys;
            } catch {
                read = undefined;
            }
            // A move made while this was out is newer than what it brought.
            if (!current || touched.current) return;
            // A read that failed keeps what this browser last saw.
            if (read) show(read);
            else setKeys(held.current);
        })();
        return () => {
            current = false;
        };
    }, [cacheKey, show]);

    /** `visible` is one room or tab in its new order. */
    const arrange = useCallback(
        async (visible: readonly string[]) => {
            const before = held.current;
            touched.current = true;
            const next = order.mergeOrder(before, visible);
            show(next);
            let failure = "";
            const result = await runAction(
                () => actions.saveDeviceOrderAction({ keys: visible }),
                (message) => {
                    failure = message;
                }
            );
            if (result && !result.error) return;
            if (held.current === next) show(before);
            setError(result?.error ?? failure);
        },
        [setError, show]
    );

    return { keys, arrange };
}
