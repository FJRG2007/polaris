"use client";

/**
 * Every server Polaris manages: the box it runs on - always listed first and never
 * removable - plus the SSH hosts registered for Containers (Docker) and Drive
 * (SFTP). Each row carries where the server lives, because that decides how a
 * domain is pointed at it; a server Polaris could not classify is flagged so the
 * operator answers before exposing anything. Delete uses an inline two-step
 * confirm (no native dialog).
 *
 * Whether a server is answering is not part of the page render. It is a TCP
 * handshake per server, so it is polled from the client and folded in as it
 * arrives - the table is on screen either way, and the local machine's own name
 * comes back on the same poll. Once it says a server is down, the actions that
 * need the machine - a shell, its files - are disabled rather than left to open
 * and time out.
 */

import { MAXIMIZED_DIALOG, useTerminalLayout } from "@/lib/use-terminal-layout";
import Link from "next/link";
import { HostDialog } from "./host-dialog";
import { listedRowId } from "@/components/already-listed";
import { useRouter } from "next/navigation";
import { runAction } from "@/lib/run-action";
import { machineHref } from "@/lib/machines/machine-links";
import { renameServerAction } from "./actions";
import { useFindServer } from "./use-find-server";
import { dropServerOptions } from "@/components/server-picker";
import { useEffect, useRef, useState } from "react";
import { QuickEnroll } from "./quick-enroll";
import { ServerGroups } from "./server-groups";
import { ENVIRONMENT_META, environmentWords } from "./environment-meta";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { useDisplayFormat } from "@/components/display-format";
import { ServerTerminals } from "./server-terminals";
import { RemoveServerDialog } from "./remove-server-dialog";
import { useLiveResource } from "@/components/use-live-resource";
import type { RemoveServerResult } from "@/lib/server-removal-service";
import type { ServerRow, ServerStatus, ServerStatusPayload } from "./types";
import { EnvironmentDialog, type EnvironmentTarget } from "./environment-dialog";
import {
    Copy,
    FolderOpen,
    House,
    MapPin,
    Pencil,
    Server,
    Settings2,
    SquareTerminal,
    Trash2,
    TriangleAlert
} from "lucide-react";
import {
    Badge,
    Button,
    cn,
    ContextMenu,
    ContextMenuContent,
    ContextMenuItem,
    ContextMenuLabel,
    ContextMenuSeparator,
    ContextMenuTrigger,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    Input,
    keepFocusOnClose,
    useDeferredFocus,
    ShortcutHint,
    shortcutPressed,
    rowClickIntent,
    TagList,
    removingRow
} from "@polaris/ui";
import { writeClipboardText } from "@polaris/ui/clipboard";

/** How often reachability is re-checked. A server going down is worth noticing
 *  while the page is open, and each pass is one short-lived socket per server. */
const STATUS_POLL_MS = 30_000;

