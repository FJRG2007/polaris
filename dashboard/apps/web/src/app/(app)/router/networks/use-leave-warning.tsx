"use client";

/**
 * Asks before a page with unsaved fields is left, whichever way it is left: the
 * page's own back and Cancel (`ask`), a plain press on a link to somewhere else in
 * Polaris, or the tab being closed or reloaded (the browser's own prompt, and the
 * tab holds off taking an update by itself meanwhile).
 */

import { holdReload } from "@/lib/reload-safety";
import { useConfirm } from "@/components/confirm-dialog";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { useCallback, useEffect, useRef, type ReactNode } from "react";

export function useLeaveWarning(
    dirty: boolean,
    navigate: (href: string) => void
): [(href: string) => void, ReactNode] {
    const t = useTranslations("router");
    const [confirm, element] = useConfirm();
    const dirtyRef = useRef(dirty);
    dirtyRef.current = dirty;

    const ask = useCallback(
        (href: string) => {
            if (!dirtyRef.current) return navigate(href);
            void confirm({
                title: t("equipment.networkPage.leaveTitle"),
                description: t("equipment.networkPage.leaveBody"),
                confirmLabel: t("equipment.networkPage.leaveConfirm"),
                danger: true
            }).then((yes) => {
                if (yes) navigate(href);
            });
        },
        [confirm, navigate, t]
    );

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
        const warn = (event: BeforeUnloadEvent) => event.preventDefault();
        window.addEventListener("beforeunload", warn);
        const release = holdReload();
        return () => {
            window.removeEventListener("beforeunload", warn);
            release();
        };
    }, [dirty]);

    return [ask, element];
}
