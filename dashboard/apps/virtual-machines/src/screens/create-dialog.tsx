"use client";

/**
 * A new machine: an image from the catalog, its size, and for Windows the
 * person's own installer ISO and, if they want it kept here, their own product
 * key or KMS host. Polaris never activates Windows itself.
 */

import { useVmT } from "./i18n";
import * as actions from "../actions/machines";
import { useEffect, useMemo, useState } from "react";
import { waitLabel } from "./settings-tab";
import type { ConnectionView } from "../lib/service";
import { CATALOG, catalogEntry, createSchema, IDLE_CHOICES, isoImportSchema, LIMITS } from "../model/catalog";
import { Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Input, Select, Switch } from "@polaris/ui";

type IsoState = { volumes: { name: string; sizeBytes: number | null }[]; imports: { id: string; name: string; status: string; failed: boolean }[] };

export function CreateDialog({
    connection,
    connections,
    onPick,
    onClose,
    onCreated
}: {
    connection: ConnectionView;
    connections: readonly ConnectionView[];
    onPick: (connection: ConnectionView) => void;
    onClose: () => void;
    onCreated: () => void | Promise<void>;
}) {
    const t = useVmT();
    const [image, setImage] = useState(CATALOG[0]!.id);
    const entry = catalogEntry(image)!;
    const [name, setName] = useState("");
    const [kind, setKind] = useState<"virtual-machine" | "container">("virtual-machine");
    const [cpus, setCpus] = useState(entry.cpus);
    const [memoryMiB, setMemoryMiB] = useState(entry.memoryMiB);
    const [diskGiB, setDiskGiB] = useState(entry.diskGiB);
    const [isoVolume, setIsoVolume] = useState("");
    const [tpm, setTpm] = useState(true);
    const [idleMinutes, setIdleMinutes] = useState<number | null>(null);
    const [productKey, setProductKey] = useState("");
    const [kmsHost, setKmsHost] = useState("");
    const [iso, setIso] = useState<IsoState | null>(null);
    const [importName, setImportName] = useState("");
    const [importUrl, setImportUrl] = useState("");
    const [error, setError] = useState<string | null>(null);
    const [working, setWorking] = useState(false);
    const windows = entry.family === "windows";

    useEffect(() => {
        setCpus(entry.cpus);
        setMemoryMiB(entry.memoryMiB);
        setDiskGiB(entry.diskGiB);
        if (!entry.container) setKind("virtual-machine");
    }, [entry]);

    const loadIso = async () => {
        const answer = await actions.isoAction(connection.id);
        if (!answer.ok) return setError(answer.error);
        setIso({ volumes: answer.volumes, imports: answer.imports });
        setIsoVolume((current) => (answer.volumes.some((one) => one.name === current) ? current : (answer.volumes[0]?.name ?? "")));
    };

    useEffect(() => {
        if (windows) void loadIso();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [windows, connection.id]);

    const input = {
        connectionId: connection.id,
        name,
        image,
        kind,
        cpus,
        memoryMiB,
        diskGiB,
        tpm,
        start: true,
        ...(idleMinutes ? { idleMinutes } : {}),
        ...(windows && isoVolume ? { isoVolume } : {}),
        ...(windows && productKey.trim() ? { productKey } : {}),
        ...(windows && kmsHost.trim() ? { kmsHost } : {})
    };
    const check = useMemo(() => createSchema.safeParse(input), [JSON.stringify(input)]); // eslint-disable-line react-hooks/exhaustive-deps
    const fieldError = (field: string) => (check.success ? null : check.error.issues.find((issue) => issue.path[0] === field) ?? null);
    const nameError = name.trim() && fieldError("name") ? t("create.nameRule") : null;
    const keyError = productKey.trim() && fieldError("productKey") ? t("create.productKeyRule") : null;
    const kmsError = kmsHost.trim() && fieldError("kmsHost") ? t("create.kmsRule") : null;

    const submit = async () => {
        if (!check.success || working) return;
        setWorking(true);
        setError(null);
        const answer = await actions.createAction(check.data);
        setWorking(false);
        if (!answer.ok) return setError(answer.error);
        await onCreated();
    };

    const importReady = isoImportSchema.safeParse({ connectionId: connection.id, name: importName, url: importUrl }).success;
    const startImport = async () => {
        if (!importReady) return;
        const answer = await actions.importIsoAction({ connectionId: connection.id, name: importName, url: importUrl });
        if (!answer.ok) return setError(answer.error);
        setImportName("");
        setImportUrl("");
        await loadIso();
    };

    const number = (value: string, fallback: number) => (Number.isFinite(Number(value)) ? Math.round(Number(value)) : fallback);

    return (
        <Dialog open onOpenChange={(next) => !next && !working && onClose()}>
            <DialogContent className="max-h-[90vh] w-[min(40rem,calc(100vw-2rem))] max-w-none overflow-y-auto">
                <DialogHeader>
                    <DialogTitle>{t("create.title")}</DialogTitle>
                    <DialogDescription className="truncate">{t("create.on", { name: connection.name })}</DialogDescription>
                </DialogHeader>
                <div className="flex flex-col gap-4">
                    {connections.length > 1 && (
                        <label className="flex flex-col gap-1 text-sm">
                            <span>{t("connections.pick")}</span>
                            <Select
                                value={connection.id}
                                onValueChange={(value) => onPick(connections.find((one) => one.id === value) ?? connection)}
                                aria-label={t("connections.pick")}
                                options={connections.map((one) => ({ value: one.id, label: one.name }))}
                            />
                        </label>
                    )}
                    <label className="flex flex-col gap-1 text-sm">
                        <span>{t("create.image")}</span>
                        <Select
                            value={image}
                            onValueChange={setImage}
                            aria-label={t("create.image")}
                            options={CATALOG.map((one) => ({
                                value: one.id,
                                disabled: Boolean(one.unavailable),
                                label: one.unavailable ? t("create.needsMac", { name: one.label }) : one.label
                            }))}
                        />
                    </label>
                    <label className="flex flex-col gap-1 text-sm">
                        <span>
                            {t("create.name")} <span aria-hidden>*</span>
                        </span>
                        <Input value={name} maxLength={63} onChange={(event) => setName(event.target.value)} aria-invalid={Boolean(nameError)} placeholder="web-1" />
                        {nameError && <span className="text-danger-ink">{nameError}</span>}
                    </label>
                    {entry.container && (
                        <label className="flex flex-col gap-1 text-sm">
                            <span>{t("create.kind")}</span>
                            <Select
                                value={kind}
                                onValueChange={(value) => setKind(value as typeof kind)}
                                aria-label={t("create.kind")}
                                options={[
                                    { value: "virtual-machine", label: t("machines.vm") },
                                    { value: "container", label: t("machines.container") }
                                ]}
                            />
                        </label>
                    )}
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                        <label className="flex flex-col gap-1 text-sm">
                            <span>{t("create.cpus")}</span>
                            <Input type="number" min={LIMITS.cpus.min} max={LIMITS.cpus.max} value={cpus} onChange={(event) => setCpus(number(event.target.value, cpus))} />
                        </label>
                        <label className="flex flex-col gap-1 text-sm">
                            <span>{t("create.memory")}</span>
                            <Input type="number" min={LIMITS.memoryMiB.min} step={256} value={memoryMiB} onChange={(event) => setMemoryMiB(number(event.target.value, memoryMiB))} />
                        </label>
                        <label className="flex flex-col gap-1 text-sm">
                            <span>{t("create.disk")}</span>
                            <Input type="number" min={LIMITS.diskGiB.min} value={diskGiB} onChange={(event) => setDiskGiB(number(event.target.value, diskGiB))} />
                        </label>
                    </div>
                    {!check.success && (fieldError("cpus") || fieldError("memoryMiB") || fieldError("diskGiB")) && <p className="text-sm text-danger-ink">{t("create.sizeRule")}</p>}
                    <label className="flex flex-col gap-1 text-sm">
                        <span>{t("settings.idle")}</span>
                        <Select
                            value={idleMinutes === null ? "never" : String(idleMinutes)}
                            onValueChange={(value) => setIdleMinutes(value === "never" ? null : Number(value))}
                            aria-label={t("settings.idle")}
                            options={[{ value: "never", label: t("settings.never") }, ...IDLE_CHOICES.map((one) => ({ value: String(one), label: waitLabel(t, one) }))]}
                        />
                        <span className="text-xs text-muted-foreground">{t("settings.idleHint")}</span>
                    </label>
                    {windows && (
                        <section className="flex flex-col gap-3 rounded-md border border-border p-3">
                            <h3 className="text-sm font-medium">{t("windows.title")}</h3>
                            <p className="text-sm text-muted-foreground">{t("windows.hint")}</p>
                            {iso === null ? null : iso.volumes.length > 0 ? (
                                <label className="flex flex-col gap-1 text-sm">
                                    <span>
                                        {t("windows.iso")} <span aria-hidden>*</span>
                                    </span>
                                    <Select value={isoVolume} onValueChange={setIsoVolume} aria-label={t("windows.iso")} options={iso.volumes.map((one) => ({ value: one.name, label: one.name }))} />
                                </label>
                            ) : (
                                <p className="text-sm">{t("windows.noIso")}</p>
                            )}
                            <div className="grid grid-cols-1 gap-2 sm:grid-cols-[10rem_1fr_auto]">
                                <Input value={importName} onChange={(event) => setImportName(event.target.value)} placeholder={t("windows.importName")} aria-label={t("windows.importName")} />
                                <Input value={importUrl} onChange={(event) => setImportUrl(event.target.value)} placeholder="https://" aria-label={t("windows.importUrl")} />
                                <Button variant="outline" onClick={() => void startImport()} aria-disabled={!importReady}>
                                    {t("windows.import")}
                                </Button>
                            </div>
                            {iso?.imports.map((one) => (
                                <p key={one.id} className="truncate text-xs text-muted-foreground" title={one.name}>
                                    {t(one.status === "running" ? "windows.importing" : one.failed ? "windows.importFailed" : "windows.imported", { name: one.name })}
                                </p>
                            ))}
                            <div className="flex items-center justify-between gap-3 text-sm">
                                <span>{t("windows.tpm")}</span>
                                <Switch checked={tpm} onChange={setTpm} aria-label={t("windows.tpm")} />
                            </div>
                            <label className="flex flex-col gap-1 text-sm">
                                <span>{t("windows.productKey")}</span>
                                {/* i18n-ignore: the shape of a product key */}
                                <Input value={productKey} onChange={(event) => setProductKey(event.target.value)} placeholder="XXXXX-XXXXX-XXXXX-XXXXX-XXXXX" autoComplete="off" />
                                {keyError && <span className="text-danger-ink">{keyError}</span>}
                            </label>
                            <label className="flex flex-col gap-1 text-sm">
                                <span>{t("windows.kmsHost")}</span>
                                <Input value={kmsHost} onChange={(event) => setKmsHost(event.target.value)} placeholder="kms.example.internal" />
                                {kmsError && <span className="text-danger-ink">{kmsError}</span>}
                            </label>
                            <p className="text-xs text-muted-foreground">{t("windows.activation")}</p>
                        </section>
                    )}
                    {error && (
                        <p role="alert" className="text-sm text-danger-ink">
                            {error}
                        </p>
                    )}
                </div>
                <DialogFooter>
                    <Button variant="outline" onClick={onClose} disabled={working}>
                        {t("cancel")}
                    </Button>
                    <Button onClick={() => void submit()} aria-disabled={!check.success || working} disabled={working}>
                        {working ? t("create.working") : t("create.submit")}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
