"use client";

/** Who else may use an agent, and how far: people found by name, and the
 *  teams and roles of the organization. */

import { X } from "lucide-react";
import * as ui from "@polaris/ui";
import type { Send } from "./agent-page";
import { useEffect, useState } from "react";
import { ALWAYS_ON_URL, request } from "./api";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { AGENT_LEVELS, type AgentDetail, type ShareLevel } from "@/lib/polar/always-on/shared";

interface Candidate {
    type: "user" | "team" | "role";
    id: string;
    name: string;
}

export function AgentSharing({ agent, send }: { agent: AgentDetail; send: Send }) {
    const t = useTranslations("polar");
    const [query, setQuery] = useState("");
    const [people, setPeople] = useState<Candidate[]>([]);
    const [groups, setGroups] = useState<Candidate[]>([]);
    const url = `${ALWAYS_ON_URL}/${encodeURIComponent(agent.id)}`;
    useEffect(() => {
        void request<{ groups: Candidate[] }>(url, "POST", { action: "groups" }).then((result) =>
            setGroups(result.data?.groups ?? [])
        );
    }, [url]);
    useEffect(() => {
        const wanted = query.trim();
        if (wanted.length < 2) return setPeople([]);
        let stale = false;
        const timer = window.setTimeout(() => {
            void request<{
                results: { id: string; name: string | null; username?: string | null }[];
            }>(`/api/polar/people?q=${encodeURIComponent(wanted)}`).then((result) => {
                if (!stale)
                    setPeople(
                        (result.data?.results ?? []).map((row) => ({
                            type: "user",
                            id: row.id,
                            name: row.name || row.username || ""
                        }))
                    );
            });
        }, 250);
        return () => {
            stale = true;
            window.clearTimeout(timer);
        };
    }, [query]);
    const held = new Set(agent.grants.map((grant) => grant.principalId));
    const offered = [
        ...people,
        ...groups.filter((group) => group.name.toLowerCase().includes(query.trim().toLowerCase()))
    ]
        .filter((each) => !held.has(each.id))
        .slice(0, 8);
    const grant = (principalType: string, principalId: string, level: ShareLevel) =>
        send({ action: "share", principalType, principalId, level });
    const levels = AGENT_LEVELS.map((level) => ({
        value: level,
        label: t(`alwaysOn.levels.${level}`)
    }));
    return (
        <div className="flex flex-col gap-2">
            <p className="text-xs text-muted-foreground">{t("alwaysOn.shareHint")}</p>
            <ui.Input
                value={query}
                aria-label={t("alwaysOn.sharePick")}
                placeholder={t("alwaysOn.sharePick")}
                onChange={(event) => setQuery(event.target.value)}
            />
            {offered.length > 0 && query.trim() ? (
                <ul className="rounded-md border border-border p-1">
                    {offered.map((each) => (
                        <li key={each.id}>
                            <button
                                type="button"
                                className="flex w-full min-w-0 items-center gap-2 rounded px-2 py-1.5 text-start text-sm hover:bg-foreground/[0.06]"
                                onClick={() => {
                                    setQuery("");
                                    void grant(each.type, each.id, "chat");
                                }}
                            >
                                <span className="min-w-0 flex-1 truncate" title={each.name}>
                                    {each.name}
                                </span>
                                <span className="shrink-0 text-xs text-muted-foreground">
                                    {t(`alwaysOn.principal.${each.type}`)}
                                </span>
                            </button>
                        </li>
                    ))}
                </ul>
            ) : null}
            <ul className="divide-y divide-border">
                {agent.grants.map((row) => (
                    <li key={row.principalId} className="flex items-center gap-2 py-1.5">
                        <span className="min-w-0 flex-1 truncate text-sm" title={row.name}>
                            {row.name}
                        </span>
                        <ui.Select
                            value={row.level}
                            onValueChange={(level) =>
                                void grant(row.principalType, row.principalId, level as ShareLevel)
                            }
                            options={levels}
                            className="w-32 shrink-0"
                            aria-label={t("alwaysOn.level", { name: row.name })}
                        />
                        <ui.Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            aria-label={t("alwaysOn.unshare", { name: row.name })}
                            onClick={() =>
                                void send({ action: "unshare", principalId: row.principalId })
                            }
                        >
                            <X className="size-3.5" />
                        </ui.Button>
                    </li>
                ))}
            </ul>
        </div>
    );
}
