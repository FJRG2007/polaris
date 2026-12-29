"use client";

/**
 * The app's sidebar: every page, and under the open one its sections. On a
 * narrow screen it folds under its heading.
 */

import Link from "next/link";
import { useState } from "react";
import { useStatusT } from "./i18n";
import { SECTIONS, sectionPath, type Section } from "../model/sections";
import type { PageSummary } from "../lib/manage";
import { Button, Skeleton, cn } from "@polaris/ui";
import {
    Activity,
    ChevronRight,
    LayoutDashboard,
    Plus,
    Settings,
    TriangleAlert,
    Wrench
} from "lucide-react";

const ICONS: Record<Section, typeof Activity> = {
    overview: LayoutDashboard,
    monitors: Activity,
    incidents: TriangleAlert,
    maintenance: Wrench,
    settings: Settings
};

const ITEM = "flex min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-sm";

export function Sidebar({
    pages,
    pageId,
    section,
    manager,
    onCreate
}: {
    pages: readonly PageSummary[] | null;
    pageId: string | null;
    section: Section;
    manager: boolean;
    onCreate: () => void;
}) {
    const t = useStatusT();
    const [shown, setShown] = useState(false);
    const current = pages?.find((page) => page.id === pageId);
    return (
        <aside
            className="flex min-w-0 flex-col gap-1 lg:w-60 lg:shrink-0"
            aria-label={t("nav.title")}
        >
            <div className="flex items-center justify-between gap-2">
                <button
                    type="button"
                    className="flex min-w-0 items-center gap-1 text-xs font-medium uppercase text-muted-foreground lg:pointer-events-none"
                    aria-expanded={shown}
                    onClick={() => setShown((before) => !before)}
                >
                    <ChevronRight
                        className={cn(
                            "size-3.5 shrink-0 transition-transform lg:hidden",
                            shown && "rotate-90"
                        )}
                        aria-hidden
                    />
                    <span className="truncate">
                        {current ? current.title : t("nav.title")}
                    </span>
                </button>
                {manager ? (
                    <Button
                        variant="ghost"
                        size="icon-sm"
                        onClick={onCreate}
                        aria-label={t("list.new")}
                        title={t("list.new")}
                    >
                        <Plus aria-hidden />
                    </Button>
                ) : null}
            </div>
            <nav className={cn("min-w-0 flex-col gap-0.5 lg:flex", shown ? "flex" : "hidden")}>
                {pages === null ? (
                    <div className="space-y-2 px-2 py-1" aria-hidden>
                        <Skeleton className="h-4 w-3/4" />
                        <Skeleton className="h-4 w-1/2" />
                    </div>
                ) : (
                    pages.map((page) => (
                        <div key={page.id} className="flex min-w-0 flex-col gap-0.5">
                            <Link
                                href={`/status-pages/${page.id}`}
                                onClick={() => setShown(false)}
                                title={page.title}
                                className={cn(
                                    ITEM,
                                    page.id === pageId ? "font-medium" : "hover:bg-card-hover"
                                )}
                            >
                                <span
                                    className={cn(
                                        "size-2 shrink-0 rounded-full",
                                        page.openIncidents > 0
                                            ? "bg-danger"
                                            : page.published
                                              ? "bg-success"
                                              : "bg-muted-foreground/40"
                                    )}
                                    aria-hidden
                                />
                                <span className="min-w-0 flex-1 truncate" title={page.title}>{page.title}</span>
                            </Link>
                            {page.id === pageId
                                ? SECTIONS.map((one) => {
                                      const Icon = ICONS[one];
                                      return (
                                          <Link
                                              key={one}
                                              href={sectionPath(page.id, one)}
                                              onClick={() => setShown(false)}
                                              aria-current={one === section ? "page" : undefined}
                                              className={cn(
                                                  ITEM,
                                                  "ms-4",
                                                  one === section
                                                      ? "bg-card-hover font-medium"
                                                      : "text-muted-foreground hover:bg-card-hover"
                                              )}
                                          >
                                              <Icon className="size-4 shrink-0" aria-hidden />
                                              <span className="min-w-0 truncate">
                                                  {t(`nav.${one}`)}
                                              </span>
                                          </Link>
                                      );
                                  })
                                : null}
                        </div>
                    ))
                )}
            </nav>
        </aside>
    );
}
