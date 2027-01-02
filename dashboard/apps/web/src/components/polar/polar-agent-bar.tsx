"use client";

/**
 * The line over a chat started with a custom agent: whose chat it is, a link
 * to change the agent, and the way back to plain Polar, which starts a new chat
 * since the agent stays with this one.
 */

import Link from "next/link";
import * as ui from "@polaris/ui";
import { Bot, Check, Pencil, UserPlus, X } from "lucide-react";
import { GROUP_MEMBERS_MAX } from "@/lib/polar/agents/group";
import type { PolarGroup } from "@/components/polar/use-polar-group";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { settingsSection } from "@/lib/polar/settings-path";

export interface ChatAgent {
    id: string;
    name: string;
}

export function AgentBar({
    agent,
    group,
    onEnd
}: {
    agent: ChatAgent;
    group: PolarGroup;
    onEnd: () => void;
}) {
    const t = useTranslations("polar");
    const { members, choices, toggle } = group;
    const names = [agent.name, ...members.map((member) => member.name)].join(", ");
    return (
        <div className="flex min-w-0 items-center gap-2 rounded-md border border-border bg-background px-3 py-2 text-xs text-muted-foreground">
            <Bot className="size-3.5 shrink-0 text-primary" />
            <span className="min-w-0 flex-1 truncate" title={names}>
                {members.length > 0
                    ? t("agentBar.group", { names, lead: agent.name })
                    : t("agentBar.banner", { name: agent.name })}
            </span>
            {choices.length > 0 ? (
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
                        {choices.map((choice) => {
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
