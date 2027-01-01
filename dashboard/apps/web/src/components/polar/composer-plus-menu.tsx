"use client";

/**
 * The "+" at the start of Polar's composer, laid out as Claude's is: add files
 * or photos (Ctrl+U), whose picker takes a whole folder too - one entry, as
 * ChatGPT's "Add photos & files" is - the slash commands, and a submenu for
 * what extends Polar - connectors, skills and tools - that counts the
 * connections waiting on the reader. One menu instead of a row of loose buttons, so Chat
 * and Code offer the same things in the same place.
 */

import Link from "next/link";
import { cn } from "@polaris/ui";
import { POLAR_SETTINGS_PATH } from "@/lib/polar/settings-path";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { needsAttention } from "@/lib/polar/connectors/directory";
import { useChooseFiles } from "@/components/file-picker/use-choose-files";
import { PhotoDialog, SnapshotItems } from "@/components/polar/composer-snapshot";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import type { OverflowItem } from "@/components/polar/composer-overflow";
import { ranked } from "@/lib/polar/menu/rank";
import { connectorServer } from "@/lib/polar/tool-servers";
import type { ConversationServers } from "@/components/polar/menu/menu-store";
import {
    Clapperboard,
    Image as ImageIcon,
    Paperclip,
    Plug,
    Plus,
    Sparkles,
    SquareSlash,
    ToggleLeft,
    ToggleRight,
    Wrench,
    Monitor
} from "lucide-react";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuSub,
    DropdownMenuSubContent,
    DropdownMenuSubTrigger,
    DropdownMenuTrigger,
    Input,
    Skeleton
} from "@polaris/ui";
import { PromptInputButton } from "@/components/polar/elements/prompt-input";

/** Files this composer takes, or why it takes none. */
export type PlusMenuAttach =
    | { readonly refusal: string }
    | {
          readonly accept: readonly string[];
          readonly disabled: boolean;
          readonly onFiles: (files: File[]) => void;
          readonly onFailed: (message: string) => void;
      };

/** A view of the session the menu opens, as Claude Code's "+" opens its panes. */
export interface PlusMenuView {
    readonly id: string;
    readonly label: string;
    readonly icon: ReactNode;
    readonly onSelect: () => void;
}

/** Whether the shortcut is Ctrl+U (or Cmd+U on a Mac), and nothing else held. */
export function isAttachShortcut(event: {
    key: string;
    ctrlKey: boolean;
    metaKey: boolean;
    shiftKey: boolean;
    altKey: boolean;
}): boolean {
    return (
        (event.ctrlKey || event.metaKey) &&
        !event.shiftKey &&
        !event.altKey &&
        event.key.toLowerCase() === "u"
    );
}

interface MenuConnector {
    readonly id: string;
    readonly name: string;
    readonly enabled: boolean;
    readonly status: string;
}

/** The reader's connectors, read each time the menu opens: how many wait on
 *  them, and the rows the switches are drawn from. */
function useConnectors(open: boolean) {
    const [state, setState] = useState<{
        rows: MenuConnector[] | null;
        attention: number | null;
        failed: boolean;
    }>({ rows: null, attention: null, failed: false });
    useEffect(() => {
        if (!open) return;
        const controller = new AbortController();
        const failed = () => {
            if (!controller.signal.aborted) setState((now) => ({ ...now, failed: true }));
        };
        fetch("/api/polar/connectors", { signal: controller.signal })
            .then((response) => (response.ok ? response.json() : null))
            .then((data: unknown) => {
                const rows = (data as { connectors?: unknown } | null)?.connectors;
                if (!Array.isArray(rows)) return failed();
                const found = rows.filter(
                    (row): row is MenuConnector & Parameters<typeof needsAttention>[0] =>
                        typeof row === "object" && row !== null
                );
                setState({
                    rows: found,
                    attention: found.filter((row) => needsAttention(row)).length,
                    failed: false
                });
            })
            .catch(failed);
        return () => controller.abort();
    }, [open]);
    return state;
}

