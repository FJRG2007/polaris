"use client";

/**
 * Asks before a page with unsaved work is left, whichever way it is left: the
 * page's own back and Cancel (`ask`), a plain press on a link to somewhere else
 * in Polaris, the browser's Back button, or the tab being closed or reloaded
 * (the browser's own prompt, and the tab holds off taking an update by itself
 * meanwhile).
 *
 * Back cannot be refused once pressed, so while there is unsaved work a second
 * history entry for the same address sits on top: the press only leaves that
 * one, the page stays where it is, and the question is asked from there. Saving
 * or undoing the work takes the extra entry out again.
 */

import { holdReload } from "@/lib/reload-safety";
import { useConfirm } from "@/components/confirm-dialog";
import { useCallback, useEffect, useRef, type ReactNode } from "react";

/** Marks the extra history entry. Next keeps its own keys beside it. */
const GUARD = "polarisLeaveGuard";

export interface LeaveWords {
    readonly title: string;
    readonly body: string;
    readonly confirm: string;
}

export function useLeaveWarning(
    dirty: boolean,
    /** `replace` is set when the extra entry is on top, for the destination to take its place. */
    navigate: (href: string, replace: boolean) => void,
    words: LeaveWords
): [(href: string) => void, ReactNode] {
    const [confirm, element] = useConfirm();
    const dirtyRef = useRef(dirty);
    dirtyRef.current = dirty;
    const wordsRef = useRef(words);
    wordsRef.current = words;
    /** Whether the extra entry is in the history and still to be dealt with. */
    const guarded = useRef(false);

    const question = useCallback(
        () =>
            confirm({
                title: wordsRef.current.title,
                description: wordsRef.current.body,
                confirmLabel: wordsRef.current.confirm,
                danger: true
            }),
        [confirm]
    );

    const leave = useCallback(
        (href: string) => {
            const replace = guarded.current;
            guarded.current = false;
            navigate(href, replace);
        },
        [navigate]
    );

    const ask = useCallback(
        (href: string) => {
            if (!dirtyRef.current) return leave(href);
            void question().then((yes) => {
                if (yes) leave(href);
            });
        },
        [leave, question]
    );

    const guard = useCallback(() => {
        // Next copies its router state onto an entry pushed without it.
        if (!window.history.state?.[GUARD])
            window.history.pushState({ [GUARD]: true }, "", window.location.href);
        guarded.current = true;
    }, []);

    useEffect(() => {
        if (dirty) return guard();
        if (!guarded.current) return;
        // Saved or undone: a press of Back means the page before this one again.
        guarded.current = false;
        window.history.back();
    }, [dirty, guard]);

    useEffect(() => {
        const onPop = (event: PopStateEvent) => {
            if (!guarded.current || event.state?.[GUARD]) return;
            guard();
            void question().then((yes) => {
                if (!yes) return;
                guarded.current = false;
                dirtyRef.current = false;
                window.history.go(-2);
            });
        };
        window.addEventListener("popstate", onPop);
        return () => window.removeEventListener("popstate", onPop);
    }, [guard, question]);

    useEffect(() => {
        const onClick = (event: MouseEvent) => {
            if (!dirtyRef.current || event.defaultPrevented || event.button !== 0) return;
            if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
            const anchor = (event.target as Element | null)?.closest?.("a[href]");
            if (!(anchor instanceof HTMLAnchorElement)) return;
            if ((anchor.target && anchor.target !== "_self") || anchor.hasAttribute("download"))
                return;
            const url = new URL(anchor.href, window.location.href);
            if (url.origin !== window.location.origin) return;
            if (url.pathname === window.location.pathname && url.search === window.location.search)
                return;
            event.preventDefault();
            event.stopPropagation();
            ask(`${url.pathname}${url.search}${url.hash}`);
        };
        document.addEventListener("click", onClick, true);
        return () => document.removeEventListener("click", onClick, true);
    }, [ask]);

    useEffect(() => {
        if (!dirty) return;
        const warn = (event: BeforeUnloadEvent) => {
            if (dirtyRef.current) event.preventDefault();
        };
        window.addEventListener("beforeunload", warn);
        const release = holdReload();
        return () => {
            window.removeEventListener("beforeunload", warn);
            release();
        };
    }, [dirty]);

    return [ask, element];
}
