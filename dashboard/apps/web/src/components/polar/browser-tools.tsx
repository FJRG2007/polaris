"use client";

/** What a person does with the session's browser besides steering it: keep a
 *  picture of it, see it at its own size, go back to an address, and type into
 *  it from a screen with no keyboard. */

import * as ui from "@polaris/ui";
import { useState, type RefObject } from "react";
import * as history from "@/lib/polar/browser-history";
import * as addresses from "@/lib/polar/browser-address";
import { useTranslations } from "@/components/i18n/i18n-provider";
import * as icons from "lucide-react";

/** What the page can be asked for in a session whose browser knows how. */
export interface PageTools {
    readonly picking: boolean;
    readonly onPicking: () => void;
    readonly drawing: boolean;
    readonly onDrawing: () => void;
    readonly onFind: () => void;
    readonly logging: boolean;
    readonly onLogging: () => void;
    readonly phoneAgent: boolean;
    readonly onPhoneAgent: () => void;
}

/** The colors the page is told the reader prefers; "" leaves it unsaid. */
type Scheme = "" | "light" | "dark";
const SCHEMES = [
    ["", "auto"],
    ["light", "light"],
    ["dark", "dark"]
] as const;

export function BrowserTools({
    canvas,
    sessionId,
    actual,
    onActual,
    visited,
    onForget,
    usable,
    onOpen,
    onType,
    engine,
    onEngine,
    page,
    keeps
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
    engine: addresses.SearchEngine;
    onEngine: (engine: addresses.SearchEngine) => void;
    page: PageTools | null;
    /** What a session's browser of the last revision also does. */
    keeps: {
        readonly onKeep: (what: "page" | "pdf") => void;
        readonly scheme: Scheme;
        readonly onScheme: (scheme: Scheme) => void;
    } | null;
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
            <div className="flex shrink-0 flex-wrap items-center gap-0.5">
                {page
                    ? (
                          [
                              ["pick", icons.Crosshair, page.picking, page.onPicking, !usable],
                              ["draw", icons.Pencil, page.drawing, page.onDrawing, false],
                              ["find", icons.Search, undefined, page.onFind, !usable],
                              ["devtools", icons.SquareTerminal, page.logging, page.onLogging, false],
                              ["phoneAgent", icons.Smartphone, page.phoneAgent, page.onPhoneAgent, !usable]
                          ] as const
                      ).map(([name, Icon, pressed, press, disabled]) => (
                          <ui.Button
                              key={name}
                              type="button"
                              size="icon-sm"
                              variant="ghost"
                              disabled={disabled}
                              aria-pressed={pressed}
                              aria-label={t(`code.browser.${name}`)}
                              onClick={press}
                          >
                              <Icon className="size-4 shrink-0" />
                          </ui.Button>
                      ))
                    : null}
                <ui.DropdownMenu>
                    <ui.DropdownMenuTrigger asChild>
                        <ui.Button
                            type="button"
                            size="icon-sm"
                            variant="ghost"
                            aria-label={t("code.browser.searchEngine")}
                        >
                            <icons.Globe className="size-4 shrink-0" />
                        </ui.Button>
                    </ui.DropdownMenuTrigger>
                    <ui.DropdownMenuContent align="end">
                        <ui.DropdownMenuLabel>{t("code.browser.searchEngine")}</ui.DropdownMenuLabel>
                        {addresses.SEARCH_ENGINES.map((one) => (
                            <ui.DropdownMenuItem key={one} onSelect={() => onEngine(one)}>
                                <icons.Check className={one === engine ? "" : "invisible"} />
                                {t(`code.browser.engines.${one}`)}
                            </ui.DropdownMenuItem>
                        ))}
                    </ui.DropdownMenuContent>
                </ui.DropdownMenu>
                {keeps ? (
                    <ui.DropdownMenu>
                        <ui.DropdownMenuTrigger asChild>
                            <ui.Button
                                type="button"
                                size="icon-sm"
                                variant="ghost"
                                aria-label={t("code.browser.screenshot")}
                            >
                                <icons.Camera className="size-4 shrink-0" />
                            </ui.Button>
                        </ui.DropdownMenuTrigger>
                        <ui.DropdownMenuContent align="end">
                            <ui.DropdownMenuItem onSelect={save}>
                                <icons.Camera />
                                {t("code.browser.keepView")}
                            </ui.DropdownMenuItem>
                            <ui.DropdownMenuItem disabled={!usable} onSelect={() => keeps.onKeep("page")}>
                                <icons.Image />
                                {t("code.browser.keepPage")}
                            </ui.DropdownMenuItem>
                            <ui.DropdownMenuItem disabled={!usable} onSelect={() => keeps.onKeep("pdf")}>
                                <icons.FileText />
                                {t("code.browser.keepPdf")}
                            </ui.DropdownMenuItem>
                        </ui.DropdownMenuContent>
                    </ui.DropdownMenu>
                ) : (
                    <ui.Button
                        type="button"
                        size="icon-sm"
                        variant="ghost"
                        aria-label={t("code.browser.screenshot")}
                        onClick={save}
                    >
                        <icons.Camera className="size-4 shrink-0" />
                    </ui.Button>
                )}
                {keeps ? (
                    <ui.DropdownMenu>
                        <ui.DropdownMenuTrigger asChild>
                            <ui.Button
                                type="button"
                                size="icon-sm"
                                variant="ghost"
                                disabled={!usable}
                                aria-label={t("code.browser.scheme")}
                            >
                                <icons.SunMoon className="size-4 shrink-0" />
                            </ui.Button>
                        </ui.DropdownMenuTrigger>
                        <ui.DropdownMenuContent align="end">
                            <ui.DropdownMenuLabel>{t("code.browser.scheme")}</ui.DropdownMenuLabel>
                            {SCHEMES.map(([value, name]) => (
                                <ui.DropdownMenuItem key={name} onSelect={() => keeps.onScheme(value)}>
                                    <icons.Check className={value === keeps.scheme ? "" : "invisible"} />
                                    {t(`code.browser.schemes.${name}`)}
                                </ui.DropdownMenuItem>
                            ))}
                        </ui.DropdownMenuContent>
                    </ui.DropdownMenu>
                ) : null}
                <ui.Button
                    type="button"
                    size="icon-sm"
                    variant="ghost"
                    aria-pressed={actual}
                    aria-label={t("code.browser.actualSize")}
                    onClick={() => onActual(!actual)}
                >
                    <icons.Scan className="size-4 shrink-0" />
                </ui.Button>
                <ui.DropdownMenu>
                    <ui.DropdownMenuTrigger asChild>
                        <ui.Button
                            type="button"
                            size="icon-sm"
                            variant="ghost"
                            aria-label={t("code.browser.history")}
                        >
                            <icons.History className="size-4 shrink-0" />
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
                                <icons.Trash2 />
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
                    <icons.Keyboard className="size-4 shrink-0" />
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
