"use client";

/**
 * Polar settings > Installed models > Your computers: the models on each of the
 * person's own computers, installed and served there by its desktop app (new
 * ones are found and installed in the Model marketplace), and
 * the private addresses on its network it may look at for more. Reached from
 * Your computers in Polar Code's place picker too (`#computer-<id>` opens
 * that computer's dialog).
 */

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { marketplaceHref } from "@/lib/marketplace/address";
import { AlreadyListed, LISTED_ROW_FOCUS, listedRowId } from "@/components/already-listed";
import { Cpu, Laptop, X } from "lucide-react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { LocalModelServer } from "@polaris/core";
import type { ComputerView } from "@/lib/computers/computer-service";
import { LAN_HOSTS_MAX, lanHostSchema, normalizeLanHost } from "@/lib/computers/lan-hosts";
import { ComputerEngine } from "@/components/polar/computers/computer-engine";
import { LocalModelsInstall } from "@/components/polar/computers/local-models-install";
import { ComputersEmpty } from "@/components/polar/computers/computers-dialog";
import {
    listComputersAction,
    localInstallAction,
    modelCatalogueAction,
    setLanHostsAction
} from "@/components/polar/computers/computer-actions";
import {
    Badge,
    Button,
    cn,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
    Input,
    settingType,
    Skeleton
} from "@polaris/ui";

const POLL_LIST_MS = 30_000;
/** While a model or the runtime installs, so its progress moves. */
const POLL_BUSY_MS = 3_000;

