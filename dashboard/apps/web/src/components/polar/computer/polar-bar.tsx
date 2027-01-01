"use client";

/**
 * The floating Polar's own part of the chat: compact until opened up, the orb
 * with what Polar is doing and its controls, its settings, and the computer a
 * live conversation sees.
 */

import type { UIMessage } from "ai";
import { desktopBridge } from "@/lib/desktop-bridge";
import { computerStepOf } from "@/lib/polar/computer-steps";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { Button, Dialog, DialogContent, DialogTitle } from "@polaris/ui";
import { computerParts } from "@/components/polar/computer/computer-parts";
import { Settings2, ChevronDown, ChevronUp, SquarePen } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ComputerControls } from "@/components/polar/computer/computer-controls";
import { createComputerSight, type ComputerSight } from "@/lib/polar/computer-sight";
import { ComputerSettingsForm, useComputerSettings } from "@/components/polar/computer/computer-settings-form";

interface BarInput {
    messages: UIMessage[];
    waiting: boolean;
    choice: unknown;
    setChoice: (choice: unknown) => void;
    /** Adds files to the message being written. */
    attach: (files: File[]) => void;
}

/** A sent window as files: its picture, and the words it shows. */
export function windowFiles(taken: { image: string | null; text: string; app: string }): File[] {
    const name = taken.app.replace(/[^\p{L}\p{N} _-]/gu, "").trim() || "window";
    const text = new File([taken.text], `${name}.txt`, { type: "text/plain" });
    if (!taken.image) return [text];
    const bytes = Uint8Array.from(atob(taken.image), (char) => char.charCodeAt(0));
    return [new File([bytes], `${name}.jpg`, { type: "image/jpeg" }), text];
}

export function usePolarBar(bar: boolean, input: BarInput) {
    const [expanded, setExpanded] = useState(false);
    const [sight, setSight] = useState<ComputerSight | null>(null);
    const settings = useComputerSettings();
    const parts = computerParts(input.messages);
    const done = parts.filter((part) => part.done).length;

    useEffect(() => {
        if (!bar) return;
        const glance = desktopBridge()?.computer?.glance;
        if (!glance) return;
        const opened = createComputerSight(glance);
        setSight(opened);
        return () => {
            opened.close();
            setSight(null);
        };
    }, [bar]);

    // A window sent with the shortcut: its picture and its words, attached to
    // the message being written. Nothing is sent until the person sends.
    const attach = useRef(input.attach);
    attach.current = input.attach;
    useEffect(() => {
        const computer = bar ? desktopBridge()?.computer : undefined;
        if (!computer?.takeWindow) return;
        const take = () =>
            void computer
                .takeWindow?.()
                .then((taken) => taken && attach.current(windowFiles(taken)))
                .catch(() => undefined);
        take();
        return computer.onWindowReady?.(take);
    }, [bar]);

    // A permission card has to be read: the bar opens up for it.
    useEffect(() => {
        if (bar && input.waiting) setExpanded(true);
    }, [bar, input.waiting]);

    useEffect(() => {
        if (bar) void desktopBridge()?.computer?.barSize?.(expanded);
    }, [bar, expanded]);

    // The bar's own model and thinking: applied once, then kept as picked.
    const applied = useRef(false);
    const { change } = settings;
    const stored = settings.settings.model;
    const chosen = JSON.stringify(input.choice ?? null);
    useEffect(() => {
        if (!bar || !settings.loaded || !input.choice) return;
        if (!applied.current) {
            applied.current = true;
            if (stored) input.setChoice(stored);
            return;
        }
        if (chosen !== JSON.stringify(stored)) change({ model: input.choice as never });
        // Saved when the pick changes, not when the saved copy does.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [bar, settings.loaded, chosen]);

    const computer = useMemo(() => (sight ? { sight, steps: done } : undefined), [sight, done]);
    return { compact: bar && !expanded, expanded, setExpanded, settings, computer, parts };
}

export function PolarBarHead({
    state,
    avatar,
    threadId,
    busy,
    waiting,
    onStopAnswer,
    onHandBack,
    onNew
}: {
    state: ReturnType<typeof usePolarBar>;
    avatar: ReactNode;
    threadId: string;
    busy: boolean;
    waiting: boolean;
    onStopAnswer: () => void;
    onHandBack: (text: string) => void;
    onNew: () => void;
}) {
    const t = useTranslations("polar");
    const [settingsOpen, setSettingsOpen] = useState(false);
    const last = state.parts.at(-1);

    // Not remembering between tasks: each opening of the bar starts clean.
    const cleared = useRef(false);
    useEffect(() => {
        if (cleared.current || !state.settings.loaded) return;
        cleared.current = true;
        if (!state.settings.settings.remember) onNew();
    }, [state.settings.loaded, state.settings.settings.remember, onNew]);

    const button = (label: string, icon: ReactNode, onClick: () => void) => (
        <Button type="button" size="icon" variant="ghost" aria-label={label} title={label} onClick={onClick}>
            {icon}
        </Button>
    );

    return (
        <div className="flex min-w-0 shrink-0 items-center gap-2 border-b border-border px-2 py-1.5">
            {avatar}
            <div className="min-w-0 flex-1">
                <ComputerControls
                    threadId={threadId}
                    busy={busy}
                    step={last ? computerStepOf(last.name, last.input) : null}
                    stepDone={!!last?.done}
                    waiting={waiting}
                    onStopAnswer={onStopAnswer}
                    onHandBack={onHandBack}
                />
            </div>
            {button(t("computer.bar.new"), <SquarePen />, onNew)}
            {button(t("computer.settings.title"), <Settings2 />, () => setSettingsOpen(true))}
            {button(t(state.expanded ? "computer.bar.collapse" : "computer.bar.expand"), state.expanded ? <ChevronDown /> : <ChevronUp />, () =>
                state.setExpanded(!state.expanded)
            )}
            <Dialog
                open={settingsOpen}
                onOpenChange={(open) => {
                    setSettingsOpen(open);
                    // The compact window has no room for the form.
                    if (open) state.setExpanded(true);
                }}
            >
                <DialogContent aria-describedby={undefined}>
                    <DialogTitle>{t("computer.settings.title")}</DialogTitle>
                    <ComputerSettingsForm state={state.settings} />
                </DialogContent>
            </Dialog>
        </div>
    );
}
