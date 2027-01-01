"use client";

/** How the projects are listed: grouping, order, what is left out, and the
 *  pages that show the same sessions another way. */

import { CARD_PARTS } from "@/lib/polar/workbench/layout";
import Link from "next/link";
import * as ui from "@polaris/ui";
import { SIDE_ACTION } from "./side";
import { SidebarKept } from "./sidebar-kept";
import { useContext, type ReactNode } from "react";
import { agentCliById } from "@polaris/core";
import { AgentLogo } from "@/components/logos";
import * as tree from "@/lib/polar/workbench/projects";
import { useTranslations } from "@/components/i18n/i18n-provider";
import {
    Check,
    ChevronsDownUp,
    ChevronsUpDown,
    Eye,
    LayoutGrid,
    ListFilter,
    SlidersHorizontal
} from "lucide-react";

export function TreeMenu({
    view,
    agents,
    machines,
    hidden,
    anyOpen,
    onView,
    onOpenAll
}: {
    view: tree.TreeView;
    /** The agents there are sessions of; null when Code is not open here. */
    agents: readonly string[] | null;
    /** The machines they run on. */
    machines: readonly string[];
    /** How many projects are kept off the list. */
    hidden: number;
    anyOpen: boolean;
    onView: (next: Partial<tree.TreeView>) => void;
    onOpenAll: (open: boolean) => void;
}) {
    const t = useTranslations("polar");
    const filtered =
        view.agent !== "" ||
        view.machine !== "" ||
        view.hideAutomated ||
        view.hideEnded ||
        view.hideAsleep;
    const machineName = (machine: string) =>
        machine === "polaris"
            ? "Polaris"
            : machine === "computer"
              ? t("bench.myComputers")
              : machine;
    const kept = useContext(SidebarKept);
    const toggle = (words: string, on: boolean, onSelect: () => void) => (
        <ui.DropdownMenuItem
            role="menuitemcheckbox"
            aria-checked={on}
            onSelect={(event) => {
                event.preventDefault();
                onSelect();
            }}
        >
            <span className="min-w-0 flex-1 truncate">{words}</span>
            {on ? <Check className="ms-auto size-3.5 shrink-0 text-foreground" /> : null}
        </ui.DropdownMenuItem>
    );
    const choice = (key: string, on: boolean, words: ReactNode, onSelect: () => void) => (
        <ui.DropdownMenuItem
            key={key}
            role="menuitemradio"
            aria-checked={on}
            onSelect={(event) => {
                // Stays open: the list changes behind it as things are picked.
                event.preventDefault();
                onSelect();
            }}
        >
            <span
                className="flex min-w-0 flex-1 items-center gap-2 truncate"
                title={typeof words === "string" ? words : undefined}
            >
                {words}
            </span>
            {on ? <Check className="ms-auto size-3.5 shrink-0 text-foreground" /> : null}
        </ui.DropdownMenuItem>
    );
    return (
        <ui.DropdownMenu>
            <ui.DropdownMenuTrigger asChild>
                <button
                    type="button"
                    className={ui.cn(SIDE_ACTION, "relative")}
                    aria-label={t("bench.listOptions")}
                    title={t("bench.listOptions")}
                >
                    <SlidersHorizontal />
                    {filtered ? (
                        <span
                            aria-hidden
                            className="absolute end-0.5 top-0.5 size-1.5 rounded-full bg-primary"
                        />
                    ) : null}
                </button>
            </ui.DropdownMenuTrigger>
            <ui.DropdownMenuContent
                align="end"
                className="max-h-[var(--radix-dropdown-menu-content-available-height)] min-w-56 overflow-y-auto overscroll-contain"
            >
                {agents ? (
                    <>
                        <ui.DropdownMenuLabel>{t("bench.groupBy")}</ui.DropdownMenuLabel>
                        {tree.GROUPINGS.map((each) =>
                            choice(each, view.group === each, t(`bench.group.${each}`), () =>
                                onView({ group: each })
                            )
                        )}
                        <ui.DropdownMenuSeparator />
                    </>
                ) : null}
                <ui.DropdownMenuLabel>{t("bench.sortBy")}</ui.DropdownMenuLabel>
                {tree.SORTS.map((each) =>
                    choice(`sort-${each}`, view.sort === each, t(`bench.sort.${each}`), () =>
                        onView({ sort: each })
                    )
                )}
                <ui.DropdownMenuSeparator />
                {agents ? (
                    <>
                        {toggle(t("bench.hideEnded"), view.hideEnded, () =>
                            onView({ hideEnded: !view.hideEnded })
                        )}
                        {toggle(t("bench.hideAsleep"), view.hideAsleep, () =>
                            onView({ hideAsleep: !view.hideAsleep })
                        )}
                        {toggle(t("bench.hideAutomated"), view.hideAutomated, () =>
                            onView({ hideAutomated: !view.hideAutomated })
                        )}
                        {toggle(t("bench.compact"), view.compact, () =>
                            onView({ compact: !view.compact })
                        )}
                        {kept
                            ? toggle(t("bench.agentsFirst"), kept.agentsFirst, () =>
                                  kept.setAgentsFirst(!kept.agentsFirst)
                              )
                            : null}
                        {kept ? (
                            <>
                                {toggle(t("bench.showAgents"), !kept.agentsHidden, () =>
                                    kept.setAgentsHidden(!kept.agentsHidden)
                                )}
                                <ui.DropdownMenuSub>
                                    <ui.DropdownMenuSubTrigger>
                                        {t("bench.cardShows")}
                                    </ui.DropdownMenuSubTrigger>
                                    <ui.DropdownMenuSubContent>
                                        {CARD_PARTS.map((part) =>
                                            choice(
                                                part,
                                                !kept.cardHidden.has(part),
                                                t(`bench.cardPart.${part}`),
                                                () => kept.toggleCardPart(part)
                                            )
                                        )}
                                    </ui.DropdownMenuSubContent>
                                </ui.DropdownMenuSub>
                            </>
                        ) : null}
                        {agents.length > 1 || view.agent ? (
                            <ui.DropdownMenuSub>
                                <ui.DropdownMenuSubTrigger>
                                    {t("bench.agent")}
                                </ui.DropdownMenuSubTrigger>
                                <ui.DropdownMenuSubContent>
                                    {choice("any", view.agent === "", t("bench.anyAgent"), () =>
                                        onView({ agent: "" })
                                    )}
                                    {agents.map((id) =>
                                        choice(
                                            id,
                                            view.agent === id,
                                            <>
                                                <AgentLogo id={id} label="" className="size-3.5" />
                                                <span className="min-w-0 truncate">
                                                    {agentCliById(id)?.label ?? id}
                                                </span>
                                            </>,
                                            () => onView({ agent: id })
                                        )
                                    )}
                                </ui.DropdownMenuSubContent>
                            </ui.DropdownMenuSub>
                        ) : null}
                        {machines.length > 1 || view.machine ? (
                            <ui.DropdownMenuSub>
                                <ui.DropdownMenuSubTrigger>
                                    {t("bench.machineFilter")}
                                </ui.DropdownMenuSubTrigger>
                                <ui.DropdownMenuSubContent>
                                    {choice("any", view.machine === "", t("bench.anyMachine"), () =>
                                        onView({ machine: "" })
                                    )}
                                    {machines.map((machine) =>
                                        choice(
                                            machine,
                                            view.machine === machine,
                                            machineName(machine),
                                            () => onView({ machine })
                                        )
                                    )}
                                </ui.DropdownMenuSubContent>
                            </ui.DropdownMenuSub>
                        ) : null}
                        <ui.DropdownMenuSeparator />
                    </>
                ) : null}
                <ui.DropdownMenuItem onSelect={() => onOpenAll(!anyOpen)}>
                    {anyOpen ? <ChevronsDownUp /> : <ChevronsUpDown />}
                    {t(anyOpen ? "bench.collapseAll" : "bench.expandAll")}
                </ui.DropdownMenuItem>
                {hidden > 0 ? (
                    <ui.DropdownMenuItem onSelect={() => onView({ hidden: [] })}>
                        <Eye />
                        {t("bench.showHidden", { count: hidden })}
                    </ui.DropdownMenuItem>
                ) : null}
                {agents ? (
                    <>
                        <ui.DropdownMenuItem asChild>
                            <Link href="/polar/board" prefetch={false}>
                                <LayoutGrid />
                                {t("history.openBoard")}
                            </Link>
                        </ui.DropdownMenuItem>
                        <ui.DropdownMenuItem asChild>
                            <Link href="/polar/sessions" prefetch={false}>
                                <ListFilter />
                                {t("sessionLifecycle.sessions.short")}
                            </Link>
                        </ui.DropdownMenuItem>
                    </>
                ) : null}
            </ui.DropdownMenuContent>
        </ui.DropdownMenu>
    );
}
