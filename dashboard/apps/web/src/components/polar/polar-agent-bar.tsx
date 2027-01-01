"use client";

/**
 * The line over a chat started with a custom agent: whose chat it is, a link
 * to change the agent, and the way back to plain Polar, which starts a new chat
 * since the agent stays with this one.
 */

import Link from "next/link";
import * as ui from "@polaris/ui";
import { useEffect, useState } from "react";
import { Bot, Check, Pencil, UserPlus, X } from "lucide-react";
import { GROUP_MEMBERS_MAX, type GroupAgent } from "@/lib/polar/agents/group";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { settingsSection } from "@/lib/polar/settings-path";

export interface ChatAgent {
    id: string;
    name: string;
}

export function AgentBar({
    agent,
    threadId,
    stored,
    onEnd
}: {
    agent: ChatAgent;
    threadId: string;
    /** The chat has messages, so it exists to have members. */
    stored: boolean;
    onEnd: () => void;
}) {
    const t = useTranslations("polar");
    const url = `/api/polar/threads/${encodeURIComponent(threadId)}/members`;
    // Nothing until the chat is stored: a group is made of a chat that exists.
    const [group, setGroup] = useState<{ members: GroupAgent[]; choices: GroupAgent[] } | null>(
        null
    );
    const [turn, setTurn] = useState(0);
    useEffect(() => {
        let current = true;
        setGroup(null);
        void fetch(url)
            .then((response) => (response.ok ? response.json() : null))
            .then((data) => current && setGroup(data))
            .catch(() => undefined);
        return () => {
            current = false;
        };
    }, [url, turn, stored]);
    const members = group?.members ?? [];
    const toggle = async (choice: GroupAgent) => {
        if (!group) return;
        const next = members.some((member) => member.id === choice.id)
            ? members.filter((member) => member.id !== choice.id)
            : [...members, choice];
        setGroup({ ...group, members: next });
        const ok = await fetch(url, {
            method: "PUT",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ members: next.map((member) => member.id) })
        }).then(
            (response) => response.ok,
            () => false
        );
        // What was not kept is read again, so the menu says what is true.
        if (!ok) setTurn((value) => value + 1);
    };
    const names = [agent.name, ...members.map((member) => member.name)].join(", ");
    return (
        <div className="flex min-w-0 items-center gap-2 rounded-md border border-border bg-background px-3 py-2 text-xs text-muted-foreground">
            <Bot className="size-3.5 shrink-0 text-primary" />
            <span className="min-w-0 flex-1 truncate" title={names}>
                {members.length > 0
                    ? t("agentBar.group", { names, lead: agent.name })
                    : t("agentBar.banner", { name: agent.name })}
            </span>
            {group && group.choices.length > 0 ? (
                <ui.DropdownMenu>
                    <ui.DropdownMenuTrigger asChild>
                        <ui.Button
                            type="button"
                            size="icon-sm"
                            variant="ghost"
                            className="shrink-0"
                            aria-label={t("agentBar.members")}
                        >
                            <UserPlus className="size-3.5 shrink-0" />
                        </ui.Button>
                    </ui.DropdownMenuTrigger>
                    <ui.DropdownMenuContent align="end" className="max-h-64 overflow-y-auto overscroll-contain">
                        {group.choices.map((choice) => {
                            const inIt = members.some((member) => member.id === choice.id);
                            return (
                                <ui.DropdownMenuItem
                                    key={choice.id}
                                    disabled={!inIt && members.length >= GROUP_MEMBERS_MAX}
                                    onSelect={(event: Event) => {
                                        event.preventDefault();
                                        void toggle(choice);
                                    }}
                                >
                                    <Check
                                        className={ui.cn("size-3.5", !inIt && "invisible")}
                                        aria-hidden
                                    />
                                    <span className="min-w-0 truncate">{choice.name}</span>
                                    {inIt ? <span className="sr-only">{t("agentBar.joined")}</span> : null}
                                </ui.DropdownMenuItem>
                            );
                        })}
                    </ui.DropdownMenuContent>
                </ui.DropdownMenu>
            ) : null}
            <ui.Button asChild size="icon-sm" variant="ghost" className="shrink-0">
                <Link
                    href={settingsSection("agents")}
                    aria-label={t("agentBar.edit")}
                    title={t("agentBar.edit")}
                >
                    <Pencil className="size-3.5 shrink-0" />
                </Link>
            </ui.Button>
            <ui.Button
                type="button"
                size="icon-sm"
                variant="ghost"
                className="shrink-0"
                aria-label={t("agentBar.end")}
                title={t("agentBar.end")}
                onClick={onEnd}
            >
                <X className="size-3.5 shrink-0" />
            </ui.Button>
        </div>
    );
}
