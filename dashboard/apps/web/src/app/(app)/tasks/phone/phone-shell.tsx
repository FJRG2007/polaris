"use client";

/**
 * The Tasks app on a phone: its own tab bar (My tasks, Inbox, Search, Spaces),
 * the way ClickUp, Todoist and Linear move around theirs. Spaces opens the
 * space tree as a screen of its own instead of stacking it above every list.
 * From `sm` up none of this is drawn.
 */

import { BottomTabs } from "@polaris/ui";
import { usePhone } from "@/components/use-phone";
import { usePathname, useRouter } from "next/navigation";
import { useOwnBottomTabs } from "@/components/phone-tabs-owner";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { Bell, CircleCheck, FolderTree, Search } from "lucide-react";
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";

interface SpacesScreen {
    readonly open: boolean;
    readonly setOpen: (open: boolean) => void;
    /** A mounted space tree says so, so the tab knows one is there to open. */
    readonly register: () => () => void;
}

const SpacesContext = createContext<SpacesScreen>({
    open: false,
    setOpen: () => undefined,
    register: () => () => undefined
});

/** The Spaces screen's state, for the space tree that draws it. */
export function useSpacesScreen(): SpacesScreen {
    return useContext(SpacesContext);
}

export const SEARCH_HREF = "/tasks/everything?find=1";

export function TasksPhoneShell({ children }: { children: ReactNode }) {
    const phone = usePhone();
    const pathname = usePathname();
    const [open, setOpen] = useState(false);
    const [trees, setTrees] = useState(0);
    const register = useCallback(() => {
        setTrees((count) => count + 1);
        return () => setTrees((count) => count - 1);
    }, []);
    const value = useMemo(() => ({ open, setOpen, register }), [open, register]);
    // Picking a list is what the screen was opened for.
    useEffect(() => setOpen(false), [pathname]);

    return (
        <SpacesContext.Provider value={value}>
            {children}
            {phone && <TasksPhoneTabs hasTree={trees > 0} />}
        </SpacesContext.Provider>
    );
}

function TasksPhoneTabs({ hasTree }: { hasTree: boolean }) {
    useOwnBottomTabs();
    const t = useTranslations("tasks");
    const router = useRouter();
    const pathname = usePathname();
    const { open, setOpen } = useSpacesScreen();
    const go = (href: string) => () => {
        setOpen(false);
        router.push(href);
    };

    return (
        <>
            {/* Keeps the last row clear of the bar, which is fixed. */}
            <div aria-hidden="true" className="h-[calc(4.5rem+var(--safe-bottom))] shrink-0 sm:hidden" />
            <div className="fixed inset-x-0 bottom-0 z-30 sm:hidden">
                <BottomTabs
                    label={t("phone.sections")}
                    tabs={[
                        {
                            id: "mine",
                            label: t("phone.mine"),
                            icon: <CircleCheck />,
                            active: !open && pathname === "/tasks",
                            onSelect: go("/tasks")
                        },
                        {
                            id: "inbox",
                            label: t("phone.inbox"),
                            icon: <Bell />,
                            active: false,
                            onSelect: go("/account/notifications")
                        },
                        {
                            id: "search",
                            label: t("phone.search"),
                            icon: <Search />,
                            active: !open && pathname === "/tasks/everything",
                            onSelect: go(SEARCH_HREF)
                        },
                        {
                            id: "spaces",
                            label: t("phone.spaces"),
                            icon: <FolderTree />,
                            active: open,
                            onSelect: () => {
                                setOpen(true);
                                // A screen with no tree of its own goes home for one.
                                if (!hasTree) router.push("/tasks");
                            }
                        }
                    ]}
                />
            </div>
        </>
    );
}