export function ServersView({
    servers,
    machineName
}: {
    servers: ServerRow[];
    /** What the box calls itself, resolved on the server so the row is complete
     *  on the first paint. The live payload replaces it if the container engine
     *  reports something else. */
    machineName: string;
}) {
    const t = useTranslations("servers");
    const router = useRouter();
    const [removing, setRemoving] = useState<{ id: string; name: string } | null>(null);
    const [outcome, setOutcome] = useState<RemoveServerResult | null>(null);
    const [target, setTarget] = useState<EnvironmentTarget | null>(null);
    const [shell, setShell] = useState<ServerRow | null>(null);
    const [leavingId, setLeavingId] = useState<string | null>(null);
    const [enrollLocal, setEnrollLocal] = useState(false);
    /** The row somebody clicked, which the keys act on when nothing is hovered. */
    const [selected, setSelected] = useState<string | null>(null);
    /** The row under the pointer, which the keys act on first - the way a file
     *  manager answers F2 over the thing being pointed at. */
    const hovered = useRef<string | null>(null);
    const [renaming, setRenaming] = useState<string | null>(null);
    /** Names already saved here, shown before the page has been read again. */
    const [renamed, setRenamed] = useState<Record<string, string>>({});
    const [renameError, setRenameError] = useState<string | null>(null);

    const { data: live, refresh: probeAgain } = useLiveResource<ServerStatusPayload>({
        url: "/api/servers/status",
        cacheKey: "servers.status",
        intervalMs: STATUS_POLL_MS,
        select: (body) => body as ServerStatusPayload
    });
    // A new address is asked about at once, not at the next poll.
    const addresses = servers.map((server) => server.address).join();
    useEffect(() => probeAgain(), [addresses, probeAgain]);
    const statusOf = (id: string): ServerStatus | null =>
        live?.servers.find((entry) => entry.id === id) ?? null;

    const unset = servers.filter((server) => server.environment === "unknown");
    const remotes = servers.filter((server) => server.kind === "host");

    const nameOf = (server: ServerRow): string => renamed[server.id] ?? server.name;

    function openRow(event: MouseEvent, id: string): void {
        const href = `/apps/servers/${id}`;
        const intent = rowClickIntent({
            target: event.target instanceof Element ? event.target : null,
            button: event.button,
            metaKey: event.metaKey,
            ctrlKey: event.ctrlKey,
            shiftKey: event.shiftKey,
            selection: window.getSelection()?.toString() ?? ""
        });
        if (intent === "open") router.push(href);
        else if (intent === "new-tab") window.open(href, "_blank", "noopener");
    }

    // F2 renames and Delete asks to remove, on the row pointed at or else the one
    // selected. Listened for on the document, so pointing is enough - but never
    // while somebody is typing, or while a dialog is in front of the table.
    useEffect(() => {
        function onKeyDown(event: KeyboardEvent): void {
            if (event.defaultPrevented) return;
            const rename = shortcutPressed(event, "general.rename");
            if (!rename && !shortcutPressed(event, "general.delete")) return;
            const target = event.target as HTMLElement | null;
            if (
                target?.closest(
                    "input, textarea, select, [contenteditable='true'], [role='dialog']"
                )
            ) {
                return;
            }
            const row = servers.find((server) => server.id === (hovered.current ?? selected));
            if (!row) return;
            if (rename) {
                event.preventDefault();
                setRenameError(null);
                setRenaming(row.id);
            } else if (row.hostId) {
                event.preventDefault();
                setRemoving({ id: row.hostId, name: nameOf(row) });
            }
        }
        document.addEventListener("keydown", onKeyDown);
        return () => document.removeEventListener("keydown", onKeyDown);
    });

    /**
     * Save a name typed into a row. Shown at once and put back if the server
     * refuses it. A registered server has to be called something; the local box
     * cleared goes back to what the machine calls itself.
     */
    async function rename(server: ServerRow, value: string): Promise<void> {
        setRenaming(null);
        const clean = value.trim();
        const local = server.kind === "local";
        if (clean === nameOf(server) || (!local && clean.length === 0)) return;
        const before = renamed[server.id];
        setRenamed((current) => ({
            ...current,
            [server.id]: clean || (live?.machineName ?? machineName)
        }));
        setRenameError(null);
        const result = await runAction(
            () => renameServerAction({ hostId: local ? null : server.id, name: clean }),
            setRenameError
        );
        if (!result || result.error) {
            setRenamed((current) => {
                const next = { ...current };
                if (before === undefined) delete next[server.id];
                else next[server.id] = before;
                return next;
            });
            if (result?.error) setRenameError(result.error);
            return;
        }
        dropServerOptions();
        router.refresh();
    }

    function askEnvironment(server: ServerRow) {
        setTarget({
            hostId: server.kind === "host" ? server.id : null,
            name: server.name,
            current: server.environment,
            wildcardDomain: server.wildcardDomain,
            suggested: server.suggested,
            confirmed: server.confirmed
        });
    }

    return (
        <div className="flex flex-col gap-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-sm font-medium text-muted-foreground">{t("list.heading")}</h2>
                <HostDialog servers={servers} />
            </div>

            {/* What the removal could not finish on the machine itself. The row is
                already gone by now, so there is nowhere else for this to be said -
                and "the login is still authorized over there" is exactly the kind
                of thing that must not be swallowed. */}
            {outcome ? (
                <RemovalOutcome result={outcome} onDismiss={() => setOutcome(null)} />
            ) : null}

            {unset.length > 0 ? (
                <p className="flex items-start gap-2 rounded-md border border-warning-edge bg-warning-soft px-3 py-2 text-xs text-muted-foreground">
                    <TriangleAlert className="mt-0.5 size-3.5 shrink-0 text-warning" />
                    <span>
                        {t.rich("list.unset", {
                            count: unset.length,
                            name: unset[0]!.name,
                            b: (chunks) => (
                                <b key="name" className="font-medium text-foreground">
                                    {chunks}
                                </b>
                            )
                        })}
                    </span>
                </p>
            ) : null}

            {renameError ? (
                <p role="alert" className="text-xs text-danger">
                    {renameError}
                </p>
            ) : null}

            <div className="overflow-x-auto rounded-lg border border-border">
                {/* Six columns of address, status and auth do not compress into a phone,
                    so the table keeps its width and the wrapper scrolls instead. */}
                <table className="w-full min-w-[46rem] text-sm">
                    <thead className="bg-surface/60 text-start text-xs text-muted-foreground">
                        <tr>
                            <th className="px-3 py-2 font-medium">{t("list.columns.server")}</th>
                            <th className="px-3 py-2 font-medium">{t("list.columns.address")}</th>
                            <th className="px-3 py-2 font-medium">{t("list.columns.answering")}</th>
                            <th className="px-3 py-2 font-medium">{t("list.columns.location")}</th>
                            <th className="px-3 py-2 font-medium">{t("list.columns.auth")}</th>
                            <th className="px-3 py-2" />
                        </tr>
                    </thead>
                    <tbody>
                        {servers.map((server) => {
                            const status = statusOf(server.id);
                            // Only a machine that answered the probe with a
                            // refusal or a timeout is treated as down; one that
                            // has not been probed yet keeps its actions.
                            const down = status?.state === "down";
                            const name = nameOf(server);
                            const address = `${server.address}${server.port ? `:${server.port}` : ""}`;
                            return (
                                <ContextMenu
                                    key={server.id}
                                    onOpenChange={(open) => {
                                        if (open) setSelected(server.id);
                                    }}
                                >
                                    <ContextMenuTrigger asChild>
                                        <tr
                                            id={listedRowId("server", server.id)}
                                            aria-selected={selected === server.id}
                                            tabIndex={0}
                                            onPointerEnter={() => {
                                                hovered.current = server.id;
                                            }}
                                            onPointerLeave={() => {
                                                if (hovered.current === server.id)
                                                    hovered.current = null;
                                            }}
                                            onFocus={() => setSelected(server.id)}
                                            // The whole row opens the server, as a game
                                            // server's row does - not only its name,
                                            // which stays the link a keyboard reaches.
                                            // Its own buttons and menus keep their clicks.
                                            onClick={(event) => {
                                                setSelected(server.id);
                                                if (renaming !== server.id)
                                                    openRow(event.nativeEvent, server.id);
                                            }}
                                            onAuxClick={(event) => {
                                                if (renaming !== server.id)
                                                    openRow(event.nativeEvent, server.id);
                                            }}
                                            onKeyDown={(event) => {
                                                if (
                                                    event.key === "Enter" &&
                                                    event.target === event.currentTarget
                                                ) {
                                                    event.preventDefault();
                                                    router.push(`/apps/servers/${server.id}`);
                                                }
                                            }}
                                            inert={leavingId === server.id || undefined}
                                            className={cn(
                                                "cursor-pointer border-t border-border outline-none hover:bg-card-hover focus-visible:bg-card-hover",
                                                selected === server.id && "bg-muted",
                                                leavingId === server.id && removingRow
                                            )}
                                        >
                                            <td className="px-3 py-2">
                                                {renaming === server.id ? (
                                                    <RenameField
                                                        name={name}
                                                        placeholder={
                                                            server.kind === "local"
                                                                ? (live?.machineName ?? machineName)
                                                                : undefined
                                                        }
                                                        onDone={(value) =>
                                                            value === null
                                                                ? setRenaming(null)
                                                                : void rename(server, value)
                                                        }
                                                    />
                                                ) : (
                                                    <Link
                                                        href={`/apps/servers/${server.id}`}
                                                        aria-label={t("list.open", { name })}
                                                        title={t("list.rowHint")}
                                                        className="flex items-center gap-2 font-medium hover:underline"
                                                    >
                                                        <Server className="size-4 text-muted-foreground" />
                                                        {name}
                                                        {server.kind === "local" ? (
                                                            <Badge variant="primary">
                                                                {t("list.thisMachine")}
                                                            </Badge>
                                                        ) : null}
                                                    </Link>
                                                )}
                                                <span className="block text-xs text-muted-foreground">
                                                    {/* The hostname the server render
                                                already knew, replaced by what the
                                                engine reports if the two differ.
                                                There is nothing to wait for here,
                                                and a skeleton under the name of
                                                the machine it is about was a
                                                loading state for a fact that does
                                                not change. */}
                                                    {server.kind === "host"
                                                        ? server.detail
                                                        : (live?.machineName ?? machineName)}
                                                    {/* On this line rather than in a column of its own: the
                                                table already carries six, and a seventh is what makes
                                                it unreadable on a laptop. */}
                                                    {server.os ? (
                                                        <span className="ms-1.5 border-s border-border ps-1.5">
                                                            {server.os}
                                                        </span>
                                                    ) : null}
                                                </span>
                                            </td>
                                            <td className="px-3 py-2 text-muted-foreground">
                                                {address}
                                            </td>
                                            <td className="px-3 py-2">
                                                <StatusCell kind={server.kind} status={status} />
                                            </td>
                                            <td className="px-3 py-2">
                                                <EnvironmentCell
                                                    server={server}
                                                    onPick={() => askEnvironment(server)}
                                                />
                                            </td>
                                            <td className="px-3 py-2">
                                                <TagList>
                                                    {server.authMethod ? (
                                                        <Badge variant="neutral">
                                                            {server.authMethod}
                                                        </Badge>
                                                    ) : (
                                                        <span className="text-xs text-muted-foreground">
                                                            {t("list.local")}
                                                        </span>
                                                    )}
                                                    {/* Root is worth its own badge: it is the widest thing a
                                                server can have granted, and a server that has it should
                                                never be one anybody has to go and check. */}
                                                    {server.sudo ? (
                                                        <Badge variant="warning">
                                                            {t("list.root")}
                                                        </Badge>
                                                    ) : null}
                                                </TagList>
                                            </td>
                                            <td className="px-3 py-2">
                                                <div className="flex flex-nowrap justify-end gap-1">
                                                    {server.hostId ? (
                                                        // A shell and its files both need the
                                                        // machine to answer, so neither is
                                                        // offered while it does not - the
                                                        // alternative is a button that opens a
                                                        // panel to watch it time out.
                                                        <>
                                                            <Button
                                                                size="icon"
                                                                variant="ghost"
                                                                disabled={down}
                                                                aria-label={t("list.shellOn", {
                                                                    name: server.name
                                                                })}
                                                                title={
                                                                    down
                                                                        ? t("list.notAnsweringSsh")
                                                                        : t("list.shell")
                                                                }
                                                                onClick={() => setShell(server)}
                                                            >
                                                                <SquareTerminal className="size-4" />
                                                            </Button>
                                                            {down ? (
                                                                <Button
                                                                    size="icon"
                                                                    variant="ghost"
                                                                    disabled
                                                                    aria-label={t("list.filesOn", {
                                                                        name: server.name
                                                                    })}
                                                                    title={t(
                                                                        "list.notAnsweringSsh"
                                                                    )}
                                                                >
                                                                    <FolderOpen className="size-4" />
                                                                </Button>
                                                            ) : (
                                                                <Button
                                                                    size="icon"
                                                                    variant="ghost"
                                                                    asChild
                                                                >
                                                                    <Link
                                                                        href={`/drive?c=host:${server.hostId}`}
                                                                        aria-label={t(
                                                                            "list.filesOn",
                                                                            { name: server.name }
                                                                        )}
                                                                        title={t("list.files")}
                                                                    >
                                                                        <FolderOpen className="size-4" />
                                                                    </Link>
                                                                </Button>
                                                            )}
                                                        </>
                                                    ) : server.kind === "local" ? (
                                                        // Polaris reaches its own machine through the container
                                                        // engine only, so a shell there has to be granted the
                                                        // same way any other server grants one.
                                                        <Button
                                                            size="sm"
                                                            variant="secondary"
                                                            onClick={() => setEnrollLocal(true)}
                                                        >
                                                            <SquareTerminal className="size-3.5" />{" "}
                                                            {t("list.enable")}
                                                        </Button>
                                                    ) : null}
                                                    <Button size="icon" variant="ghost" asChild>
                                                        <Link
                                                            href={machineHref("server", server.id)}
                                                            aria-label={t("list.placesOn", {
                                                                name: server.name
                                                            })}
                                                            title={t("machines.openPlaces")}
                                                        >
                                                            <House className="size-4" />
                                                        </Link>
                                                    </Button>
                                                    <Button size="icon" variant="ghost" asChild>
                                                        <Link
                                                            href={`/apps/servers/${server.id}`}
                                                            aria-label={t("list.open", {
                                                                name: server.name
                                                            })}
                                                            title={t("list.detailsHint")}
                                                        >
                                                            <Settings2 className="size-4" />
                                                        </Link>
                                                    </Button>
                                                    {/* The local machine is never removed - it is the box
                                                Polaris runs on - but the login it was reached by can
                                                be given back. The Host, not the row: the local row's
                                                own id is a placeholder. */}
                                                    {server.hostId ? (
                                                        <Button
                                                            size="icon"
                                                            variant="ghost"
                                                            aria-label={
                                                                server.kind === "local"
                                                                    ? t("list.stopReaching", {
                                                                          name: server.name
                                                                      })
                                                                    : t("list.removeNamed", {
                                                                          name: server.name
                                                                      })
                                                            }
                                                            title={
                                                                server.kind === "local"
                                                                    ? t("list.giveUpLogin")
                                                                    : t("list.remove")
                                                            }
                                                            onClick={() =>
                                                                setRemoving({
                                                                    id: server.hostId ?? server.id,
                                                                    name: server.name
                                                                })
                                                            }
                                                        >
                                                            <Trash2 className="size-4" />
                                                        </Button>
                                                    ) : null}
                                                </div>
                                            </td>
                                        </tr>
                                    </ContextMenuTrigger>
                                    {/* The rename field it can open would lose its focus to
                                    the row the moment the menu closed. */}
                                    <ContextMenuContent onCloseAutoFocus={keepFocusOnClose}>
                                        <ContextMenuLabel>{name}</ContextMenuLabel>
                                        <ContextMenuSeparator />
                                        <ContextMenuItem asChild>
                                            <Link href={`/apps/servers/${server.id}`}>
                                                <Settings2 className="size-4" />{" "}
                                                {t("list.openItem")}
                                            </Link>
                                        </ContextMenuItem>
                                        {server.hostId ? (
                                            <>
                                                <ContextMenuItem
                                                    disabled={down}
                                                    onSelect={() => setShell(server)}
                                                >
                                                    <SquareTerminal className="size-4" />{" "}
                                                    {t("list.shell")}
                                                    {down ? (
                                                        <span className="ms-auto ps-3 text-xs">
                                                            {t("list.notAnswering")}
                                                        </span>
                                                    ) : null}
                                                </ContextMenuItem>
                                                {down ? (
                                                    // A disabled item takes no pointer
                                                    // events, so it says why itself.
                                                    <ContextMenuItem disabled>
                                                        <FolderOpen className="size-4" />{" "}
                                                        {t("list.files")}
                                                        <span className="ms-auto ps-3 text-xs">
                                                            {t("list.notAnswering")}
                                                        </span>
                                                    </ContextMenuItem>
                                                ) : (
                                                    <ContextMenuItem asChild>
                                                        <Link
                                                            href={`/drive?c=host:${server.hostId}`}
                                                        >
                                                            <FolderOpen className="size-4" />{" "}
                                                            {t("list.files")}
                                                        </Link>
                                                    </ContextMenuItem>
                                                )}
                                            </>
                                        ) : server.kind === "local" ? (
                                            <ContextMenuItem onSelect={() => setEnrollLocal(true)}>
                                                <SquareTerminal className="size-4" />{" "}
                                                {t("list.enable")}
                                            </ContextMenuItem>
                                        ) : null}
                                        <ContextMenuSeparator />
                                        <ContextMenuItem
                                            onSelect={() => {
                                                setRenameError(null);
                                                setRenaming(server.id);
                                            }}
                                        >
                                            <Pencil className="size-4" /> {t("list.rename")}
                                            <ShortcutHint id="general.rename" />
                                        </ContextMenuItem>
                                        <ContextMenuItem
                                            onSelect={() => void writeClipboardText(address)}
                                        >
                                            <Copy className="size-4" /> {t("list.copyAddress")}
                                        </ContextMenuItem>
                                        <ContextMenuItem onSelect={() => askEnvironment(server)}>
                                            <MapPin className="size-4" /> {t("list.whereItLives")}
                                        </ContextMenuItem>
                                        {server.hostId ? (
                                            <>
                                                <ContextMenuSeparator />
                                                <ContextMenuItem
                                                    variant="danger"
                                                    onSelect={() =>
                                                        setRemoving({
                                                            id: server.hostId ?? server.id,
                                                            name
                                                        })
                                                    }
                                                >
                                                    <Trash2 className="size-4" />
                                                    {server.kind === "local"
                                                        ? t("list.giveUpLogin")
                                                        : t("list.remove")}
                                                    <ShortcutHint id="general.delete" />
                                                </ContextMenuItem>
                                            </>
                                        ) : null}
                                    </ContextMenuContent>
                                </ContextMenu>
                            );
                        })}
                    </tbody>
                </table>
            </div>

            {remotes.length === 0 ? (
                <p className="text-xs text-muted-foreground">{t("list.empty")}</p>
            ) : null}

            <EnvironmentDialog target={target} onClose={() => setTarget(null)} />
            <ShellDialog server={shell} onClose={() => setShell(null)} />
            <RemoveServerDialog
                server={removing}
                onBusy={setLeavingId}
                onClose={() => setRemoving(null)}
                onRemoved={(result) => {
                    setOutcome(result);
                    dropServerOptions();
                    router.refresh();
                }}
            />
            <Dialog open={enrollLocal} onOpenChange={setEnrollLocal}>
                <DialogContent className="max-w-lg">
                    <DialogHeader>
                        <DialogTitle>{t("list.reachTitle")}</DialogTitle>
                        <DialogDescription>{t("list.reachBody")}</DialogDescription>
                    </DialogHeader>
                    <QuickEnroll kind="local" onDone={() => setEnrollLocal(false)} />
                </DialogContent>
            </Dialog>

            {/* Below the table, because a group is something you reach for once the
                machines exist - and it is the firewall that consumes it, not this
                screen. */}
            <ServerGroups servers={servers} />
        </div>
    );
}

