"use client";

/**
 * Your computers, opened from Polar Code's place picker: the computers this
 * account's desktop apps paired by themselves, with rename, turn off or on,
 * and forget, and the state of the computer this page is open on when it is
 * the desktop app. Nothing here pairs: a computer shows up on its own once
 * Polaris Desktop is signed in there. One dialog at a time: renaming and
 * forgetting swap its content rather than open another over it.
 *
 * Opened by `openComputersDialog()` from anywhere; `ComputersDialogHost` is
 * mounted once in the app layout and draws nothing until then.
 */

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { RelativeTime } from "@/components/relative-time";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { ComputerView } from "@/lib/computers/computer-service";
import {
    Cpu,
    Download,
    Laptop,
    MoreHorizontal,
    Pencil,
    Power,
    RotateCcw,
    Trash2
} from "lucide-react";
import {
    AUTO_PAIR_EVENT,
    AUTO_PAIR_FAILED_EVENT,
    lastAutoPairOutcome,
    type AutoPairOutcome
} from "./computer-auto-pair";
import {
    desktopBridge,
    type DesktopComputer,
    type DesktopComputerState
} from "@/lib/desktop-bridge";
import {
    listComputersAction,
    renameComputerAction,
    revokeComputerAction,
    setComputerOffAction
} from "./computer-actions";
import {
    Badge,
    Button,
    cn,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
    Input,
    settingType,
    Skeleton,
    removingRow
} from "@polaris/ui";

const POLL_LIST_MS = 30_000;
const NAME_MAX = 60;
const OPEN_EVENT = "polaris:open-computers";
/** Where Polaris Desktop is downloaded. */
export const DESKTOP_DOWNLOAD_HREF = "/account/downloads";

export const PLATFORM_NAMES: Record<string, string> = {
    win32: "Windows",
    darwin: "macOS",
    linux: "Linux",
    freebsd: "FreeBSD",
    openbsd: "OpenBSD"
};

/** Open Your computers from anywhere in Polar. */
export function openComputersDialog(): void {
    window.dispatchEvent(new Event(OPEN_EVENT));
}

export function ComputersDialogHost() {
    const [open, setOpen] = useState(false);
    useEffect(() => {
        const onOpen = () => setOpen(true);
        window.addEventListener(OPEN_EVENT, onOpen);
        return () => window.removeEventListener(OPEN_EVENT, onOpen);
    }, []);
    return open ? <ComputersDialog onClose={() => setOpen(false)} /> : null;
}

type View =
    | { kind: "list" }
    | { kind: "rename"; computer: ComputerView }
    | { kind: "forget"; computer: ComputerView };

