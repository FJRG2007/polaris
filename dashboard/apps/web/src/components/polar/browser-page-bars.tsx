"use client";

/** What the session browser's page puts in front of the person: its tabs, its
 *  dialogs, a file field waiting, its downloads and the find bar. */

import { useState } from "react";
import * as ui from "@polaris/ui";
import { TOUCH_TARGET } from "@/components/use-phone";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { ChevronDown, ChevronUp, Download, Plus, X } from "lucide-react";
import type { BrowserState } from "@/lib/agents/session-browser-protocol";

const ICON_BUTTON =
    "flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:text-foreground disabled:opacity-50 [@media(pointer:coarse)]:size-11";

export function BrowserTabs({
    tabs,
    disabled,
    full,
    onNew,
    onSelect,
    onClose
}: {
    tabs: NonNullable<BrowserState["tabs"]>;
    disabled: boolean;
    full: boolean;
    onNew: () => void;
    onSelect: (id: string) => void;
    onClose: (id: string) => void;
}) {
    const t = useTranslations("polar");
    return (
        <div
            role="tablist"
            aria-label={t("code.browser.tabs")}
            className="flex min-w-0 items-center gap-1 overflow-x-auto overscroll-contain"
        >
            {tabs.map((tab) => {
                const name = tab.title || (tab.url === "about:blank" ? "" : tab.url);
                return (
                    <span
                        key={tab.id}
                        className={`inline-flex max-w-48 shrink-0 items-center gap-1 rounded-md px-2 py-1 text-xs ${tab.active ? "bg-muted text-foreground" : "text-muted-foreground hover:bg-muted"}`}
                    >
                        <button
                            type="button"
                            role="tab"
                            aria-selected={tab.active}
                            disabled={disabled}
                            className={`min-w-0 truncate ${TOUCH_TARGET}`}
                            onClick={() => onSelect(tab.id)}
                        >
                            {name || t("code.browser.newTab")}
                        </button>
                        <button
                            type="button"
                            className={ICON_BUTTON}
                            disabled={disabled}
                            aria-label={t("code.browser.closeTab")}
                            onClick={() => onClose(tab.id)}
                        >
                            <X className="size-3.5" aria-hidden />
                        </button>
                    </span>
                );
            })}
            <button
                type="button"
                className={ICON_BUTTON}
                disabled={disabled || full}
                aria-label={t("code.browser.openTab")}
                onClick={onNew}
            >
                <Plus className="size-4" aria-hidden />
            </button>
        </div>
    );
}

/** What each question from the page says, and on its two buttons. */
const ANSWERS = {
    beforeunload: ["leaveQuestion", "stay", "leave"],
    signin: ["signInQuestion", "dismissDialog", "signIn"],
    certificate: ["certificateQuestion", "certificateBack", "certificateGo"]
} as const;

/** A page's alert, confirm or prompt, a site's sign-in or a certificate not
 *  trusted, answered here instead of by the page. */
export function BrowserDialogBar({
    dialog,
    onAnswer
}: {
    dialog: NonNullable<BrowserState["dialog"]>;
    /** `text` is the answer, or the password beside `user`. */
    onAnswer: (accept: boolean, text: string, user?: string) => void;
}) {
    const t = useTranslations("polar");
    const [text, setText] = useState(dialog.prompt);
    const [user, setUser] = useState("");
    const signingIn = dialog.type === "signin";
    const asks = ANSWERS[dialog.type as keyof typeof ANSWERS];
    return (
        <form
            role="alertdialog"
            aria-label={t("code.browser.dialog")}
            className="flex min-w-0 flex-wrap items-center gap-2 rounded-md border bg-card p-2 text-sm"
            onSubmit={(event) => {
                event.preventDefault();
                if (signingIn && !user) return;
                onAnswer(true, text, signingIn ? user : undefined);
            }}
        >
            <p className="max-h-24 min-w-0 flex-1 basis-48 overflow-y-auto overscroll-contain break-words">
                {asks ? t(`code.browser.${asks[0]}`, { site: dialog.message }) : dialog.message}
            </p>
            {signingIn ? (
                <>
                    <ui.Input
                        autoFocus
                        autoComplete="off"
                        className="min-w-0 flex-1 basis-40"
                        aria-label={t("code.browser.signInUser")}
                        placeholder={t("code.browser.signInUser")}
                        maxLength={500}
                        value={user}
                        onChange={(event) => setUser(event.target.value)}
                    />
                    <ui.Input
                        type="password"
                        autoComplete="off"
                        className="min-w-0 flex-1 basis-40"
                        aria-label={t("code.browser.signInPassword")}
                        placeholder={t("code.browser.signInPassword")}
                        maxLength={2000}
                        value={text}
                        onChange={(event) => setText(event.target.value)}
                    />
                </>
            ) : null}
            {dialog.type === "prompt" ? (
                <ui.Input
                    className="min-w-0 flex-1 basis-40"
                    aria-label={t("code.browser.dialogAnswer")}
                    maxLength={2000}
                    value={text}
                    onChange={(event) => setText(event.target.value)}
                />
            ) : null}
            {dialog.type === "alert" ? null : (
                <ui.Button type="button" size="sm" variant="outline" onClick={() => onAnswer(false, "")}>
                    {t(`code.browser.${asks ? asks[1] : "dismissDialog"}`)}
                </ui.Button>
            )}
            <ui.Button
                type="submit"
                size="sm"
                variant={dialog.type === "certificate" ? "outline" : undefined}
                aria-disabled={signingIn && !user ? true : undefined}
            >
                {t(`code.browser.${asks ? asks[2] : "acceptDialog"}`)}
            </ui.Button>
        </form>
    );
}

