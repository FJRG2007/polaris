import { useRef } from "react";

interface Held<T> {
    key: string;
    stale: unknown;
    settled: boolean;
    fetched: boolean;
    value: T;
}

/**
 * `value` as it was when the folder at `key` was first listed, held until the
 * next folder is opened. The listing still on screen when `key` changes is the
 * last folder's, so the value follows along until a listing of this one has
 * arrived; after that, a refresh or an upload landing in the folder does not
 * change it under the reader.
 */
export function useSettledPerFolder<T>(
    key: string,
    entries: unknown,
    loading: boolean,
    value: T
): T {
    const held = useRef<Held<T> | null>(null);
    if (!held.current || held.current.key !== key) {
        held.current = { key, stale: entries, settled: false, fetched: loading, value };
    } else if (!held.current.settled) {
        held.current.value = value;
        if (loading) held.current.fetched = true;
        else if (held.current.fetched || entries !== held.current.stale) {
            held.current.settled = true;
        }
    }
    return held.current.value;
}
