"use client";

/**
 * Polar's own sidebar beside a Polar page that is not the chat: the same list
 * the chat draws (new task, chats, projects, Code sessions), where a press goes
 * to the chat page. Putting it away is the choice the chat page remembers; on a
 * narrow screen it opens from the top bar's menu button, as on /polar.
 */

import { usePathname, useRouter } from "next/navigation";
import { useWide } from "@/components/polar/use-wide";
import { listsCodeSessions } from "@/lib/polar/code-history";
import { usePolarCode } from "@/components/polar/polar-code";
import { PanelLeftClose, PanelLeftOpen, X } from "lucide-react";
import { PolarThreads } from "@/components/polar/polar-threads";
import { usePageNavDrawer } from "@/components/page-nav-drawer";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { usePolarSidebar } from "@/components/polar/use-polar-sidebar";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Button, Dialog, DialogContent, DialogTitle } from "@polaris/ui";
import { SIDEBAR_KEY, readStored, writeStored } from "@/lib/polar/stored";

export function PolarSideFrame({ children }: { children: ReactNode }) {
    const t = useTranslations("polar");
    const router = useRouter();
    const wide = useWide();
    const [hidden, setHidden] = useState(false);
    const [drawer, setDrawer] = useState(false);
    const pathname = usePathname();
    useEffect(() => setDrawer(false), [pathname]);
    useEffect(() => setHidden(readStored(SIDEBAR_KEY) === "hidden"), []);
    const sidebar = usePolarSidebar({
        enabled: wide ? !hidden : drawer,
        onRemoved: () => undefined
    });
    const code = usePolarCode();
    const openDrawer = useCallback(() => setDrawer(true), []);
    usePageNavDrawer(wide ? null : openDrawer);

    const hide = (next: boolean) => {
        setHidden(next);
        writeStored(SIDEBAR_KEY, next ? "hidden" : "shown");
    };
    const go = (href: string) => {
        setDrawer(false);
        router.push(href);
    };
    const list = (close: Parameters<typeof PolarThreads>[0]["hide"]) => (
        <PolarThreads
            sidebar={sidebar}
            activeId=""
            onOpen={(id) => go(`/polar?thread=${encodeURIComponent(id)}`)}
            onNew={(projectId) =>
                go(
                    projectId === null && code.mode === "code"
                        ? "/polar?session=new"
                        : `/polar?new=${encodeURIComponent(projectId ?? "1")}`
                )
            }
            hide={close}
            newLabel={code.mode === "code" ? t("code.newTask") : undefined}
            codeReview={code.access !== null && code.access !== "none"}
            code={
                listsCodeSessions(code.mode, code.access)
                    ? {
                          history: code.history,
                          activeId: null,
                          canRename: code.access === "manage",
                          onOpen: (id) => go(`/polar?session=${encodeURIComponent(id)}`)
                      }
                    : null
            }
        />
    );

    return (
        <>
            {wide && !hidden ? (
                <aside className="hidden w-56 shrink-0 flex-col border-e border-border bg-surface md:flex">
                    {list({
                        label: t("history.hide"),
                        icon: PanelLeftClose,
                        onClick: () => hide(true)
                    })}
                </aside>
            ) : null}
            {!wide ? (
                <Dialog open={drawer} onOpenChange={setDrawer}>
                    <DialogContent
                        showClose={false}
                        aria-describedby={undefined}
                        className="left-0 top-0 flex h-full max-h-none w-72 max-w-[85vw] translate-x-0 translate-y-0 flex-col overflow-hidden rounded-none rounded-r-xl border-y-0 border-l-0 bg-card p-0 data-[state=open]:zoom-in-100 data-[state=open]:slide-in-from-left-4"
                    >
                        <DialogTitle className="sr-only">{t("history.title")}</DialogTitle>
                        {list({
                            label: t("history.close"),
                            icon: X,
                            onClick: () => setDrawer(false)
                        })}
                    </DialogContent>
                </Dialog>
            ) : null}
            <div
                data-shell-scroll
                className="relative min-w-0 flex-1 overflow-y-auto overscroll-contain px-4 py-5 sm:px-6"
            >
                {wide && hidden ? (
                    <Button
                        type="button"
                        size="icon-sm"
                        variant="ghost"
                        className="mb-2"
                        aria-label={t("history.show")}
                        title={t("history.show")}
                        onClick={() => hide(false)}
                    >
                        <PanelLeftOpen className="size-4 shrink-0" />
                    </Button>
                ) : null}
                {children}
            </div>
        </>
    );
}
