"use client";

/**
 * The sites and the one chosen, shared by every Router screen. The choice is
 * the browser's (localStorage), so each screen opens on the site last looked
 * at; "all" shows every router. A chosen site that has since gone reads as all.
 */

import * as actions from "./actions";
import { useCallback, useEffect, useState } from "react";
import { useVpnRead } from "@/app/(app)/vpn/use-vpn-read";
import type { SitesView } from "@/lib/router/sites-service";
import { useTranslations } from "@/components/i18n/i18n-provider";

export const ALL_SITES = "all";
const STORAGE_KEY = "polaris:router:site";
const CHANGED = "polaris:router:site-changed";

function stored(): string {
    try {
        return window.localStorage.getItem(STORAGE_KEY) ?? ALL_SITES;
    } catch {
        return ALL_SITES;
    }
}

export interface RouterSites {
    readonly view: SitesView | null;
    readonly error: string | null;
    readonly reload: () => void;
    readonly set: (view: SitesView | ((current: SitesView | null) => SitesView)) => void;
    /** A site's id, or `ALL_SITES`. */
    readonly selected: string;
    readonly choose: (siteId: string) => void;
    /** The chosen site, or null for all. */
    readonly siteId: string | null;
}

export function useRouterSites(): RouterSites {
    const t = useTranslations("router");
    const read = useVpnRead("router:sites", actions.readSitesAction, t("errors.generic"));
    const [chosen, setChosen] = useState(ALL_SITES);

    useEffect(() => {
        setChosen(stored());
        const follow = () => setChosen(stored());
        window.addEventListener(CHANGED, follow);
        window.addEventListener("storage", follow);
        return () => {
            window.removeEventListener(CHANGED, follow);
            window.removeEventListener("storage", follow);
        };
    }, []);

    const choose = useCallback((siteId: string) => {
        try {
            window.localStorage.setItem(STORAGE_KEY, siteId);
        } catch {
            // Private mode: the choice lasts for this page only.
        }
        setChosen(siteId);
        window.dispatchEvent(new Event(CHANGED));
    }, []);

    const sites = read.data?.sites ?? null;
    const selected =
        chosen !== ALL_SITES && sites !== null && !sites.some(({ id }) => id === chosen)
            ? ALL_SITES
            : chosen;
    return {
        view: read.data,
        error: read.error,
        reload: read.reload,
        set: read.set,
        selected,
        choose,
        siteId: selected === ALL_SITES ? null : selected
    };
}

/** Whether a router is shown with this choice. Before the sites arrive, every one is. */
export function onSite(view: SitesView | null, siteId: string | null, ref: string): boolean {
    if (siteId === null || view === null) return true;
    const router = view.routers.find((one) => one.ref === ref);
    // A router the sites do not know yet (added a moment ago) is on the first site.
    return (router?.siteId ?? view.sites[0]?.id) === siteId;
}
