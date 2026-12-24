"use client";

/**
 * Where game servers keep their worlds: the default for new ones, which NAS
 * locations their owners may pick, and whether owners pick at all.
 *
 * The NAS locations are Polaris's, added in Management > Storage; this card
 * only chooses among them, and points there when there are none yet.
 */

import Link from "next/link";
import { Loader2 } from "lucide-react";
import { useGameText } from "../game-text";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import type { AppHostTypes } from "@polaris/app-host";
import { saveStoragePolicyAction } from "./storage-policy-actions";
import { Button, Card, CardBody, Checkbox, Select, Switch, cn, settingType } from "@polaris/ui";

type StoragePolicy = AppHostTypes["StoragePolicy"];
type StorageMode = StoragePolicy["defaultMode"];

/** A policy's default as one select value: `server`, `park:<id>` or `nas:<id>`. */
export function defaultValue(policy: StoragePolicy): string {
    return policy.defaultMode === "server" || !policy.defaultConnectionId
        ? "server"
        : `${policy.defaultMode}:${policy.defaultConnectionId}`;
}

export function samePolicy(left: StoragePolicy, right: StoragePolicy): boolean {
    const allowed = (policy: StoragePolicy) =>
        policy.allowedConnectionIds === null
            ? null
            : [...policy.allowedConnectionIds].sort().join(",");
    return (
        defaultValue(left) === defaultValue(right) &&
        left.ownersChoose === right.ownersChoose &&
        allowed(left) === allowed(right)
    );
}

export function StoragePolicyCard({
    policy,
    nas,
    outOfReach
}: {
    policy: StoragePolicy;
    nas: { id: string; name: string }[];
    outOfReach: string[];
}) {
    const t = useGameText("games");
    const router = useRouter();
    const [draft, setDraft] = useState<StoragePolicy>(policy);
    const [pending, setPending] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [saved, setSaved] = useState(false);
    useEffect(() => setDraft(policy), [policy]);

    const options = useMemo(
        () => [
            { value: "server", label: t("adminSettings.storage.server") },
            ...nas.flatMap((location) => [
                {
                    value: `park:${location.id}`,
                    label: t("adminSettings.storage.park", { nas: location.name })
                },
                {
                    value: `nas:${location.id}`,
                    label: t("adminSettings.storage.nas", { nas: location.name })
                }
            ])
        ],
        [nas, t]
    );

    const save = async () => {
        setPending(true);
        setError(null);
        setSaved(false);
        try {
            const result = await saveStoragePolicyAction(draft);
            if (result.error) return setError(result.error);
            setSaved(true);
            router.refresh();
        } catch {
            setError(t("adminSettings.errors.saveFailed"));
        } finally {
            setPending(false);
        }
    };

    const allowed = (id: string) =>
        draft.allowedConnectionIds === null || draft.allowedConnectionIds.includes(id);
    const toggleAllowed = (id: string, on: boolean) => {
        const current = draft.allowedConnectionIds ?? nas.map((location) => location.id);
        const next = on ? [...new Set([...current, id])] : current.filter((value) => value !== id);
        setSaved(false);
        setDraft({ ...draft, allowedConnectionIds: next.length === nas.length ? null : next });
    };

    return (
        <Card>
            <CardBody className={cn(settingType.body, "flex flex-col gap-4")}>
                <h2 className="text-sm font-medium">{t("adminSettings.storage.title")}</h2>
                <label className="flex flex-col gap-1">
                    <span className="font-medium">{t("adminSettings.storage.default")}</span>
                    <Select
                        value={defaultValue(draft)}
                        onValueChange={(value) => {
                            const [mode, id] = value.split(":") as [StorageMode, string?];
                            setSaved(false);
                            setDraft({
                                ...draft,
                                defaultMode: mode,
                                defaultConnectionId: id ?? null
                            });
                        }}
                        aria-label={t("adminSettings.storage.default")}
                        options={options}
                    />
                    <span className={settingType.hint}>
                        {t("adminSettings.storage.defaultHint")}
                    </span>
                </label>
                {outOfReach.length > 0 ? (
                    <p className={cn(settingType.small, "break-words text-warning-ink")}>
                        {t("adminSettings.storage.outOfReach", {
                            count: outOfReach.length,
                            servers: outOfReach.join(", ")
                        })}
                    </p>
                ) : null}
                <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                        <p className="font-medium">{t("adminSettings.storage.ownersChoose")}</p>
                        <p className={settingType.hint}>
                            {draft.ownersChoose
                                ? t("adminSettings.storage.ownersChooseOn")
                                : t("adminSettings.storage.ownersChooseOff")}
                        </p>
                    </div>
                    <Switch
                        checked={draft.ownersChoose}
                        onChange={(checked) => {
                            setSaved(false);
                            setDraft({ ...draft, ownersChoose: checked });
                        }}
                        aria-label={t("adminSettings.storage.ownersChoose")}
                    />
                </div>
                {nas.length > 0 ? (
                    <fieldset className="flex flex-col gap-2">
                        <legend className="mb-1 font-medium">
                            {t("adminSettings.storage.allowed")}
                        </legend>
                        {nas.map((location) => (
                            <label key={location.id} className="flex min-w-0 items-center gap-2">
                                <Checkbox
                                    checked={allowed(location.id)}
                                    onChange={(event) =>
                                        toggleAllowed(location.id, event.target.checked)
                                    }
                                />
                                <span className="truncate" title={location.name}>
                                    {location.name}
                                </span>
                            </label>
                        ))}
                    </fieldset>
                ) : (
                    <p className={settingType.hint}>
                        {t("adminSettings.storage.noNas")}{" "}
                        <Link
                            href="/admin/storage"
                            className="text-foreground underline underline-offset-2"
                        >
                            {t("adminSettings.storage.openStorage")}
                        </Link>
                    </p>
                )}
                {error ? (
                    <p role="alert" className={settingType.error}>
                        {error}
                    </p>
                ) : null}
                <div className="flex flex-wrap items-center justify-end gap-3">
                    {saved ? (
                        <span className={settingType.hint}>{t("adminSettings.storage.saved")}</span>
                    ) : null}
                    <Button
                        size="sm"
                        disabled={pending || samePolicy(draft, policy)}
                        onClick={() => void save()}
                    >
                        {pending ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
                        {t("adminSettings.storage.save")}
                    </Button>
                </div>
            </CardBody>
        </Card>
    );
}