/** How the removal went, once the server itself is off the list: what moved, and
 *  anything Polaris could not finish on the machine and the operator now owns. */
function RemovalOutcome({
    result,
    onDismiss
}: {
    result: RemoveServerResult;
    onDismiss: () => void;
}) {
    const t = useTranslations("servers");
    const moved = result.moved ?? [];
    const warnings = result.warnings ?? [];
    if (moved.length === 0 && warnings.length === 0) return null;
    return (
        <div
            className={`flex flex-col gap-1.5 rounded-md border px-3 py-2 text-xs ${
                warnings.length > 0
                    ? "border-warning-edge bg-warning-soft"
                    : "border-border bg-surface/60"
            }`}
        >
            <div className="flex items-start justify-between gap-2">
                <p className="text-muted-foreground">
                    {moved.length > 0
                        ? t("list.moved", { names: moved.join(", ") })
                        : t("list.removed")}
                </p>
                <Button size="sm" variant="ghost" onClick={onDismiss}>
                    {t("list.dismiss")}
                </Button>
            </div>
            {warnings.map((warning) => (
                <p key={warning} className="flex items-start gap-2 text-foreground/80">
                    <TriangleAlert className="mt-0.5 size-3.5 shrink-0 text-warning" />
                    {warning}
                </p>
            ))}
        </div>
    );
}