/** This conversation's connector switches, with a search over them. */
function ConnectorSwitches({
    rows,
    failed,
    servers
}: {
    rows: readonly MenuConnector[] | null;
    failed: boolean;
    servers: ConversationServers;
}) {
    const t = useTranslations("polar");
    const [query, setQuery] = useState("");
    if (!rows) {
        return failed ? (
            <p className="px-2 py-1 text-xs text-muted-foreground">{t("menu.failed")}</p>
        ) : (
            <div className="space-y-2 px-2 py-2">
                <Skeleton className="h-3 w-2/3" />
                <Skeleton className="h-3 w-1/2" />
            </div>
        );
    }
    if (rows.length === 0) {
        return <p className="px-2 py-1 text-xs text-muted-foreground">{t("menu.noServers")}</p>;
    }
    const shown = ranked(rows, (row) => row.name, query.trim());
    return (
        <>
            <div className="px-1 pb-1">
                <Input
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    placeholder={t("menu.search")}
                    aria-label={t("menu.search")}
                    // The menu's own type-to-jump would take the letters.
                    onKeyDown={(event) => {
                        if (event.key !== "Escape" && event.key !== "ArrowDown") {
                            event.stopPropagation();
                        }
                    }}
                />
            </div>
            <div className="max-h-56 overflow-y-auto overscroll-contain">
                {shown.map((row) => {
                    const server = connectorServer(row.name);
                    const on = row.enabled && servers.isOn(server, true);
                    return (
                        <DropdownMenuItem
                            key={row.id}
                            role="menuitemcheckbox"
                            aria-checked={on}
                            disabled={!row.enabled}
                            title={row.enabled ? row.name : t("menu.server.offEverywhere")}
                            onSelect={(event) => {
                                event.preventDefault();
                                servers.set(server, !on);
                            }}
                        >
                            {on ? <ToggleRight className="text-primary" /> : <ToggleLeft />}
                            <span className="min-w-0 truncate">{row.name}</span>
                            <Trailing
                                className={
                                    row.status === "sign_in" ? "text-warning-ink" : undefined
                                }
                            >
                                {row.status === "sign_in"
                                    ? t("menu.server.signIn")
                                    : on
                                      ? t("menu.server.on")
                                      : t("menu.server.off")}
                            </Trailing>
                        </DropdownMenuItem>
                    );
                })}
                {shown.length === 0 ? (
                    <p className="px-2 py-1 text-xs text-muted-foreground">{t("menu.nothing")}</p>
                ) : null}
            </div>
        </>
    );
}

function Trailing({ children, className }: { children: ReactNode; className?: string }) {
    return (
        <span className={cn("ms-auto shrink-0 ps-4 text-xs text-muted-foreground", className)}>
            {children}
        </span>
    );
}

