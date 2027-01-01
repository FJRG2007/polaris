"use client";

/** The Agents section of the workbench's sidebar: a row per always-on agent
 *  with what it is doing and whether something is new. */

import { useState } from "react";
import * as ui from "@polaris/ui";
import { AgentAvatar } from "./avatar";
import { ALWAYS_ON_URL, useLive } from "./api";
import { MessageSquare, Plus } from "lucide-react";
import { NewAgentDialog } from "./new-agent-dialog";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { AgentRow, AgentState } from "@/lib/polar/always-on/shared";
import { SIDE_ACTION, SideHeading, type OpenFromList } from "@/components/polar/workbench/side";

export const STATE_DOT: Record<AgentState, string> = {
    working: "bg-primary animate-pulse",
    waiting: "bg-warning",
    paused: "bg-muted-foreground/60",
    off: "border border-muted-foreground/60",
    idle: "bg-success"
};

export function BenchAgents({ current, onOpen }: { current: string | null; onOpen: OpenFromList }) {
    const t = useTranslations("polar");
    const { data, error, reload } = useLive<{
        agents: AgentRow[];
        switchable?: { id: string; name: string }[];
    }>(ALWAYS_ON_URL, (now) => now.agents.some((agent) => agent.state === "working"));
    const [creating, setCreating] = useState(false);
    const openPage = (id: string, title: string) =>
        onOpen({ kind: "agent", agentId: id }, { title });
    return (
        <section aria-label={t("alwaysOn.title")}>
            <SideHeading
                actions={
                    <button
                        type="button"
                        className={SIDE_ACTION}
                        aria-label={t("alwaysOn.new.title")}
                        title={t("alwaysOn.new.title")}
                        onClick={() => setCreating(true)}
                    >
                        <Plus />
                    </button>
                }
            >
                {t("alwaysOn.title")}
            </SideHeading>
            {!data ? (
                error ? (
                    <button
                        type="button"
                        onClick={() => void reload()}
                        className="block w-full px-2 py-1.5 text-start text-xs text-muted-foreground hover:text-foreground"
                    >
                        {t("alwaysOn.loadFailed")}
                    </button>
                ) : (
                    <div className="space-y-1.5 px-2 py-1">
                        <ui.Skeleton className="h-6 w-full" />
                        <ui.Skeleton className="h-6 w-3/4" />
                    </div>
                )
            ) : data.agents.length === 0 ? (
                <button
                    type="button"
                    onClick={() => setCreating(true)}
                    className="block w-full px-2 py-1.5 text-start text-xs text-muted-foreground hover:text-foreground"
                >
                    {t("alwaysOn.none")}
                </button>
            ) : (
                <ul className="px-1 pb-1">
                    {data.agents.map((agent) => (
                        <li
                            key={agent.id}
                            className={ui.cn(
                                "group flex min-w-0 items-center gap-1 rounded-md hover:bg-foreground/[0.06]",
                                current === agent.id && "bg-foreground/[0.08]"
                            )}
                        >
                            <button
                                type="button"
                                onClick={() => openPage(agent.id, agent.name)}
                                title={agent.name}
                                className="flex min-h-8 min-w-0 flex-1 items-center gap-2 rounded-md px-1.5 text-start text-[0.8125rem] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring [@media(pointer:coarse)]:min-h-11"
                            >
                                <AgentAvatar
                                    avatar={agent.avatar}
                                    engine={agent.engine}
                                    className="size-5"
                                />
                                <span
                                    className={ui.cn(
                                        "min-w-0 flex-1 truncate",
                                        agent.unread && "font-semibold"
                                    )}
                                >
                                    {agent.name}
                                </span>
                                <span
                                    role="img"
                                    aria-label={t(`alwaysOn.state.${agent.state}`)}
                                    title={t(`alwaysOn.state.${agent.state}`)}
                                    className={ui.cn(
                                        "size-2 shrink-0 rounded-full",
                                        STATE_DOT[agent.state]
                                    )}
                                />
                                {agent.unread ? (
                                    <span className="sr-only">{t("alwaysOn.unread")}</span>
                                ) : null}
                            </button>
                            {agent.threadId ? (
                                <button
                                    type="button"
                                    className={ui.cn(
                                        SIDE_ACTION,
                                        "opacity-0 group-hover:opacity-100 focus-visible:opacity-100 [@media(pointer:coarse)]:opacity-100"
                                    )}
                                    aria-label={t("alwaysOn.openChat", { agent: agent.name })}
                                    title={t("alwaysOn.openChat", { agent: agent.name })}
                                    onClick={() =>
                                        onOpen(
                                            { kind: "chat", threadId: agent.threadId! },
                                            { title: agent.name }
                                        )
                                    }
                                >
                                    <MessageSquare />
                                </button>
                            ) : null}
                        </li>
                    ))}
                </ul>
            )}
            <NewAgentDialog
                switchable={data?.switchable}
                open={creating}
                onOpenChange={setCreating}
                onCreated={openPage}
            />
        </section>
    );
}