export function ComputersDialog({
    onClose,
    initial = null
}: {
    onClose: () => void;
    initial?: ComputerView[] | null;
}) {
    const [leavingId, setLeavingId] = useState<string | null>(null);
    const t = useTranslations("polar");
    const [items, setItems] = useState<ComputerView[] | null>(initial);
    const [error, setError] = useState<string | null>(null);
    const [view, setView] = useState<View>({ kind: "list" });

    const reload = useCallback(() => {
        void listComputersAction()
            .then(setItems)
            .catch(() => setItems((current) => current ?? []));
    }, []);
    useEffect(() => {
        reload();
        const timer = setInterval(reload, POLL_LIST_MS);
        return () => clearInterval(timer);
    }, [reload]);

    const replace = (id: string, change: Partial<ComputerView> | null) =>
        setItems((current) =>
            (current ?? []).flatMap((item) =>
                item.id !== id ? [item] : change ? [{ ...item, ...change }] : []
            )
        );

    const setOff = async (computer: ComputerView, off: boolean) => {
        const before = items;
        setError(null);
        replace(computer.id, { off, online: off ? false : computer.online });
        const result = await setComputerOffAction(computer.id, off).catch(() => ({
            error: t("computers.errors.gone")
        }));
        if (result.error) {
            setItems(before);
            setError(result.error);
            return;
        }
        // Turned back on from this computer's own app: pair it now, not in a few minutes.
        if (!off) window.dispatchEvent(new Event(AUTO_PAIR_EVENT));
    };

    const forget = async (computer: ComputerView) => {
        setView({ kind: "list" });
        setError(null);
        // A way into a computer: it stays, dimmed, until the server has revoked it.
        setLeavingId(computer.id);
        const result = await revokeComputerAction(computer.id).catch(() => ({
            error: t("computers.errors.gone")
        }));
        setLeavingId(null);
        if (result.error) setError(result.error);
        else replace(computer.id, null);
    };

    return (
        <Dialog open onOpenChange={(next) => !next && onClose()}>
            <DialogContent className="w-[min(36rem,95vw)] max-w-[36rem]">
                {view.kind === "rename" ? (
                    <RenameView
                        computer={view.computer}
                        onBack={() => setView({ kind: "list" })}
                        onRenamed={(name) => {
                            replace(view.computer.id, { name });
                            setView({ kind: "list" });
                        }}
                    />
                ) : view.kind === "forget" ? (
                    <>
                        <DialogHeader>
                            <DialogTitle className="min-w-0 break-words">
                                {t("computers.revoke.title", { name: view.computer.name })}
                            </DialogTitle>
                            <DialogDescription>
                                {t("computers.revoke.description")}
                            </DialogDescription>
                        </DialogHeader>
                        <div className="flex flex-wrap justify-end gap-2">
                            <Button variant="ghost" onClick={() => setView({ kind: "list" })}>
                                {t("computers.close")}
                            </Button>
                            <Button variant="danger" onClick={() => void forget(view.computer)}>
                                {t("computers.revoke.confirm")}
                            </Button>
                        </div>
                    </>
                ) : (
                    <>
                        <DialogHeader>
                            <DialogTitle>{t("computers.title")}</DialogTitle>
                            <DialogDescription>{t("computers.intro")}</DialogDescription>
                        </DialogHeader>
                        <div className="flex min-w-0 flex-col gap-3">
                            <ThisComputer />
                            {error ? (
                                <p role="alert" className={settingType.error}>
                                    {error}
                                </p>
                            ) : null}
                            {items === null ? (
                                <div className="flex flex-col gap-2" aria-hidden>
                                    <Skeleton className="h-14 w-full" />
                                    <Skeleton className="h-14 w-full" />
                                </div>
                            ) : items.length === 0 ? (
                                <ComputersEmpty />
                            ) : (
                                <ul className="flex min-w-0 flex-col divide-y divide-border rounded-md border border-border">
                                    {items.map((computer) => (
                                        <ComputerRow
                                            key={computer.id}
                                            computer={computer}
                                            leaving={leavingId === computer.id}
                                            onRename={() => setView({ kind: "rename", computer })}
                                            onForget={() => setView({ kind: "forget", computer })}
                                            onOff={(off) => void setOff(computer, off)}
                                            onNavigate={onClose}
                                        />
                                    ))}
                                </ul>
                            )}
                        </div>
                        <div className="flex justify-end">
                            <Button variant="ghost" onClick={onClose}>
                                {t("computers.close")}
                            </Button>
                        </div>
                    </>
                )}
            </DialogContent>
        </Dialog>
    );
}

/** What to do when there is no computer yet: install the app and sign in. */
export function ComputersEmpty({ compact = false }: { compact?: boolean }) {
    const t = useTranslations("polar");
    return (
        <div
            className={cn(
                "flex min-w-0 flex-col items-start gap-2",
                !compact && "rounded-md border border-dashed border-border px-3 py-4"
            )}
        >
            <p className={cn(compact ? "text-xs" : settingType.body, "text-muted-foreground")}>
                {t("computers.empty")}
            </p>
            <Button asChild size="sm" variant="outline">
                <Link href={DESKTOP_DOWNLOAD_HREF}>
                    <Download className="size-4" aria-hidden />
                    {t("computers.download")}
                </Link>
            </Button>
        </div>
    );
}