export function BrowserDownloads({
    downloads,
    href
}: {
    downloads: NonNullable<BrowserState["downloads"]>;
    href: (id: string) => string;
}) {
    const t = useTranslations("polar");
    if (downloads.length === 0) return null;
    return (
        <ul
            aria-label={t("code.browser.downloads")}
            className="flex max-h-24 min-w-0 flex-col gap-1 overflow-y-auto overscroll-contain text-xs"
        >
            {downloads.map((file) => (
                <li key={file.id} className="flex min-w-0 items-center gap-2">
                    <Download className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                    <span className="min-w-0 flex-1 truncate" title={file.name}>
                        {file.name}
                    </span>
                    {file.status === "completed" ? (
                        <a
                            className={`shrink-0 underline ${TOUCH_TARGET}`}
                            href={href(file.id)}
                            download={file.name}
                        >
                            {t("code.browser.save")}
                        </a>
                    ) : (
                        <span className="shrink-0 text-muted-foreground">
                            {file.status === "canceled"
                                ? t("code.browser.downloadFailed")
                                : file.total > 0
                                  ? `${Math.min(99, Math.round((file.received / file.total) * 100))}%`
                                  : t("code.browser.downloading")}
                        </span>
                    )}
                </li>
            ))}
        </ul>
    );
}

export function BrowserFindBar({
    found,
    disabled,
    onFind,
    onClose
}: {
    /** Matches of the last search, or null before one. */
    found: number | null;
    disabled: boolean;
    onFind: (text: string, back: boolean) => void;
    onClose: () => void;
}) {
    const t = useTranslations("polar");
    const [text, setText] = useState("");
    const find = (back: boolean) => {
        if (text) onFind(text, back);
    };
    return (
        <form
            role="search"
            className="flex min-w-0 items-center gap-1"
            onSubmit={(event) => {
                event.preventDefault();
                find(false);
            }}
            onKeyDown={(event) => {
                if (event.key === "Escape") {
                    event.stopPropagation();
                    onClose();
                }
                if (event.key === "Enter" && event.shiftKey) {
                    event.preventDefault();
                    find(true);
                }
            }}
        >
            <ui.Input
                autoFocus
                className="min-w-0 flex-1"
                value={text}
                maxLength={200}
                disabled={disabled}
                aria-label={t("code.browser.find")}
                placeholder={t("code.browser.find")}
                onChange={(event) => setText(event.target.value)}
            />
            <span role="status" className="shrink-0 text-xs text-muted-foreground">
                {found === null ? "" : t("code.browser.matches", { count: found })}
            </span>
            <button
                type="button"
                className={ICON_BUTTON}
                disabled={disabled}
                aria-label={t("code.browser.findPrevious")}
                onClick={() => find(true)}
            >
                <ChevronUp className="size-4" aria-hidden />
            </button>
            <button
                type="submit"
                className={ICON_BUTTON}
                disabled={disabled}
                aria-label={t("code.browser.findNext")}
            >
                <ChevronDown className="size-4" aria-hidden />
            </button>
            <button
                type="button"
                className={ICON_BUTTON}
                aria-label={t("code.browser.findClose")}
                onClick={onClose}
            >
                <X className="size-4" aria-hidden />
            </button>
        </form>
    );
}
