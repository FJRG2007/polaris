"use client";

/**
 * The computers list and its dialogs: pair (a code to type, or scan as a QR),
 * rename, and forget. Pairing polls until the code is used, then reloads the
 * list; the list itself refreshes every half minute so online state follows.
 */

import { useCallback, useEffect, useState } from "react";
import { useConfirm } from "@/components/confirm-dialog";
import { RelativeTime } from "@/components/relative-time";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { desktopBridge, type DesktopComputer, type DesktopComputerState } from "@/lib/desktop-bridge";
import type { ComputerView } from "@/lib/computers/computer-service";
import { LocalModelsInstall } from "./local-models-install";
import { Cpu, Laptop, MoreHorizontal, Pencil, Plus, Trash2, X } from "lucide-react";
import { LAN_HOSTS_MAX, lanHostSchema, normalizeLanHost } from "@/lib/computers/lan-hosts";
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
    settingType
} from "@polaris/ui";
import {
    listComputersAction,
    localInstallAction,
    modelCatalogueAction,
    openPairingAction,
    renameComputerAction,
    revokeComputerAction,
    setLanHostsAction
} from "./actions";

const POLL_LIST_MS = 30_000;
/** While a model or the runtime installs, so its progress moves. */
const POLL_BUSY_MS = 3_000;
const NAME_MAX = 60;

const PLATFORM_NAMES: Record<string, string> = {
    win32: "Windows",
    darwin: "macOS",
    linux: "Linux",
    freebsd: "FreeBSD",
    openbsd: "OpenBSD"
};