function ComputerRow({
    computer,
    leaving,
    onRename,
    onForget,
    onOff,
    onNavigate
}: {
    computer: ComputerView;
    leaving: boolean;
    onRename: () => void;
    onForget: () => void;
    onOff: (off: boolean) => void;
    onNavigate: () => void;
}) {
    const t = useTranslations("polar");
    const status = computer.off
        ? t("computers.list.off")
        : computer.online
          ? t("computers.list.online")
          : t("computers.list.offline");
    return (
        <li
            inert={leaving || undefined}
            className={cn("flex min-w-0 items-start gap-3 px-3 py-2.5", leaving && removingRow)}
        >
            <Laptop className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
            <div className="flex min-w-0 flex-1 flex-col gap-1">
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <span className="min-w-0 truncate font-medium" title={computer.name}>
                        {computer.name}
                    </span>
                    <Badge variant={computer.online ? "success" : "neutral"}>{status}</Badge>
                </div>
                <div className={cn(settingType.hint, "flex min-w-0 flex-wrap gap-x-3 gap-y-0.5")}>
                    {computer.platform ? (
                        <span className="truncate">
                            {PLATFORM_NAMES[computer.platform] ?? computer.platform}
                            {computer.osRelease ? ` ${computer.osRelease}` : ""}
                        </span>
                    ) : null}
                    {!computer.online && !computer.off ? (
                        computer.lastSeenAt ? (
                            <span>
                                {t("computers.list.lastSeen")}{" "}
                                <RelativeTime iso={computer.lastSeenAt} />
                            </span>
                        ) : (
                            <span>{t("computers.list.neverSeen")}</span>
                        )
                    ) : null}
                    {computer.runnerVersion ? (
                        <span>
                            {t("computers.list.version", { version: computer.runnerVersion })}
                        </span>
                    ) : null}
                </div>
                {computer.clis.length > 0 ? (
                    <div className="flex min-w-0 flex-wrap gap-1">
                        {computer.clis.map((cli) => (
                            <Badge
                                key={cli.id}
                                title={
                                    cli.signedIn === "no"
                                        ? t("computers.list.signedOut")
                                        : cli.version
                                }
                            >
                                {cli.id}
                                {cli.signedIn === "no"
                                    ? ` (${t("computers.list.signedOutShort")})`
                                    : ""}
                            </Badge>
                        ))}
                    </div>
                ) : null}
            </div>
            <DropdownMenu>
                <DropdownMenuTrigger asChild>
                    <Button
                        variant="ghost"
                        size="icon"
                        aria-label={t("computers.list.actions", { name: computer.name })}
                    >
                        <MoreHorizontal className="size-4" aria-hidden />
                    </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                    {computer.localModels ? (
                        <DropdownMenuItem asChild>
                            <Link
                                href={`/polar/settings/local-models#computer-${computer.id}`}
                                onClick={onNavigate}
                            >
                                <Cpu className="size-4" aria-hidden />
                                {t("computers.local.button")}
                            </Link>
                        </DropdownMenuItem>
                    ) : null}
                    <DropdownMenuItem onSelect={onRename}>
                        <Pencil className="size-4" aria-hidden />
                        {t("computers.rename.button")}
                    </DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => onOff(!computer.off)}>
                        <Power className="size-4" aria-hidden />
                        {computer.off ? t("computers.off.on") : t("computers.off.button")}
                    </DropdownMenuItem>
                    <DropdownMenuItem onSelect={onForget} className="text-danger">
                        <Trash2 className="size-4" aria-hidden />
                        {t("computers.revoke.confirm")}
                    </DropdownMenuItem>
                </DropdownMenuContent>
            </DropdownMenu>
        </li>
    );
}

function RenameView({
    computer,
    onBack,
    onRenamed
}: {
    computer: ComputerView;
    onBack: () => void;
    onRenamed: (name: string) => void;
}) {
    const t = useTranslations("polar");
    const [name, setName] = useState(computer.name);
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const trimmed = name.trim().replace(/\s+/g, " ");
    const valid = trimmed.length > 0 && trimmed.length <= NAME_MAX;
    const changed = trimmed !== computer.name;

    const save = async () => {
        if (!valid || !changed || busy) return;
        setBusy(true);
        const result = await renameComputerAction(computer.id, trimmed).catch(() => ({
            error: t("computers.errors.gone")
        }));
        setBusy(false);
        if (result.error) setError(result.error);
        else onRenamed(trimmed);
    };

    return (
        <>
            <DialogHeader>
                <DialogTitle>{t("computers.rename.title")}</DialogTitle>
            </DialogHeader>
            <form
                className="flex flex-col gap-3"
                onSubmit={(event) => {
                    event.preventDefault();
                    void save();
                }}
            >
                <label className={cn(settingType.body, "flex flex-col gap-1")}>
                    <span>{t("computers.rename.label")} *</span>
                    <Input
                        value={name}
                        maxLength={NAME_MAX}
                        aria-invalid={!valid ? true : undefined}
                        onChange={(event) => {
                            setName(event.target.value);
                            setError(null);
                        }}
                        autoFocus
                    />
                </label>
                {error ? (
                    <p role="alert" className={settingType.error}>
                        {error}
                    </p>
                ) : null}
                <div className="flex flex-wrap justify-end gap-2">
                    <Button type="button" variant="ghost" onClick={onBack}>
                        {t("computers.close")}
                    </Button>
                    <Button
                        type="submit"
                        aria-disabled={!valid || !changed || busy}
                        disabled={busy}
                    >
                        {t("computers.rename.save")}
                    </Button>
                </div>
            </form>
        </>
    );
}

