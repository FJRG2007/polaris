"use client";

/** The machine's own output, its last lines, read again while it is open. */

import * as ui from "@polaris/ui";
import { SquareTerminal } from "lucide-react";
import { MACHINE_PATH } from "./machine-section";
import { useEffect, useRef, useState } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { readLifecycle } from "@/components/polar/session-lifecycle/lifecycle-client";

const LOOK_MS = 3_000;

export function MachineConsole({ sessionId }: { sessionId: string }) {
    const t = useTranslations("polar");
    const [open, setOpen] = useState(false);
    return (
        <>
            <ui.Button
                variant="outline"
                size="sm"
                className="[@media(pointer:coarse)]:h-11"
                onClick={() => setOpen(true)}
            >
                <SquareTerminal className="size-4" aria-hidden />
                {t("machine.console.open")}
            </ui.Button>
            <ui.Dialog open={open} onOpenChange={setOpen}>
                <ui.DialogContent className="sm:max-w-3xl">
                    <ui.DialogHeader>
                        <ui.DialogTitle>{t("machine.console.title")}</ui.DialogTitle>
                        <ui.DialogDescription>{t("machine.console.hint")}</ui.DialogDescription>
                    </ui.DialogHeader>
                    {open ? <Output sessionId={sessionId} /> : null}
                </ui.DialogContent>
            </ui.Dialog>
        </>
    );
}

function Output({ sessionId }: { sessionId: string }) {
    const t = useTranslations("polar");
    const [text, setText] = useState<string | null>(null);
    const [error, setError] = useState("");
    const box = useRef<HTMLPreElement>(null);
    // Follows the end until somebody scrolls up to read.
    const following = useRef(true);

    useEffect(() => {
        let stopped = false;
        const read = async () => {
            try {
                const answer = await readLifecycle<{ console?: string; error?: string }>(MACHINE_PATH, {
                    sessionId,
                    only: "console"
                });
                if (stopped) return;
                if (answer.console !== undefined) setText(answer.console);
                setError(answer.error ?? "");
            } catch {
                if (!stopped) setError(t("machine.errors.unreadable"));
            }
        };
        void read();
        const stop = ui.pollWhileVisible(() => void read(), LOOK_MS);
        return () => {
            stopped = true;
            stop();
        };
    }, [sessionId, t]);

    useEffect(() => {
        const element = box.current;
        if (element && following.current) element.scrollTop = element.scrollHeight;
    }, [text]);

    return (
        <>
            {error ? <p className="text-xs text-danger">{error}</p> : null}
            {text === null ? (
                error ? null : (
                    <ui.Skeleton className="h-64 w-full" />
                )
            ) : text === "" ? (
                <p className="text-sm text-muted-foreground">{t("machine.console.empty")}</p>
            ) : (
                <pre
                    ref={box}
                    tabIndex={0}
                    onScroll={(event) => {
                        const element = event.currentTarget;
                        following.current = element.scrollHeight - element.scrollTop - element.clientHeight < 24;
                    }}
                    className="h-[50vh] min-w-0 overflow-auto overscroll-contain whitespace-pre-wrap break-all rounded-md border border-border bg-muted p-2 font-mono text-xs"
                >
                    {text}
                </pre>
            )}
        </>
    );
}
