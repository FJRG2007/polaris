"use client";

/** What a person does with the session's browser besides steering it: keep a
 *  picture of it, see it at its own size, go back to an address, and type into
 *  it from a screen with no keyboard. */

import * as ui from "@polaris/ui";
import { useState, type RefObject } from "react";
import * as history from "@/lib/polar/browser-history";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { Camera, History, Keyboard, Scan, Trash2 } from "lucide-react";

export function BrowserTools({
    canvas,
    sessionId,
    actual,
    onActual,
    visited,
    onForget,
    usable,
    onOpen,
    onType
}: {
    canvas: RefObject<HTMLCanvasElement | null>;
    sessionId: string;
    /** Drawn at the page's own size rather than fitted to the pane. */
    actual: boolean;
    onActual: (actual: boolean) => void;
    visited: readonly history.Visit[];
    onForget: () => void;
    usable: boolean;
    onOpen: (url: string) => void;
    onType: (text: string) => void;
}) {
    const t = useTranslations("polar");
    const [typing, setTyping] = useState(false);
    const [text, setText] = useState("");
    const save = () => {
        canvas.current?.toBlob((blob) => {
            if (!blob) return;
            const url = URL.createObjectURL(blob);
            const link = document.createElement("a");
            link.href = url;
            link.download = `browser-${sessionId.slice(0, 8)}.png`;
            link.click();
            URL.revokeObjectURL(url);
        }, "image/png");
    };
    return (
        <>
            <div className="flex shrink-0 items-center gap-0.5">
                <ui.Button
                    type="button"
                    size="icon-sm"
                    variant="ghost"
                    aria-label={t("code.browser.screenshot")}
                    onClick={save}
                >
                    <Camera className="size-4 shrink-0" />
                </ui.Button>
                <ui.Button
                    type="button"
                    size="icon-sm"
                    variant="ghost"
                    aria-pressed={actual}
                    aria-label={t("code.browser.actualSize")}
                    onClick={() => onActual(!actual)}
                >
                    <Scan className="size-4 shrink-0" />
                </ui.Button>
                <ui.DropdownMenu>
                    <ui.DropdownMenuTrigger asChild>
                        <ui.Button
                            type="button"
                            size="icon-sm"
                            variant="ghost"
                            aria-label={t("code.browser.history")}
                        >
                            <History className="size-4 shrink-0" />
                        </ui.Button>
                    </ui.DropdownMenuTrigger>
                    <ui.DropdownMenuContent
                        align="end"
                        className="max-h-72 w-80 max-w-[90vw] overflow-y-auto overscroll-contain"
                    >
                        {visited.length === 0 ? (
                            <p className="p-2 text-xs text-muted-foreground">
                                {t("code.browser.historyEmpty")}
                            </p>
                        ) : null}
                        {visited.map((visit) => (
                            <ui.DropdownMenuItem
                                key={visit.url}
                                disabled={!usable}
                                onSelect={() => onOpen(visit.url)}
                            >
                                <span className="min-w-0 truncate" title={visit.url}>
                                    {visit.title || visit.url}
                                </span>
                            </ui.DropdownMenuItem>
                        ))}
                        {visited.length > 0 ? (
                            <ui.DropdownMenuItem onSelect={onForget}>
                                <Trash2 />
                                {t("code.browser.historyClear")}
                            </ui.DropdownMenuItem>
                        ) : null}
                    </ui.DropdownMenuContent>
                </ui.DropdownMenu>
                <ui.Button
                    type="button"
                    size="icon-sm"
                    variant="ghost"
                    disabled={!usable}
                    aria-pressed={typing}
                    aria-label={t("code.browser.type")}
                    onClick={() => setTyping(!typing)}
                >
                    <Keyboard className="size-4 shrink-0" />
                </ui.Button>
            </div>
            {typing ? (
                <form
                    className="flex w-full min-w-0 items-center gap-1"
                    onSubmit={(event) => {
                        event.preventDefault();
                        if (!text || !usable) return;
                        onType(text);
                        setText("");
                    }}
                >
                    <ui.Input
                        autoFocus
                        className="min-w-0 flex-1"
                        value={text}
                        maxLength={2000}
                        aria-label={t("code.browser.typeText")}
                        placeholder={t("code.browser.typeText")}
                        onChange={(event) => setText(event.target.value)}
                    />
                    <ui.Button type="submit" variant="outline" disabled={!usable || !text}>
                        {t("code.browser.typeSend")}
                    </ui.Button>
                </form>
            ) : null}
        </>
    );
}
