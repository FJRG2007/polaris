"use client";

/**
 * Giving a task to a Polar agent, from either side: from the agent's page the
 * task is picked, from a task the agent. The work stays on the task.
 */

import * as ui from "@polaris/ui";
import { errorKey } from "./new-agent-dialog";
import { useCallback, useEffect, useState } from "react";
import type { AgentRow } from "@/lib/polar/always-on/shared";
import { ALWAYS_ON_URL, announceChange, request } from "./api";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { PagedPicker, type PageReader } from "@/components/paged-picker";

interface Item {
    id: string;
    name: string;
}

interface Props {
    /** The side already chosen; the dialog asks for the other. */
    agentId?: string;
    taskId?: string;
    open: boolean;
    onOpenChange: (open: boolean) => void;
}

const urlOf = (agentId: string) => `${ALWAYS_ON_URL}/${encodeURIComponent(agentId)}`;

export function GiveTaskDialog({ agentId, taskId, open, onOpenChange }: Props) {
    const t = useTranslations("polar");
    const [picked, setPicked] = useState<Item | null>(null);
    const [busy, setBusy] = useState(false);
    const [problem, setProblem] = useState<string | null>(null);

    useEffect(() => {
        if (!open) return;
        setPicked(null);
        setProblem(null);
        setBusy(false);
    }, [open]);

    // One page: both lists are short, and the task list is searched on the server.
    const read = useCallback<PageReader<Item>>(
        async (input) => {
            const ids = Array.isArray(input.ids) ? (input.ids as string[]) : null;
            const query = String(input.query ?? "");
            let items: Item[];
            if (agentId) {
                const result = await request<{ tasks: Item[] }>(urlOf(agentId), "POST", {
                    action: "tasks",
                    query
                });
                if (!result.data) return { error: result.error ?? "failed" };
                items = result.data.tasks;
            } else {
                const result = await request<{ agents: AgentRow[] }>(ALWAYS_ON_URL);
                if (!result.data) return { error: result.error ?? "failed" };
                const words = query.trim().toLowerCase();
                items = result.data.agents
                    .filter((agent) => agent.engine === "polar")
                    .filter((agent) => agent.name.toLowerCase().includes(words))
                    .map(({ id, name }) => ({ id, name }));
            }
            return { items: ids ? items.filter((item) => ids.includes(item.id)) : items, next: null };
        },
        [agentId]
    );

    const give = async () => {
        const agent = agentId ?? picked?.id;
        const task = taskId ?? picked?.id;
        if (!picked || !agent || !task || busy) return;
        setBusy(true);
        const result = await request(urlOf(agent), "POST", { action: "give", taskId: task });
        setBusy(false);
        if (result.error) {
            setProblem(result.error);
            return;
        }
        announceChange();
        onOpenChange(false);
    };

    const side = agentId ? "task" : "agent";
    return (
        <ui.Dialog open={open} onOpenChange={onOpenChange}>
            <ui.DialogContent>
                <ui.DialogHeader>
                    <ui.DialogTitle>{t("alwaysOn.give.title")}</ui.DialogTitle>
                </ui.DialogHeader>
                <p className="text-sm text-muted-foreground">{t("alwaysOn.give.hint")}</p>
                <PagedPicker<Item>
                    read={read}
                    scope={{}}
                    cache={`polar-give-${side}`}
                    value={picked?.id ?? null}
                    selectedLabel={picked?.name}
                    onValueChange={(_id, item) => {
                        setPicked(item);
                        setProblem(null);
                    }}
                    placeholder={t(`alwaysOn.give.${side}`)}
                    searchPlaceholder={t(`alwaysOn.give.${side}Search`)}
                    emptyText={t(`alwaysOn.give.${side}None`)}
                />
                {problem ? (
                    <p role="alert" className="text-sm text-danger">
                        {t(`alwaysOn.errors.${errorKey(problem)}`)}
                    </p>
                ) : null}
                <ui.DialogFooter>
                    <ui.Button variant="ghost" onClick={() => onOpenChange(false)}>
                        {t("alwaysOn.cancel")}
                    </ui.Button>
                    <ui.Button disabled={!picked || busy} onClick={() => void give()}>
                        {t("alwaysOn.give.confirm")}
                    </ui.Button>
                </ui.DialogFooter>
            </ui.DialogContent>
        </ui.Dialog>
    );
}