export function ComputersView({ initial }: { initial: ComputerView[] }) {
    const t = useTranslations("account");
    const [items, setItems] = useState(initial);
    const [error, setError] = useState<string | null>(null);
    const [pairing, setPairing] = useState(false);
    const [renaming, setRenaming] = useState<ComputerView | null>(null);
    const [modelsOfId, setModelsOf] = useState<string | null>(null);
    // The open dialog reads the list as it refreshes, so progress follows.
    const modelsOf = items.find((item) => item.id === modelsOfId) ?? null;
    // A press waits for the runner's answer; poll fast until it comes.
    const [waiting, setWaiting] = useState(false);
    const busy =
        waiting ||
        Boolean(modelsOf?.localModels?.install?.jobs.some((job) => job.step !== "done" && job.step !== "failed" && job.step !== "paused"));
    useEffect(() => {
        if (!waiting) return;
        const timer = setTimeout(() => setWaiting(false), POLL_LIST_MS);
        return () => clearTimeout(timer);
    }, [waiting]);
    const [confirm, confirmElement] = useConfirm();

    const reload = useCallback(() => {
        void listComputersAction()
            .then(setItems)
            .catch(() => undefined);
    }, []);
    useEffect(() => {
        const timer = setInterval(reload, busy ? POLL_BUSY_MS : POLL_LIST_MS);
        return () => clearInterval(timer);
    }, [reload, busy]);

    const revoke = async (computer: ComputerView) => {
        const ok = await confirm({
            title: t("computers.revoke.title", { name: computer.name }),
            description: t("computers.revoke.description"),
            confirmLabel: t("computers.revoke.confirm"),
            danger: true
        });
        if (!ok) return;
        const before = items;
        setItems((current) => current.filter((item) => item.id !== computer.id));
        const result = await revokeComputerAction(computer.id).catch(() => ({ error: t("computers.errors.gone") }));
        if (result.error) {
            setItems(before);
            setError(result.error);
        }
    };

    return (
        <div className="flex min-w-0 flex-col gap-3">
            <ThisComputer onPaired={reload} />
            <div>
                <Button onClick={() => setPairing(true)}>
                    <Plus className="size-4" aria-hidden />
                    {t("computers.pair.button")}
                </Button>
            </div>
            {error ? (
                <p role="alert" className={settingType.error}>
                    {error}
                </p>
            ) : null}
            {items.length === 0 ? (
                <p className={cn(settingType.body, "rounded-md border border-dashed border-border px-3 py-6 text-center text-muted-foreground")}>
                    {t("computers.list.empty")}
                </p>
            ) : (
                <ul className="flex min-w-0 flex-col divide-y divide-border rounded-md border border-border">
                    {items.map((computer) => (
                        <li key={computer.id} className="flex min-w-0 items-start gap-3 px-3 py-2.5">
                            <Laptop className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
                            <div className="flex min-w-0 flex-1 flex-col gap-1">
                                <div className="flex min-w-0 items-center gap-2">
                                    <span className="min-w-0 truncate font-medium" title={computer.name}>
                                        {computer.name}
                                    </span>
                                    <Badge variant={computer.online ? "success" : "neutral"}>
                                        {computer.online ? t("computers.list.online") : t("computers.list.offline")}
                                    </Badge>
                                </div>
                                <div className={cn(settingType.hint, "flex min-w-0 flex-wrap gap-x-3 gap-y-0.5")}>
                                    {computer.platform ? (
                                        <span className="truncate">
                                            {PLATFORM_NAMES[computer.platform] ?? computer.platform}
                                            {computer.osRelease ? ` ${computer.osRelease}` : ""}
                                        </span>
                                    ) : null}
                                    {!computer.online ? (
                                        computer.lastSeenAt ? (
                                            <span>
                                                {t("computers.list.lastSeen")} <RelativeTime iso={computer.lastSeenAt} />
                                            </span>
                                        ) : (
                                            <span>{t("computers.list.neverSeen")}</span>
                                        )
                                    ) : null}
                                    {computer.runnerVersion ? (
                                        <span>{t("computers.list.version", { version: computer.runnerVersion })}</span>
                                    ) : null}
                                </div>
                                {computer.clis.length > 0 ? (
                                    <div className="flex min-w-0 flex-wrap gap-1">
                                        {computer.clis.map((cli) => (
                                            <Badge
                                                key={cli.id}
                                                title={
                                                    cli.signedIn === "no" ? t("computers.list.signedOut") : cli.version
                                                }
                                            >
                                                {cli.id}
                                                {cli.signedIn === "no" ? ` (${t("computers.list.signedOutShort")})` : ""}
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
                                        <DropdownMenuItem onSelect={() => setModelsOf(computer.id)}>
                                            <Cpu className="size-4" aria-hidden />
                                            {t("computers.local.button")}
                                        </DropdownMenuItem>
                                    ) : null}
                                    <DropdownMenuItem onSelect={() => setRenaming(computer)}>
                                        <Pencil className="size-4" aria-hidden />
                                        {t("computers.rename.button")}
                                    </DropdownMenuItem>
                                    <DropdownMenuItem onSelect={() => void revoke(computer)} className="text-destructive">
                                        <Trash2 className="size-4" aria-hidden />
                                        {t("computers.revoke.confirm")}
                                    </DropdownMenuItem>
                                </DropdownMenuContent>
                            </DropdownMenu>
                        </li>
                    ))}
                </ul>
            )}
            {pairing ? (
                <PairDialog onClose={() => setPairing(false)} />
            ) : null}
            {modelsOf ? (
                <LocalModelsDialog
                    computer={modelsOf}
                    onClose={() => setModelsOf(null)}
                    onChanged={() => {
                        setWaiting(true);
                        reload();
                    }}
                    onSaved={() => {
                        setModelsOf(null);
                        reload();
                    }}
                />
            ) : null}
            {renaming ? (
                <RenameDialog
                    computer={renaming}
                    onClose={() => setRenaming(null)}
                    onRenamed={(name) => {
                        setItems((current) =>
                            current.map((item) => (item.id === renaming.id ? { ...item, name } : item))
                        );
                        setRenaming(null);
                    }}
                />
            ) : null}
            {confirmElement}
        </div>
    );
}

/**
 * How a computer of somebody's joins: Polaris Desktop on it, signed in to this
 * account, pairs itself with one press. A code shown here had nowhere to be
 * typed - nothing on the other computer asks for one - so this says what to do
 * there instead, and the list under it picks the computer up on its own.
 */
function PairDialog({ onClose }: { onClose: () => void }) {
    const t = useTranslations("account");
    const steps = [t("computers.pair.stepInstall"), t("computers.pair.stepSignIn"), t("computers.pair.stepUse")];
    return (
        <Dialog open onOpenChange={(next) => !next && onClose()}>
            <DialogContent className="max-w-md">
                <DialogHeader>
                    <DialogTitle>{t("computers.pair.title")}</DialogTitle>
                    <DialogDescription>{t("computers.pair.description")}</DialogDescription>
                </DialogHeader>
                <ol className="flex flex-col gap-2">
                    {steps.map((step, index) => (
                        <li key={index} className={cn(settingType.body, "flex min-w-0 items-start gap-3")}>
                            <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-medium">
                                {index + 1}
                            </span>
                            <span className="min-w-0 pt-0.5">{step}</span>
                        </li>
                    ))}
                </ol>
                <p className={settingType.hint}>{t("computers.pair.after")}</p>
                <div className="flex justify-end gap-2">
                    <Button variant="ghost" onClick={onClose}>
                        {t("computers.pair.close")}
                    </Button>
                    <Button asChild>
                        <a href="/account/downloads">{t("computers.pair.download")}</a>
                    </Button>
                </div>
            </DialogContent>
        </Dialog>
    );
}

/**
 * The model servers a computer found, and the private addresses on its
 * network it may look at too. Loopback is always looked at; nothing else is
 * until the person adds it here.
 */
function LocalModelsDialog({
    computer,
    onClose,
    onChanged,
    onSaved
}: {
    computer: ComputerView;
    onClose: () => void;
    onChanged: () => void;
    onSaved: () => void;
}) {
    const t = useTranslations("account");
    const local = computer.localModels!;
    const [hosts, setHosts] = useState<string[]>([...local.lanHosts]);
    const [draft, setDraft] = useState("");
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const normalized = normalizeLanHost(draft);
    const draftOk = lanHostSchema.safeParse(draft).success;
    const draftValid = normalized.length > 0 && draftOk && !hosts.includes(normalized) && hosts.length < LAN_HOSTS_MAX;
    const draftError = normalized.length > 0 && !draftOk ? t("computers.local.invalid") : null;
    const changed = hosts.join(",") !== local.lanHosts.join(",");

    const add = () => {
        if (!draftValid) return;
        setHosts([...hosts, normalized]);
        setDraft("");
    };
    const save = async () => {
        if (!changed || busy) return;
        setBusy(true);
        const result = await setLanHostsAction(computer.id, hosts).catch(() => ({ error: t("computers.local.offline") }));
        setBusy(false);
        if (result.error) setError(result.error);
        else onSaved();
    };

    return (
        <Dialog open onOpenChange={(next) => !next && onClose()}>
            <DialogContent className={local.install && computer.online ? "w-[min(42rem,95vw)] max-w-[42rem]" : "max-w-md"}>
                <DialogHeader>
                    <DialogTitle className="min-w-0 truncate">{t("computers.local.title", { name: computer.name })}</DialogTitle>
                    <DialogDescription>{t("computers.local.intro")}</DialogDescription>
                </DialogHeader>
                <div className="flex min-w-0 flex-col gap-4">
                    {!computer.online ? (
                        <p className={cn(settingType.body, "text-muted-foreground")}>{t("computers.local.offline")}</p>
                    ) : local.install ? (
                        <LocalModelsInstall
                            id={computer.id}
                            place="computer"
                            install={local.install}
                            onAction={(action) => localInstallAction(computer.id, action)}
                            loadCatalogue={modelCatalogueAction}
                            onChanged={onChanged}
                        />
                    ) : (
                        <p className={settingType.hint}>{t("computers.install.update")}</p>
                    )}
                    {local.servers.length > 0 ? (
                        <ul className={cn(settingType.body, "flex min-w-0 flex-col gap-1")}>
                            {local.servers.map((one) => (
                                <li key={`${one.server}-${one.host}`} className="flex min-w-0 items-center justify-between gap-2">
                                    <span className="min-w-0 truncate">
                                        {t(`computers.local.servers.${one.server as "ollama" | "lmstudio" | "vllm" | "llamacpp"}`)}
                                        {one.host === "loopback" ? "" : ` (${one.host})`}
                                    </span>
                                    <span className="text-muted-foreground shrink-0">{t("computers.local.models", { count: one.models })}</span>
                                </li>
                            ))}
                        </ul>
                    ) : (
                        <p className={cn(settingType.body, "text-muted-foreground")}>{t("computers.local.none")}</p>
                    )}
                    <form
                        className="flex min-w-0 flex-col gap-2"
                        onSubmit={(event) => {
                            event.preventDefault();
                            add();
                        }}
                    >
                        <label className={cn(settingType.body, "flex min-w-0 flex-col gap-1")}>
                            <span>{t("computers.local.lanLabel")}</span>
                            <div className="flex min-w-0 gap-2">
                                <Input
                                    value={draft}
                                    maxLength={80}
                                    placeholder="192.168.1.20"
                                    aria-invalid={draftError ? true : undefined}
                                    onChange={(event) => {
                                        setDraft(event.target.value);
                                        setError(null);
                                    }}
                                />
                                <Button type="submit" variant="outline" aria-disabled={!draftValid}>
                                    {t("computers.local.add")}
                                </Button>
                            </div>
                        </label>
                        {draftError ? <p className={settingType.error}>{draftError}</p> : null}
                        <p className={settingType.hint}>{t("computers.local.lanHint")}</p>
                    </form>
                    {hosts.length > 0 ? (
                        <div className="flex min-w-0 flex-wrap gap-1">
                            {hosts.map((host) => (
                                <Badge key={host} className="max-w-full gap-1">
                                    <span className="min-w-0 truncate">{host}</span>
                                    <button
                                        type="button"
                                        aria-label={t("computers.local.remove", { host })}
                                        onClick={() => setHosts(hosts.filter((one) => one !== host))}
                                    >
                                        <X className="size-3 shrink-0" aria-hidden />
                                    </button>
                                </Badge>
                            ))}
                        </div>
                    ) : null}
                    {error ? (
                        <p role="alert" className={settingType.error}>
                            {error}
                        </p>
                    ) : null}
                    <div className="flex justify-end gap-2">
                        <Button type="button" variant="ghost" onClick={onClose}>
                            {t("computers.pair.close")}
                        </Button>
                        <Button type="button" aria-disabled={!changed || busy} disabled={busy} onClick={() => void save()}>
                            {t("computers.rename.save")}
                        </Button>
                    </div>
                </div>
            </DialogContent>
        </Dialog>
    );
}

function RenameDialog({
    computer,
    onClose,
    onRenamed
}: {
    computer: ComputerView;
    onClose: () => void;
    onRenamed: (name: string) => void;
}) {
    const t = useTranslations("account");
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
        <Dialog open onOpenChange={(next) => !next && onClose()}>
            <DialogContent className="max-w-sm">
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
                    <div className="flex justify-end gap-2">
                        <Button type="button" variant="ghost" onClick={onClose}>
                            {t("computers.pair.close")}
                        </Button>
                        <Button type="submit" aria-disabled={!valid || !changed || busy} disabled={busy}>
                            {t("computers.rename.save")}
                        </Button>
                    </div>
                </form>
            </DialogContent>
        </Dialog>
    );
}

const TOOL_NAMES = ["git", "node", "gh", "enigma", "claude", "codex", "opencode"] as const;

/**
 * The computer this page is open on, when it is the Polaris desktop app: pair
 * it in one press (a code is opened and handed straight to the app), and see
 * it prepare the tools sessions need, with Try again when that failed.
 */
function ThisComputer({ onPaired }: { onPaired: () => void }) {
    const t = useTranslations("account");
    const tp = useTranslations("polar");
    const [bridge, setBridge] = useState<DesktopComputer | null>(null);
    const [state, setState] = useState<DesktopComputerState | null>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        const computer = desktopBridge()?.computer ?? null;
        setBridge(computer);
        if (!computer) return;
        void computer.state().then(setState).catch(() => undefined);
        return computer.onState(setState);
    }, []);

    if (!bridge) return null;

    const pair = () => {
        setBusy(true);
        setError(null);
        void openPairingAction()
            .then(async (code) => {
                if ("error" in code) return setError(code.error);
                const answer = await bridge.pair(code.code);
                if (answer.ok) onPaired();
                else setError(t(`computers.here.errors.${answer.reason}`));
            })
            .catch(() => setError(t("computers.here.errors.offline")))
            .finally(() => setBusy(false));
    };

    const preparing = state?.preparing ?? null;
    const tool = preparing ? ((TOOL_NAMES as readonly string[]).includes(preparing.tool) ? tp(`toolchain.tools.${preparing.tool as (typeof TOOL_NAMES)[number]}`) : preparing.tool) : "";
    const percent = preparing?.total ? Math.min(100, Math.floor(((preparing.received ?? 0) / preparing.total) * 100)) : null;
    const status = !state?.paired ? t("computers.here.unpaired") : t(`computers.here.state.${state.state}`);

    return (
        <section className="flex min-w-0 flex-col gap-2 rounded-md border border-border px-3 py-3">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
                <Laptop className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                <span className="min-w-0 truncate font-medium">{t("computers.here.title")}</span>
                <span className={cn(settingType.body, "min-w-0 truncate text-muted-foreground")}>{status}</span>
            </div>
            {preparing && preparing.step !== "ready" ? (
                <p className={cn(settingType.body, "text-muted-foreground")} aria-live="polite">
                    {preparing.step === "failed"
                        ? tp(`toolchain.failures.${preparing.code ?? "install"}`)
                        : tp("toolchain.preparing", { tools: percent === null ? tool : tp("toolchain.preparingStep", { tool, percent }) })}
                </p>
            ) : null}
            {error ? (
                <p role="alert" className={settingType.error}>
                    {error}
                </p>
            ) : null}
            <div className="flex flex-wrap gap-2">
                {!state?.paired ? (
                    <Button size="sm" disabled={busy} onClick={pair}>
                        {t("computers.here.use")}
                    </Button>
                ) : null}
                {state?.paired && preparing?.step === "failed" ? (
                    <Button size="sm" variant="outline" disabled={busy} onClick={() => void bridge.prepare()}>
                        {tp("toolchain.retry")}
                    </Button>
                ) : null}
            </div>
        </section>
    );
}
