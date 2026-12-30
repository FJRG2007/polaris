// @vitest-environment jsdom
/**
 * A page's sections live in the sidebar, not in a row of tabs: every page of one
 * router and of Code review has a link there, and a tab listed by a page switches
 * it in place.
 */

import { File } from "lucide-react";
import { act, useState } from "react";
import type { ReactNode } from "react";
import { AppSidebar } from "@/components/app-sidebar";
import { createRoot, type Root } from "react-dom/client";
import { RouterRail } from "@/app/(app)/router/router-rail";
import { usePageSections } from "@/components/page-sections";
import { CodeReviewNav } from "@/components/polar/code-review-nav";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ROUTER_SECTIONS, routerPath } from "@/app/(app)/router/equipment/sections";
import { CODE_REVIEW_PAGES, codeReviewPagePath } from "@/app/(app)/polar/code-review/pages";
import { REPO_SECTIONS, repoPath } from "@/app/(app)/polar/code-review/repositories/[repoId]/sections";

const place = vi.hoisted(() => ({ path: "/router", routers: [] as object[] }));

vi.mock("next/navigation", () => ({ usePathname: () => place.path }));
vi.mock("next/link", () => ({
    default: ({ prefetch: _prefetch, ...props }: Record<string, unknown>) => <a {...props} />
}));
vi.mock("@/components/intent-link", () => ({
    IntentLink: (props: Record<string, unknown>) => <a {...props} />
}));
vi.mock("@/components/i18n/i18n-provider", () => {
    const t = Object.assign((key: string) => key, { has: () => false, locale: "en-US" });
    return { useTranslations: () => t };
});
vi.mock("@/components/i18n/use-nav-label", () => ({ useNavLabel: () => (label: string) => label }));
vi.mock("@/components/favorite-apps-context", () => ({
    useFavoriteApps: () => ({ favorites: [], order: [], openLauncher: () => undefined })
}));
vi.mock("@/components/rail-nav-seed", () => ({
    useOrgNav: () => null,
    useInstalledNav: () => null,
    usePluginNav: () => null
}));
vi.mock("@/components/use-app-favorites", () => ({ useAppFavorites: () => [] }));
vi.mock("@/components/app-unread", () => ({ useAppUnread: () => ({}) }));
vi.mock("@/components/admin-waiting", () => ({ useAdminWaiting: () => ({}) }));
vi.mock("@/components/launcher-waiting", () => ({ useLauncherMarks: () => ({ markAction: () => null }) }));
vi.mock("@/components/app-actions-menu", () => ({
    AppActionsMenu: ({ children }: { children: ReactNode }) => <>{children}</>
}));
vi.mock("@/components/desktop-app", () => ({
    useDesktopAppSettings: () => false,
    usePhoneAppSettings: () => false
}));
vi.mock("@/lib/last-place", () => ({ useLastPlaces: () => ({}) }));
vi.mock("@/app/(app)/router/reads", () => ({ listEquipmentAction: async () => ({}) }));
vi.mock("@/app/(app)/vpn/use-vpn-read", () => ({
    useVpnRead: () => ({ data: { items: place.routers } })
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
});

afterEach(() => {
    act(() => root.unmount());
    host.remove();
});

const draw = (node: ReactNode) => act(() => root.render(node));
const links = () => [...host.querySelectorAll("a")].map((a) => a.getAttribute("href"));

describe("router equipment", () => {
    const router = { id: "r1", kind: "routeros", name: "Home router" };

    it.each(["/router", "/router/equipment/r1/dns"])("lists every page of the router on %s", (path) => {
        place.path = path;
        place.routers = [router];
        draw(
            <>
                <RouterRail />
                <AppSidebar isAdmin />
            </>
        );
        for (const section of ROUTER_SECTIONS) expect(links()).toContain(routerPath("r1", section.id));
    });

    it("lists none while there are several routers and none is open", () => {
        place.path = "/router";
        place.routers = [router, { ...router, id: "r2" }];
        draw(
            <>
                <RouterRail />
                <AppSidebar isAdmin />
            </>
        );
        expect(links()).not.toContain(routerPath("r1", "dns"));
    });
});

describe("code review", () => {
    it("lists every page under its row", () => {
        place.path = "/polar/code-review";
        draw(<CodeReviewNav />);
        for (const page of CODE_REVIEW_PAGES) expect(links()).toContain(codeReviewPagePath(page));
    });

    it("lists every page of the repository on screen", () => {
        place.path = "/polar/code-review/repositories/abc/model";
        draw(<CodeReviewNav />);
        for (const section of REPO_SECTIONS) expect(links()).toContain(repoPath("abc", section));
    });
});

describe("tabs of a page", () => {
    function Page() {
        const [tab, setTab] = useState("one");
        usePageSections("test", {
            heading: "Record",
            sections: ["one", "two"].map((id) => ({ id, label: id, icon: File })),
            current: tab,
            onSelect: setTab
        });
        return <output>{tab}</output>;
    }

    it("switches in place from the sidebar", () => {
        place.path = "/apps/backups";
        draw(
            <>
                <Page />
                <AppSidebar isAdmin />
            </>
        );
        const second = host.querySelector<HTMLAnchorElement>('a[href="/apps/backups?tab=two"]')!;
        act(() => second.click());
        expect(host.querySelector("output")!.textContent).toBe("two");
        expect(
            host.querySelector('a[href="/apps/backups?tab=two"]')!.getAttribute("aria-current")
        ).toBe("page");
    });
});
