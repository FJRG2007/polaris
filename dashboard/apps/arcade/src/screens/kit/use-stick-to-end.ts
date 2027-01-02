"use client";

/** A list that stays on its newest line while it is being followed. */

import { useEffect, useRef } from "react";

export function useStickToEnd<T extends HTMLElement>(following: boolean, count: number) {
    const list = useRef<T>(null);
    useEffect(() => {
        const box = list.current;
        if (box && following) box.scrollTop = box.scrollHeight;
    }, [following, count]);
    return list;
}
