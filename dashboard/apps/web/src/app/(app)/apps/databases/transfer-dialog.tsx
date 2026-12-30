"use client";

/**
 * Moving a database's data somewhere else: into a new database Polaris runs, or
 * into one already in the list, whoever runs it.
 *
 * What happens to the destination is said before the button that does it, and
 * so is what a copy cannot carry - what is written to the source once it began.
 */

import * as ui from "@polaris/ui";
import { useMemo, useState } from "react";
import { whereText } from "@/lib/data/words";
import { ArrowRight, Loader2 } from "lucide-react";
import { transferTargets } from "./connection-list";
import { PagedPicker } from "@/components/paged-picker";
import { DbEngineIcon } from "@/components/db-engine-icon";
import type { DataConnectionView } from "@/lib/data/connections";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { startTransferAction, transferPlacesAction } from "./data-actions";

export function TransferDialog({
    source,
    connections,
    onClose,
    onStarted
}: {
    source: DataConnectionView;
    /** Every database in the list, to offer the ones this one's data fits in. */
    connections: readonly DataConnectionView[];
    onClose: () => void;
    onStarted: () => void;
}) {
    const t = useTranslations("databases");
    const tc = useTranslations("common");
    const targets = useMemo(() => transferTargets(source, connections), [source, connections]);
    const [mode, setMode] = useState<"new" | "existing">("new");
    const [place, setPlace] = useState<string | null>(null);
    const [name, setName] = useState(source.name.slice(0, 63));
    const [into, setInto] = useState("");
    const [agreed, setAgreed] = useState(false);
    const [starting, setStarting] = useState(false);
    const [error, setError] = useState("");

    const target = targets.find((entry) => entry.id === into) ?? null;
    const ready = mode === "new" ? Boolean(place && name.trim()) : Boolean(target && agreed);

    const start = async () => {
        if (!ready || starting) return;
        setStarting(true);
        setError("");
        const result = await startTransferAction({
            fromId: source.id,
            to:
                mode === "new"
                    ? { environmentId: place, name: name.trim() }
                    : { connectionId: into },
            confirm: true
        });
        setStarting(false);
        if (result.error) return setError(result.error);
        onStarted();
        onClose();
    };

    return (
        <ui.Dialog open onOpenChange={(open) => !open && onClose()}>
            <ui.DialogContent className="max-w-lg">
                <ui.DialogHeader>
                    <ui.DialogTitle>{t("transfer.title")}</ui.DialogTitle>
                    <ui.DialogDescription>{t("transfer.body")}</ui.DialogDescription>
                </ui.DialogHeader>
                <div className="flex min-w-0 flex-col gap-4">
                    <div className="flex min-w-0 items-center gap-2 rounded-md border border-border px-3 py-2 text-sm">
                        <DbEngineIcon engine={source.engine} className="size-5 shrink-0" />
                        <span className="min-w-0 truncate font-medium" title={source.name}>
                            {source.name}
                        </span>
                        <ArrowRight className="size-4 shrink-0 text-muted-foreground" />
                        <span className="min-w-0 truncate text-muted-foreground">
                            {mode === "new"
                                ? name.trim() || t("transfer.new")
                                : (target?.name ?? t("transfer.choose"))}
                        </span>
                    </div>

                    <ui.RadioGroup
                        variant="card"
                        aria-label={t("transfer.where")}
                        value={mode}
                        onValueChange={(next) => setMode(next as "new" | "existing")}
                        options={[
                            {
                                value: "new",
                                label: t("transfer.new"),
                                description: t("transfer.newHint")
                            },
                            {
                                value: "existing",
                                label: t("transfer.existing"),
                                description: t("transfer.existingHint")
                            }
                        ]}
                    />

                    {mode === "new" ? (
                        <>
                            <div className="flex flex-col gap-1 text-sm">
                                <span className="font-medium">{t("transfer.place")}</span>
                                <PagedPicker
                                    read={transferPlacesAction}
                                    scope={{}}
                                    cache="transfer-places"
                                    value={place}
                                    onValueChange={(id) => setPlace(id || null)}
                                    placeholder={t("transfer.pickPlace")}
                                    searchPlaceholder={t("transfer.searchPlace")}
                                    emptyText={t("transfer.noPlaces")}
                                    aria-label={t("transfer.place")}
                                />
                            </div>
                            <label className="flex flex-col gap-1 text-sm">
                                <span className="font-medium">{t("transfer.name")}</span>
                                <ui.Input
                                    value={name}
                                    maxLength={63}
                                    autoComplete="off"
                                    onChange={(event) => setName(event.target.value)}
                                />
                            </label>
                        </>
                    ) : targets.length === 0 ? (
                        <p className="text-sm text-muted-foreground">{t("transfer.noTargets")}</p>
                    ) : (
                        <>
                            <label className="flex flex-col gap-1 text-sm">
                                <span className="font-medium">{t("transfer.into")}</span>
                                <ui.Select
                                    aria-label={t("transfer.into")}
                                    value={into}
                                    placeholder={t("transfer.choose")}
                                    onValueChange={(next) => {
                                        setInto(next);
                                        setAgreed(false);
                                    }}
                                    options={targets.map((entry) => ({
                                        value: entry.id,
                                        label: `${entry.name} - ${whereText(t, entry.where)}`
                                    }))}
                                />
                            </label>
                            {target && (
                                <label className="flex items-start gap-2 rounded-md border border-warning-edge bg-warning-soft px-3 py-2 text-sm text-warning-ink">
                                    <ui.Checkbox
                                        className="mt-0.5"
                                        checked={agreed}
                                        onChange={(event) => setAgreed(event.target.checked)}
                                    />
                                    <span className="min-w-0">
                                        {t("transfer.replaces", { name: target.name })}
                                    </span>
                                </label>
                            )}
                        </>
                    )}

                    <p className="text-xs text-muted-foreground">{t("transfer.meanwhile")}</p>

                    {error && (
                        <p role="alert" className="text-sm text-danger">
                            {error}
                        </p>
                    )}

                    <div className="flex flex-wrap justify-end gap-2">
                        <ui.DialogClose asChild>
                            <ui.Button variant="ghost">{tc("actions.cancel")}</ui.Button>
                        </ui.DialogClose>
                        <ui.Button onClick={() => void start()} disabled={!ready || starting}>
                            {starting && <Loader2 className="size-4 animate-spin" />}
                            {t("transfer.start")}
                        </ui.Button>
                    </div>
                </div>
            </ui.DialogContent>
        </ui.Dialog>
    );
}
