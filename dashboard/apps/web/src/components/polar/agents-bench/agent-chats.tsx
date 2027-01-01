"use client";

/** The agent's chats: home, the side chats and their branches, and a new one. */

import Link from "next/link";
import * as ui from "@polaris/ui";
import { ALWAYS_ON_URL, useLive } from "./api";
import { RelativeTime } from "@/components/relative-time";
import { usePolarPane } from "@/components/polar/workbench/pane";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { AgentChatNode } from "@/lib/polar/always-on/chat-tree";
import { Home, GitBranch, MessageSquare, MessageSquarePlus } from "lucide-react";

export function AgentChats({ agentId, name }: { agentId: string; name: string }) {
    const t = useTranslations("polar");
    const pane = usePolarPane();
    const { data, error, reload } = useLive<{ chats: AgentChatNode[] }>(
        `${ALWAYS_ON_URL}/${encodeURIComponent(agentId)}?chats=1`,
        () => false
    );
    const fresh = `/polar?new=1&agent=${encodeURIComponent(agentId)}`;
    const row =
        "flex min-h-9 w-full min-w-0 items-center gap-2 py-1.5 text-start text-sm hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring [@media(pointer:coarse)]:min-h-11";
    return (
        <div className="flex flex-col gap-2">
            <ui.Button asChild size="sm" variant="outline" className="self-start">
                <Link href={fresh}>
                    <MessageSquarePlus className="size-3.5" aria-hidden />
                    {t("alwaysOn.chats.new")}
                </Link>
            </ui.Button>
            {!data ? (
                error ? (
                    <p role="alert" className="flex items-center gap-2 text-sm text-danger-ink">
                        {t("alwaysOn.loadFailed")}
                        <ui.Button size="sm" variant="outline" onClick={() => void reload()}>
                            {t("alwaysOn.retry")}
                        </ui.Button>
                    </p>
                ) : (
                    <div aria-busy className="flex flex-col gap-2">
                        <ui.Skeleton className="h-9 w-full" />
                        <ui.Skeleton className="h-9 w-full" />
                    </div>
                )
            ) : data.chats.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t("alwaysOn.chats.none")}</p>
            ) : (
                <ul className="divide-y divide-border">
                    {data.chats.map((chat) => {
                        const Icon = chat.home ? Home : chat.branch ? GitBranch : MessageSquare;
                        const title = chat.home ? t("alwaysOn.chats.home") : chat.title;
                        const body = (
                            <>
                                <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                                <span className="min-w-0 flex-1 truncate" title={title}>
                                    {title}
                                </span>
                                <span className="shrink-0 text-xs text-muted-foreground">
                                    <RelativeTime value={chat.updatedAt} />
                                </span>
                            </>
                        );
                        return (
                            <li key={chat.id} className={chat.branch ? "ps-6" : undefined}>
                                {pane ? (
                                    <button
                                        type="button"
                                        className={row}
                                        onClick={() =>
                                            pane.open(
                                                { kind: "chat", threadId: chat.id },
                                                { title: chat.home ? name : chat.title }
                                            )
                                        }
                                    >
                                        {body}
                                    </button>
                                ) : (
                                    <Link
                                        href={`/polar?thread=${encodeURIComponent(chat.id)}`}
                                        className={row}
                                    >
                                        {body}
                                    </Link>
                                )}
                            </li>
                        );
                    })}
                </ul>
            )}
        </div>
    );
}
