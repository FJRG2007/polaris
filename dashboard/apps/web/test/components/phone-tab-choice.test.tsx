// @vitest-environment jsdom

/**
 * Which apps the phone's tab bar holds (BUG-0210), and the screen that pins them.
 *
 * The bar used to take the app menu's first two, which for an account that had
 * used nothing on the phone yet were the catalog's first two - Apps and Game
 * servers - in the place a messaging app belongs. Pinned here: what somebody
 * pinned leads; then real use on this phone; then favorites; then Chat and
 * Mail; never an app the account cannot reach; and the editor pins, unpins and
 * trades places through the account's store.
 */

import { useState, type ReactNode } from "react";
import { MessagesWrapper } from "../setup/i18n";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }), usePathname: () => "/home" }));
vi.mock("@/components/notifications/notifications-provider", () => ({ useNotificationFeed: () => ({ unread: 0 }) }));
vi.mock("@/components/app-unread", () => ({ useAppUnread: () => ({}) }));

import { PhoneTabsProvider } from "@/components/phone-tabs-owner";
import { FavoriteAppsContext, useFavoriteApps } from "@/components/favorite-apps-context";
import { PHONE_TAB_APPS, PhoneTabBar, phoneTabApps } from "@/components/phone-tabs";
import { setPhoneTabsEditorOpen } from "@/components/account-sheet-state";
import { MAX_PHONE_TABS, launcherPrefsSchema, parseLauncherPrefs, serializeLauncherPrefs } from "@/lib/app-launcher";

const DAY = 24 * 60 * 60 * 1000;
const NOW = 100 * DAY;
const EVERYTHING = ["overview", "account", "drive", "vault", "apps", "home", "games", "chat", "mail", "calendar"];

afterEach(() => {
    cleanup();
    act(() => setPhoneTabsEditorOpen(false));
});

describe("phoneTabApps", () => {
    it("starts a new phone on Chat and Mail, not on the catalog's first apps", () => {
        expect(phoneTabApps({ appIds: EVERYTHING, favorites: [], usage: {}, now: NOW })).toEqual(["chat", "mail"]);
    });

    it("gives somebody who only has Chat their Chat", () => {
        expect(phoneTabApps({ appIds: ["overview", "account", "chat"], favorites: [], usage: {}, now: NOW })).toEqual([
            "chat"
        ]);
    });

    it("follows what is actually opened here, but not one look", () => {
        const habit = { games: { score: 6, at: NOW - DAY } };
        expect(phoneTabApps({ appIds: EVERYTHING, favorites: [], usage: habit, now: NOW })).toEqual(["games", "chat"]);
        const glance = { games: { score: 1, at: NOW } };
        expect(phoneTabApps({ appIds: EVERYTHING, favorites: [], usage: glance, now: NOW })).toEqual(["chat", "mail"]);
        // Use fades: a habit from three months ago is not one now.
        const old = { games: { score: 6, at: NOW - 90 * DAY } };
        expect(phoneTabApps({ appIds: EVERYTHING, favorites: [], usage: old, now: NOW })).toEqual(["chat", "mail"]);
    });

    it("puts what was pinned first, in its order, and drops a pin the account cannot reach", () => {
        const habit = { mail: { score: 9, at: NOW } };
        expect(
            phoneTabApps({ appIds: EVERYTHING, pinned: ["calendar"], favorites: [], usage: habit, now: NOW })
        ).toEqual(["calendar", "mail"]);
        expect(
            phoneTabApps({ appIds: EVERYTHING, pinned: ["crm", "drive"], favorites: [], usage: {}, now: NOW })
        ).toEqual(["drive", "chat"]);
    });

    it("never holds more than the bar has room for", () => {
        expect(PHONE_TAB_APPS).toBe(MAX_PHONE_TABS);
        const ids = phoneTabApps({ appIds: EVERYTHING, pinned: ["mail", "chat", "drive"], favorites: [], usage: {}, now: NOW });
        expect(ids).toHaveLength(PHONE_TAB_APPS);
    });
});

describe("pins are kept on the account", () => {
    it("round-trips, and an older save that does not name them keeps them", () => {
        const stored = serializeLauncherPrefs({ favorites: [], order: [], home: null, phoneTabs: ["mail", "chat"] });
        expect(parseLauncherPrefs(stored).phoneTabs).toEqual(["mail", "chat"]);
        // An account that never pinned stores exactly what it always did.
        expect(serializeLauncherPrefs({ favorites: ["chat"], order: [], home: null, phoneTabs: [] })).toBe('["chat"]');
        expect(parseLauncherPrefs('["chat"]').phoneTabs).toBeUndefined();
        expect(launcherPrefsSchema.safeParse({ favorites: [], order: [], phoneTabs: ["mail", "chat", "drive"] }).success).toBe(false);
        expect(launcherPrefsSchema.safeParse({ favorites: [], order: [], phoneTabs: ["nope"] }).success).toBe(false);
    });
});

describe("the tab bar editor", () => {
    function Store({ children, initial = [] as string[] }: { children: ReactNode; initial?: string[] }) {
        const base = useFavoriteApps();
        const [phoneTabs, setPhoneTabs] = useState<string[]>(initial);
        return (
            <FavoriteAppsContext.Provider value={{ ...base, phoneTabs, setPhoneTabs: (ids: readonly string[]) => setPhoneTabs([...ids]) }}>
                {children}
            </FavoriteAppsContext.Provider>
        );
    }

    it("pins, trades places and hands the choice back, and the bar follows", () => {
        render(
            <Store>
                <PhoneTabsProvider>
                    <PhoneTabBar person={{ id: "u1", name: "Ada" }} appIds={EVERYTHING} />
                </PhoneTabsProvider>
            </Store>,
            { wrapper: MessagesWrapper }
        );
        const bar = () => screen.getAllByRole("button").map((tab) => tab.textContent);
        expect(bar()[1]).toContain("Chat");
        act(() => setPhoneTabsEditorOpen(true));
        const dialog = screen.getByRole("dialog");
        fireEvent.click(screen.getByRole("button", { name: /Calendar/ }));
        fireEvent.click(screen.getByRole("button", { name: /Drive/ }));
        // Full: a third is refused with the reason, not silently.
        const games = screen.getByRole("button", { name: /Game servers/ });
        expect(games.getAttribute("aria-disabled")).toBe("true");
        expect(dialog.textContent).toContain("Unpin one first");
        fireEvent.click(games);
        fireEvent.click(screen.getByRole("button", { name: "Move Drive left" }));
        act(() => setPhoneTabsEditorOpen(false));
        expect(bar().slice(1, 3)).toEqual([expect.stringContaining("Drive"), expect.stringContaining("Calendar")]);
        act(() => setPhoneTabsEditorOpen(true));
        fireEvent.click(screen.getByRole("button", { name: "Choose for me" }));
        act(() => setPhoneTabsEditorOpen(false));
        expect(bar()[1]).toContain("Chat");
    });
});
