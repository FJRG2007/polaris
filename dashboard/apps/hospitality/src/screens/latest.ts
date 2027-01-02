/**
 * Latest read wins. A screen reads again on every change, so an older answer
 * can arrive after a newer one (two tills at once, a slow network): applied, it
 * would put a bumped ticket or a paid check back on screen. The older one is
 * dropped: its promise never settles.
 */

import { useCallback, useRef } from "react";

export function useLatest(): <T>(read: Promise<T>) => Promise<T> {
    const asked = useRef(0);
    return useCallback(<T>(read: Promise<T>) => {
        const mine = ++asked.current;
        return new Promise<T>((resolve, reject) => {
            read.then(
                (value) => mine === asked.current && resolve(value),
                (caught: unknown) => mine === asked.current && reject(caught)
            );
        });
    }, []);
}
