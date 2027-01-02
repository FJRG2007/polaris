"use client";

/**
 * Polar in a note. With text selected: chat about it, or ask for a change that
 * is shown before it is kept. With only a caret: write something new there.
 */

import { useState } from "react";
import type { RefObject } from "react";
import { usePolarReach } from "@/components/polar/polar-reach";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { usePolarAllowed } from "@/components/polar/polar-allowed";
import type { RichTextHandle } from "@/components/rich-text/rich-text-editor";
import {
    AppLogo,
    Button,
    Dialog,
    DialogContent,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    Textarea
} from "@polaris/ui";

type Selected = NonNullable<ReturnType<RichTextHandle["selection"]>>;

export function NoteAssist({
    editor,
    title
}: {
    editor: RefObject<RichTextHandle | null>;
    title: string;
}) {
    const t = useTranslations("polar");
    const allowed = usePolarAllowed();
    const polar = usePolarReach();
    const [at, setAt] = useState<Selected | null>(null);
    const [request, setRequest] = useState("");
    const [result, setResult] = useState<string | null>(null);
    const [working, setWorking] = useState(false);
    const [problem, setProblem] = useState<string | null>(null);
    if (!allowed) return null;

    const close = () => {
        setAt(null);
        setRequest("");
        setResult(null);
        setProblem(null);
    };

    const ask = async () => {
        if (!at || !request.trim() || working) return;
        setWorking(true);
        setProblem(null);
        const response = await fetch("/api/polar/note-assist", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ request, text: at.text, title: title.slice(0, 300) })
        }).catch(() => null);
        const answer = (await response?.json().catch(() => null)) as {
            text?: string;
            error?: string;
        } | null;
        setWorking(false);
        if (response?.ok && answer?.text) return setResult(answer.text);
        const key =
            answer?.error === "no_model"
                ? "noModel"
                : answer?.error === "limit"
                  ? "limit"
                  : answer?.error === "rate_limited"
                    ? "rateLimited"
                    : "failed";
        setProblem(t(`noteAssist.errors.${key}`));
    };

    const keep = () => {
        if (!at || result === null) return;
        if (editor.current?.replace(at, result)) close();
        else setProblem(t("noteAssist.errors.moved"));
    };

    const selected = Boolean(at?.text);
    return (
        <div className="flex justify-end">
            <Button
                type="button"
                variant="ghost"
                size="sm"
                // Keeps the selection in the editor while the button is pressed.
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => {
                    setRequest("");
                    setAt(editor.current?.selection() ?? null);
                }}
            >
                <AppLogo appId="polar" size={16} />
                {t("noteAssist.open")}
            </Button>
            {at ? (
                <Dialog open onOpenChange={(open) => (open ? undefined : close())}>
                    <DialogContent className="max-h-[90dvh] max-w-lg overflow-y-auto overscroll-contain">
                        <DialogHeader>
                            <DialogTitle>
                                {t(selected ? "noteAssist.change" : "noteAssist.write")}
                            </DialogTitle>
                        </DialogHeader>
                        {selected ? (
                            <blockquote className="max-h-32 overflow-y-auto overscroll-contain whitespace-pre-wrap break-words border-s-2 border-border ps-3 text-sm text-muted-foreground">
                                {at.plain}
                            </blockquote>
                        ) : null}
                        <Textarea
                            rows={2}
                            value={request}
                            maxLength={2000}
                            aria-label={t(selected ? "noteAssist.change" : "noteAssist.write")}
                            placeholder={t(selected ? "noteAssist.changePlaceholder" : "noteAssist.writePlaceholder")}
                            onChange={(event) => setRequest(event.target.value)}
                        />
                        {result !== null ? (
                            <div
                                aria-live="polite"
                                className="max-h-60 overflow-y-auto overscroll-contain whitespace-pre-wrap break-words rounded-md border border-border p-3 text-sm"
                            >
                                {result}
                            </div>
                        ) : null}
                        {problem ? (
                            <p role="alert" className="text-sm text-danger">
                                {problem}
                            </p>
                        ) : null}
                        <DialogFooter>
                            {selected && polar?.allowed ? (
                                <Button
                                    type="button"
                                    variant="ghost"
                                    onClick={() => {
                                        polar.ask(at.plain, request);
                                        close();
                                    }}
                                >
                                    {t("noteAssist.chat")}
                                </Button>
                            ) : null}
                            <Button
                                type="button"
                                variant={result === null ? "primary" : "outline"}
                                disabled={working || !request.trim()}
                                onClick={() => void ask()}
                            >
                                {t(working ? "noteAssist.working" : result === null ? "noteAssist.ask" : "noteAssist.again")}
                            </Button>
                            {result !== null ? (
                                <Button type="button" onClick={keep}>
                                    {t(selected ? "noteAssist.keep" : "noteAssist.insert")}
                                </Button>
                            ) : null}
                        </DialogFooter>
                    </DialogContent>
                </Dialog>
            ) : null}
        </div>
    );
}