const TOOL_NAMES = ["git", "node", "gh", "enigma", "claude", "codex", "opencode"] as const;

/**
 * The computer this page is open on, when it is the Polaris desktop app: how
 * its pairing and connection stand, the tools it is preparing, and Try again
 * when either failed. Nothing in a browser.
 */
function ThisComputer() {
    const t = useTranslations("polar");
    const [bridge, setBridge] = useState<DesktopComputer | null>(null);
    const [state, setState] = useState<DesktopComputerState | null>(null);
    const [failure, setFailure] = useState<AutoPairOutcome | null>(() => lastAutoPairOutcome());

    useEffect(() => {
        const computer = desktopBridge()?.computer ?? null;
        setBridge(computer);
        if (!computer) return;
        const onFailed = (event: Event) =>
            setFailure((event as CustomEvent<AutoPairOutcome>).detail);
        window.addEventListener(AUTO_PAIR_FAILED_EVENT, onFailed);
        void computer
            .state()
            .then(setState)
            .catch(() => undefined);
        const stop = computer.onState((next) => {
            setState(next);
            if (next.paired) setFailure(null);
        });
        return () => {
            stop();
            window.removeEventListener(AUTO_PAIR_FAILED_EVENT, onFailed);
        };
    }, []);

    if (!bridge) return null;

    const preparing = state?.preparing ?? null;
    const tool = preparing
        ? (TOOL_NAMES as readonly string[]).includes(preparing.tool)
            ? t(`toolchain.tools.${preparing.tool as (typeof TOOL_NAMES)[number]}`)
            : preparing.tool
        : "";
    const percent = preparing?.total
        ? Math.min(100, Math.floor(((preparing.received ?? 0) / preparing.total) * 100))
        : null;
    const status = state?.paired
        ? t(`computers.here.state.${state.state}`)
        : failure === "off"
          ? t("computers.here.off")
          : t("computers.here.unpaired");
    const problem = failure === "off" ? null : failure;
    const retryPair = problem && problem !== "storage" && problem !== "refused";

    return (
        <section className="flex min-w-0 flex-col gap-2 rounded-md border border-border px-3 py-3">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
                <Laptop className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                <span className="min-w-0 truncate font-medium">{t("computers.here.title")}</span>
                <span
                    className={cn(settingType.body, "min-w-0 truncate text-muted-foreground")}
                    title={status}
                >
                    {status}
                </span>
            </div>
            {preparing && preparing.step !== "ready" ? (
                <p className={cn(settingType.body, "text-muted-foreground")} aria-live="polite">
                    {preparing.step === "failed"
                        ? t(`toolchain.failures.${preparing.code ?? "install"}`)
                        : t("toolchain.preparing", {
                              tools:
                                  percent === null
                                      ? tool
                                      : t("toolchain.preparingStep", { tool, percent })
                          })}
                </p>
            ) : null}
            {problem && !state?.paired ? (
                <p role="alert" className={settingType.error}>
                    {t(`computers.here.errors.${problem}`)}
                </p>
            ) : null}
            {retryPair || (state?.paired && preparing?.step === "failed") ? (
                <div className="flex flex-wrap gap-2">
                    <Button
                        size="sm"
                        variant="outline"
                        onClick={() => {
                            if (state?.paired) void bridge.prepare();
                            else window.dispatchEvent(new Event(AUTO_PAIR_EVENT));
                        }}
                    >
                        <RotateCcw className="size-4" aria-hidden />
                        {t("toolchain.retry")}
                    </Button>
                </div>
            ) : null}
        </section>
    );
}
