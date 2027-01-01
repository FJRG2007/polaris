"use client";

/** Saved commands for the task on screen: typed into its floating terminal, or
 *  sent to its agent as a message. */

import * as ui from "@polaris/ui";
import { SIDE_ACTION } from "./side";
import { sendAction } from "@/lib/poll-fetch";
import { useState, type FormEvent } from "react";
import * as quick from "@/lib/polar/workbench/quick-commands";
import { useAsked } from "@/lib/polar/workbench/ui-requests";
import { Send, SquareTerminal, Trash2, Zap } from "lucide-react";
import type { WorkbenchLayout } from "@/lib/polar/workbench/layout";
import { useTranslations } from "@/components/i18n/i18n-provider";

export function StatusCommands({
    sessionId,
    repo,
    onRun,
    list,
    onChange
}: {
    sessionId: string;
    repo: string | null;
    onRun: (command: string) => void;
    list: readonly quick.QuickCommand[];
    onChange: (step: (layout: WorkbenchLayout) => WorkbenchLayout) => void;
}) {
    const t = useTranslations("polar");
    const toast = ui.useToast();
    const [open, setOpen] = useState(false);
    const [command, setCommand] = useState("");
    const [here, setHere] = useState(true);
    const show = (next: boolean) => {
        if (next) {
            setCommand("");
            setHere(true);
        }
        setOpen(next);
    };
    const save = (event: FormEvent) => {
        event.preventDefault();
        const id = crypto.randomUUID();
        const kept = { commands: list };
        if (quick.withCommand(kept, id, command, here ? repo : null) === kept) return;
        onChange((layout) => quick.withCommand(layout, id, command, here ? repo : null));
        setCommand("");
    };
    const send = async (text: string) => {
        setOpen(false);
        const answer = await sendAction<{ error?: string }>("/api/polar/code/prompt", {
            sessionId,
            text,
            attachments: []
        }).catch(() => ({ error: t("code.unreachable") }));
        toast.show({ title: answer.error ?? t("bench.commands.sent") });
    };
    useAsked("saved-command", true, () => show(true));
    const offered = quick.commandsFor(list, repo);
    return (
        <ui.Popover open={open} onOpenChange={show}>
            <ui.PopoverTrigger asChild>
                <button
                    type="button"
                    className="flex h-6 shrink-0 items-center gap-1 rounded px-1 hover:bg-foreground/[0.08] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                >
                    <Zap className="size-3" aria-hidden />
                    {t("bench.commands.title")}
                </button>
            </ui.PopoverTrigger>
            <ui.PopoverContent side="top" align="start" className="w-80 max-w-[90vw] p-2">
                {offered.length === 0 ? (
                    <p className="p-1 text-xs text-muted-foreground">{t("bench.commands.empty")}</p>
                ) : (
                    <ul className="max-h-60 overflow-y-auto overscroll-contain">
                        {offered.map((entry) => (
                            <li key={entry.id} className="flex min-w-0 items-center gap-1">
                                <code
                                    className="min-w-0 flex-1 truncate px-1 text-xs"
                                    title={entry.command}
                                >
                                    {entry.command}
                                </code>
                                <button
                                    type="button"
                                    className={SIDE_ACTION}
                                    aria-label={t("bench.commands.run", { command: entry.command })}
                                    onClick={() => {
                                        setOpen(false);
                                        onRun(entry.command);
                                    }}
                                >
                                    <SquareTerminal />
                                </button>
                                <button
                                    type="button"
                                    className={SIDE_ACTION}
                                    aria-label={t("bench.commands.ask", { command: entry.command })}
                                    onClick={() => void send(entry.command)}
                                >
                                    <Send />
                                </button>
                                <button
                                    type="button"
                                    className={SIDE_ACTION}
                                    aria-label={t("bench.commands.remove", {
                                        command: entry.command
                                    })}
                                    onClick={() =>
                                        onChange((layout) =>
                                            quick.withoutCommand(layout, entry.id)
                                        )
                                    }
                                >
                                    <Trash2 />
                                </button>
                            </li>
                        ))}
                    </ul>
                )}
                <form onSubmit={save} className="mt-2 space-y-2 border-t border-border pt-2">
                    <div className="flex items-center gap-1">
                        <ui.Input
                            value={command}
                            maxLength={quick.QUICK_LENGTH}
                            aria-label={t("bench.commands.new")}
                            placeholder={t("bench.commands.new")}
                            onChange={(event) => setCommand(event.target.value)}
                            className="min-w-0 flex-1 font-mono text-xs"
                        />
                        <ui.Button
                            type="submit"
                            size="sm"
                            disabled={!command.trim() || list.length >= quick.QUICK_MAX}
                        >
                            {t("bench.commands.save")}
                        </ui.Button>
                    </div>
                    {repo ? (
                        <label className="flex items-center gap-2 text-xs text-muted-foreground">
                            <ui.Checkbox
                                checked={here}
                                onChange={(event) => setHere(event.target.checked)}
                            />
                            <span className="min-w-0 truncate">
                                {t("bench.commands.onlyRepo", { repo })}
                            </span>
                        </label>
                    ) : null}
                </form>
            </ui.PopoverContent>
        </ui.Popover>
    );
}