export function ComputerModels() {
    const t = useTranslations("polar");
    const [items, setItems] = useState<ComputerView[] | null>(null);
    const [openId, setOpenId] = useState<string | null>(null);
    // A press waits for the runner's answer; poll fast until it comes.
    const [waiting, setWaiting] = useState(false);
    // The open dialog reads the list as it refreshes, so progress follows.
    const open = items?.find((item) => item.id === openId) ?? null;
    const busy =
        waiting ||
        ["download", "load"].includes(open?.localModels?.install?.engine?.loading?.step ?? "") ||
        Boolean(
            open?.localModels?.install?.jobs.some(
                (job) => job.step !== "done" && job.step !== "failed" && job.step !== "paused"
            )
        );

    const reload = useCallback(() => {
        void listComputersAction()
            .then(setItems)
            .catch(() => setItems((current) => current ?? []));
    }, []);
    useEffect(() => {
        reload();
        const fromHash = /^#computer-([0-9a-f-]{36})$/i.exec(window.location.hash)?.[1];
        if (fromHash) setOpenId(fromHash);
    }, [reload]);
    useEffect(() => {
        const timer = setInterval(reload, busy ? POLL_BUSY_MS : POLL_LIST_MS);
        return () => clearInterval(timer);
    }, [reload, busy]);
    useEffect(() => {
        if (!waiting) return;
        const timer = setTimeout(() => setWaiting(false), POLL_LIST_MS);
        return () => clearTimeout(timer);
    }, [waiting]);

    const serving = items?.filter((item) => item.localModels) ?? null;
    return (
        <section className="flex min-w-0 flex-col gap-2">
            <div className="min-w-0">
                <h2 className={settingType.title}>{t("computers.title")}</h2>
                <p className={cn(settingType.body, "text-muted-foreground")}>
                    {t("computers.local.settingsIntro")}
                </p>
            </div>
            {serving === null ? (
                <Skeleton className="h-14 w-full" aria-hidden />
            ) : items && items.length === 0 ? (
                <ComputersEmpty />
            ) : serving.length === 0 ? (
                <p className={cn(settingType.body, "text-muted-foreground")}>
                    {t("computers.local.settingsEmpty")}
                </p>
            ) : (
                <ul className="flex min-w-0 flex-col divide-y divide-border rounded-md border border-border">
                    {serving.map((computer) => (
                        <li
                            key={computer.id}
                            id={`computer-${computer.id}`}
                            className="flex min-w-0 flex-wrap items-center gap-3 px-3 py-2.5"
                        >
                            <Laptop className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                            <span
                                className="min-w-0 flex-[1_1_16rem] truncate font-medium"
                                title={computer.name}
                            >
                                {computer.name}
                            </span>
                            <Badge variant={computer.online ? "success" : "neutral"}>
                                {computer.off
                                    ? t("computers.list.off")
                                    : computer.online
                                      ? t("computers.list.online")
                                      : t("computers.list.offline")}
                            </Badge>
                            <Button
                                size="sm"
                                variant="outline"
                                onClick={() => setOpenId(computer.id)}
                            >
                                <Cpu className="size-4" aria-hidden />
                                {t("computers.local.button")}
                            </Button>
                        </li>
                    ))}
                </ul>
            )}
            {open?.localModels ? (
                <LocalModelsDialog
                    computer={open}
                    onClose={() => setOpenId(null)}
                    onChanged={() => {
                        setWaiting(true);
                        reload();
                    }}
                    onSaved={() => {
                        setOpenId(null);
                        reload();
                    }}
                />
            ) : null}
        </section>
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
    const t = useTranslations("polar");
    const local = computer.localModels!;
    const [hosts, setHosts] = useState<string[]>([...local.lanHosts]);
    const [draft, setDraft] = useState("");
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const normalized = normalizeLanHost(draft);
    const draftOk = lanHostSchema.safeParse(draft).success;
    const draftValid =
        normalized.length > 0 &&
        draftOk &&
        !hosts.includes(normalized) &&
        hosts.length < LAN_HOSTS_MAX;
    const draftError = normalized.length > 0 && !draftOk ? t("computers.local.invalid") : null;
    // Add stays off for these too, and says why rather than doing nothing.
    const draftListed = draftOk && hosts.includes(normalized);
    const draftFull = draftOk && !draftListed && hosts.length >= LAN_HOSTS_MAX;
    const changed = hosts.join(",") !== local.lanHosts.join(",");

    const add = () => {
        if (!draftValid) return;
        setHosts([...hosts, normalized]);
        setDraft("");
    };
    const save = async () => {
        if (!changed || busy) return;
        setBusy(true);
        const result = await setLanHostsAction(computer.id, hosts).catch(() => ({
            error: t("computers.local.offline")
        }));
        setBusy(false);
        if (result.error) setError(result.error);
        else onSaved();
    };

    return (
        <Dialog open onOpenChange={(next) => !next && onClose()}>
            <DialogContent
                className={
                    local.install && computer.online
                        ? "w-[min(42rem,95vw)] max-w-[42rem]"
                        : "max-w-md"
                }
            >
                <DialogHeader>
                    <DialogTitle className="min-w-0 truncate">
                        {t("computers.local.title", { name: computer.name })}
                    </DialogTitle>
                    <DialogDescription>{t("computers.local.intro")}</DialogDescription>
                </DialogHeader>
                <div className="flex min-w-0 flex-col gap-4">
                    {!computer.online ? (
                        <p className={cn(settingType.body, "text-muted-foreground")}>
                            {t("computers.local.offline")}
                        </p>
                    ) : local.install ? (
                        <>
                        <ComputerEngine
                            id={computer.id}
                            install={local.install}
                            onAction={(action) => localInstallAction(computer.id, action)}
                            onChanged={onChanged}
                        />
                        <LocalModelsInstall
                            id={computer.id}
                            place="computer"
                            install={local.install}
                            onAction={(action) => localInstallAction(computer.id, action)}
                            loadCatalogue={modelCatalogueAction}
                            onChanged={onChanged}
                            show="installed"
                            empty={
                                <p className={settingType.hint}>
                                    {t("computers.install.findEmpty")}{" "}
                                    <Link
                                        href={marketplaceHref({ runsOn: ["computer"] })}
                                        className="text-foreground underline underline-offset-2"
                                    >
                                        {t("localModels.studio.find.open")}
                                    </Link>
                                </p>
                            }
                        />
                        </>
                    ) : (
                        <p className={settingType.hint}>{t("computers.install.update")}</p>
                    )}
                    {local.servers.length > 0 ? (
                        <ul className={cn(settingType.body, "flex min-w-0 flex-col gap-1")}>
                            {local.servers.map((one) => (
                                <li
                                    key={`${one.server}-${one.host}`}
                                    className="flex min-w-0 items-center justify-between gap-2"
                                >
                                    <span className="min-w-0 truncate">
                                        {t(
                                            `computers.local.servers.${one.server as LocalModelServer}`
                                        )}
                                        {one.host === "loopback" ? "" : ` (${one.host})`}
                                    </span>
                                    <span className="text-muted-foreground shrink-0">
                                        {t("computers.local.models", { count: one.models })}
                                    </span>
                                </li>
                            ))}
                        </ul>
                    ) : (
                        <p className={cn(settingType.body, "text-muted-foreground")}>
                            {t("computers.local.none")}
                        </p>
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
                        {draftError ? (
                            <p className={settingType.error}>{draftError}</p>
                        ) : draftListed ? (
                            <AlreadyListed
                                name={normalized}
                                onShow={() =>
                                    document
                                        .getElementById(listedRowId("lan-host", normalized))
                                        ?.focus()
                                }
                            />
                        ) : draftFull ? (
                            <p className={settingType.error}>
                                {t("computers.local.full", { max: LAN_HOSTS_MAX })}
                            </p>
                        ) : null}
                        <p className={settingType.hint}>{t("computers.local.lanHint")}</p>
                    </form>
                    {hosts.length > 0 ? (
                        <div className="flex min-w-0 flex-wrap gap-1">
                            {hosts.map((host) => (
                                <Badge
                                    key={host}
                                    id={listedRowId("lan-host", host)}
                                    tabIndex={-1}
                                    className={cn("max-w-full gap-1", LISTED_ROW_FOCUS)}
                                >
                                    <span className="min-w-0 truncate">{host}</span>
                                    <button
                                        type="button"
                                        aria-label={t("computers.local.remove", { host })}
                                        onClick={() =>
                                            setHosts(hosts.filter((one) => one !== host))
                                        }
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
                    <div className="flex flex-wrap justify-end gap-2">
                        <Button type="button" variant="ghost" onClick={onClose}>
                            {t("computers.close")}
                        </Button>
                        <Button
                            type="button"
                            aria-disabled={!changed || busy}
                            disabled={busy}
                            onClick={() => void save()}
                        >
                            {t("computers.rename.save")}
                        </Button>
                    </div>
                </div>
            </DialogContent>
        </Dialog>
    );
}