/**
 * A server's name, being typed. Enter or leaving the field saves, Escape puts it
 * back. Keys typed here stay here: the row around it would otherwise read Delete
 * as "remove this server".
 */
function RenameField({
    name,
    placeholder,
    onDone
}: {
    name: string;
    placeholder?: string;
    /** The value to save, or null to leave the name as it was. */
    onDone: (value: string | null) => void;
}) {
    const t = useTranslations("servers");
    const [value, setValue] = useState(name);
    // Deferred rather than `autoFocus`: opened from the context menu, the menu is
    // still holding focus when this mounts and would take it straight back.
    const field = useDeferredFocus<HTMLInputElement>(true);
    const finished = useRef(false);
    const finish = (result: string | null): void => {
        if (finished.current) return;
        finished.current = true;
        onDone(result);
    };
    return (
        <Input
            ref={field}
            value={value}
            placeholder={placeholder}
            aria-label={t("list.nameLabel")}
            maxLength={120}
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            className="h-8"
            onFocus={(event) => event.currentTarget.select()}
            onChange={(event) => setValue(event.target.value)}
            onClick={(event) => event.stopPropagation()}
            onKeyDown={(event) => {
                event.stopPropagation();
                if (event.key === "Enter") {
                    event.preventDefault();
                    finish(value);
                } else if (event.key === "Escape") {
                    event.preventDefault();
                    finish(null);
                }
            }}
            onBlur={() => finish(value)}
        />
    );
}