export function ComposerPlusMenu({
    attach,
    attachId,
    slashable,
    onSlash,
    disabled = false,
    views = [],
    registerOpenFiles,
    servers,
    onMake,
    onComputer,
    overflow = []
}: {
    attach: PlusMenuAttach;
    /** The id the hidden attach button sits under, for a command that presses it. */
    attachId?: string;
    /** Whether the box is empty, so a "/" can open the commands without
     *  replacing a draft. */
    slashable: boolean;
    onSlash: () => void;
    disabled?: boolean;
    /** The session's panes - files, preview, terminal - for a Code session. */
    views?: readonly PlusMenuView[];
    /** Hands the composer the file picker, for Ctrl+U. */
    registerOpenFiles?: (open: (() => void) | null) => void;
    /** This conversation's connector switches; absent where connectors are
     *  not what answers, as in a Code session. */
    servers?: ConversationServers;
    /** Make a picture or a video with the next message; Chat only. */
    onMake?: (kind: "image" | "video") => void;
    /** Aim the next message at the person's computer. */
    onComputer?: () => void;
    /** Controls a phone's row has no room for; drawn here on a narrow screen. */
    overflow?: readonly OverflowItem[];
}) {
    const t = useTranslations("polar");
    const [open, setOpen] = useState(false);
    const [choose, chooser] = useChooseFiles();
    const { rows, attention, failed } = useConnectors(open);
    const takes = "accept" in attach && !attach.disabled;
    const [photo, setPhoto] = useState(false);
    const pictures = takes && attach.accept.some((type) => type.startsWith("image/"));

    const openFiles = useCallback(async () => {
        if (!("accept" in attach) || attach.disabled) return;
        const files = await choose({
            accept: attach.accept.join(","),
            multiple: true,
            folders: true,
            title: t("plus.files"),
            onFailed: attach.onFailed
        });
        if (files.length > 0) attach.onFiles(files);
    }, [attach, choose, t]);

    useEffect(() => {
        registerOpenFiles?.(takes ? () => void openFiles() : null);
        return () => registerOpenFiles?.(null);
    }, [registerOpenFiles, openFiles, takes]);

    const refusal = "refusal" in attach ? attach.refusal : null;
    const settings = (section: string) => `${POLAR_SETTINGS_PATH}/${section}`;

    return (
        <>
            {chooser}
            <span id={attachId} className="contents">
                {/* What `/file` presses: the picker itself, not the menu. */}
                <button
                    type="button"
                    hidden
                    data-polar-attach
                    tabIndex={-1}
                    onClick={() => void openFiles()}
                />
            </span>
            <DropdownMenu open={open} onOpenChange={setOpen}>
                <DropdownMenuTrigger asChild disabled={disabled}>
                    <PromptInputButton label={t("plus.open")} className="rounded-full">
                        <Plus />
                    </PromptInputButton>
                </DropdownMenuTrigger>
                <DropdownMenuContent
                    side="top"
                    align="start"
                    className="w-72 max-w-[calc(100vw-2rem)]"
                >
                    <DropdownMenuItem
                        disabled={!takes}
                        onSelect={() => void openFiles()}
                        title={refusal ?? undefined}
                    >
                        <Paperclip />
                        <span className="min-w-0 truncate">{t("plus.files")}</span>
                        <Trailing>{refusal ? null : t("plus.filesKey")}</Trailing>
                    </DropdownMenuItem>
                    {refusal ? (
                        <p className="px-2 pb-1 text-xs text-muted-foreground">{refusal}</p>
                    ) : null}
                    {pictures ? (
                        <SnapshotItems
                            onPhoto={() => setPhoto(true)}
                            onFiles={attach.onFiles}
                            onFailed={attach.onFailed}
                        />
                    ) : null}
                    {onMake ? (
                        <>
                            <DropdownMenuItem onSelect={() => onMake("image")}>
                                <ImageIcon />
                                <span className="min-w-0 truncate">{t("media.makeImage")}</span>
                            </DropdownMenuItem>
                            <DropdownMenuItem onSelect={() => onMake("video")}>
                                <Clapperboard />
                                <span className="min-w-0 truncate">{t("media.makeVideo")}</span>
                            </DropdownMenuItem>
                        </>
                    ) : null}
                    {onComputer ? (
                        <DropdownMenuItem onSelect={onComputer}>
                            <Monitor />
                            <span className="min-w-0 truncate">{t("computer.card.menu")}</span>
                        </DropdownMenuItem>
                    ) : null}
                    <DropdownMenuItem
                        disabled={!slashable}
                        onSelect={onSlash}
                        title={slashable ? undefined : t("plus.slashBusy")}
                    >
                        <SquareSlash />
                        <span className="min-w-0 truncate">{t("plus.slash")}</span>
                        <Trailing>{slashable ? "/" : t("plus.slashBusy")}</Trailing>
                    </DropdownMenuItem>
                    <DropdownMenuSub>
                        <DropdownMenuSubTrigger>
                            <Plug />
                            <span className="min-w-0 truncate">{t("plus.plugins")}</span>
                            {attention ? (
                                <Trailing className="text-warning-ink">
                                    {t("plus.attention", { count: attention })}
                                </Trailing>
                            ) : null}
                        </DropdownMenuSubTrigger>
                        <DropdownMenuSubContent className="w-64 max-w-[calc(100vw-2rem)]">
                            {servers ? (
                                <>
                                    <ConnectorSwitches
                                        rows={rows}
                                        failed={failed}
                                        servers={servers}
                                    />
                                    <DropdownMenuSeparator />
                                </>
                            ) : null}
                            <DropdownMenuItem asChild>
                                <Link href={settings("connectors")}>
                                    <Plug />
                                    <span className="min-w-0 truncate">{t("plus.connectors")}</span>
                                    {attention ? (
                                        <Trailing className="text-warning-ink">
                                            {t("plus.attention", { count: attention })}
                                        </Trailing>
                                    ) : null}
                                </Link>
                            </DropdownMenuItem>
                            <DropdownMenuItem asChild>
                                <Link href={settings("skills")}>
                                    <Sparkles />
                                    <span className="min-w-0 truncate">{t("plus.skills")}</span>
                                </Link>
                            </DropdownMenuItem>
                            <DropdownMenuItem asChild>
                                <Link href={settings("tools")}>
                                    <Wrench />
                                    <span className="min-w-0 truncate">{t("plus.tools")}</span>
                                </Link>
                            </DropdownMenuItem>
                        </DropdownMenuSubContent>
                    </DropdownMenuSub>
                    {overflow.length > 0 ? <DropdownMenuSeparator className="sm:hidden" /> : null}
                    {overflow.map(({ id, label, Icon, disabled: off, onSelect }) => (
                        <DropdownMenuItem
                            key={id}
                            disabled={off}
                            onSelect={onSelect}
                            className="sm:hidden"
                        >
                            <Icon />
                            <span className="min-w-0 truncate">{label}</span>
                        </DropdownMenuItem>
                    ))}
                    {views.length > 0 ? <DropdownMenuSeparator /> : null}
                    {views.map((view) => (
                        <DropdownMenuItem key={view.id} onSelect={view.onSelect}>
                            {view.icon}
                            <span className="min-w-0 truncate">{view.label}</span>
                        </DropdownMenuItem>
                    ))}
                </DropdownMenuContent>
            </DropdownMenu>
            {pictures ? (
                <PhotoDialog open={photo} onOpenChange={setPhoto} onFiles={attach.onFiles} />
            ) : null}
        </>
    );
}