/** Reachability, or the fact that it has not been checked yet. The local box is
 *  the machine answering the request, so it is stated rather than probed. */
function StatusCell({ kind, status }: { kind: ServerRow["kind"]; status: ServerStatus | null }) {
    const t = useTranslations("servers");
    const format = useDisplayFormat();
    if (kind === "local") return <Badge variant="success">{t("status.up")}</Badge>;
    if (!status)
        return <span className="text-xs text-muted-foreground">{t("status.checking")}</span>;
    if (status.state === "down") {
        const label = status.downSince
            ? t("status.downSince", { since: format.dateTime(status.downSince) })
            : t("status.noAnswer");
        return (
            <Badge
                variant="danger"
                className="max-w-full min-w-0 truncate"
                title={status.detail ? `${label} - ${status.detail}` : label}
            >
                {label}
            </Badge>
        );
    }
    return (
        <Badge variant="success">
            {status.latencyMs === null
                ? t("status.up")
                : t("status.latency", { ms: status.latencyMs })}
        </Badge>
    );
}

/**
 * A shell on one server. Mounted only while open so closing the dialog tears the
 * SSH session down rather than leaving it attached in the background.
 *
 * Root is offered only where the enrollment granted it, and switching restarts the
 * session rather than escalating an open one - the panel is keyed on which of the
 * two it is, so there is never a terminal whose prompt disagrees with its label.
 */
function ShellDialog({ server, onClose }: { server: ServerRow | null; onClose: () => void }) {
    const t = useTranslations("servers");
    const findServer = useFindServer();
    const terminalLayout = useTerminalLayout();
    const [asRoot, setAsRoot] = useState(false);

    // A different server may not offer root at all; starting each one as the login
    // means the widest option is never the one that opens by default.
    useEffect(() => {
        setAsRoot(false);
    }, [server?.id]);

    return (
        <Dialog open={server !== null} onOpenChange={(next) => !next && onClose()}>
            <DialogContent
                className={terminalLayout.layout.maximized ? MAXIMIZED_DIALOG : "max-w-3xl"}
            >
                <DialogHeader>
                    <DialogTitle className="flex items-center gap-2">
                        {server?.name}
                        {asRoot ? <Badge variant="warning">root</Badge> : null}
                    </DialogTitle>
                    <DialogDescription>
                        {server
                            ? asRoot
                                ? t("shell.asRoot", { login: server.detail })
                                : t("shell.asLogin", { login: server.detail })
                            : null}
                    </DialogDescription>
                </DialogHeader>

                {server?.sudo ? (
                    <DialogFooter>
                        <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => setAsRoot((current) => !current)}
                        >
                            {asRoot
                                ? t("shell.backTo", { login: server.detail })
                                : t("shell.openAsRoot")}
                        </Button>
                    </DialogFooter>
                ) : null}

                {server ? (
                    <ServerTerminals
                        key={asRoot ? "root" : "login"}
                        hostId={server.hostId ?? server.id}
                        asRoot={asRoot}
                        login={server.detail}
                        address={server.address}
                        machine={server.name}
                        maximize={{
                            on: terminalLayout.layout.maximized,
                            set: (on) => terminalLayout.change({ maximized: on })
                        }}
                        findServer={() => findServer(server.hostId ?? server.id)}
                    />
                ) : null}
            </DialogContent>
        </Dialog>
    );
}

/** The location cell: a clickable badge, or a call to action when it is unset. */
function EnvironmentCell({ server, onPick }: { server: ServerRow; onPick: () => void }) {
    const t = useTranslations("servers");
    const tc = useTranslations("components");
    const meta = ENVIRONMENT_META[server.environment];

    if (server.environment === "unknown") {
        return (
            <Button size="sm" variant="secondary" onClick={onPick}>
                <MapPin className="size-3.5" /> {t("list.setLocation")}
            </Button>
        );
    }

    return (
        <button
            type="button"
            onClick={onPick}
            aria-label={t("list.changeLocation", { name: server.name })}
            className="flex items-center gap-2"
        >
            <Badge variant={meta.tone}>{environmentWords(tc, server.environment).label}</Badge>
            {/* Detected but never confirmed: say so rather than pass a guess off as settled. */}
            {server.confirmed ? null : (
                <span className="text-xs text-muted-foreground">{t("list.detected")}</span>
            )}
        </button>
    );
}
