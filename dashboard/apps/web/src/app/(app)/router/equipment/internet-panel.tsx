"use client";

/**
 * A MikroTik router's name on the internet (IP Cloud) and UPnP: the switch, the
 * interfaces it works between, and the ports devices opened through it. UPnP
 * starts off, and turning it on says what it lets devices do.
 */

import * as reads from "../reads";
import { useState } from "react";
import * as ui from "@polaris/ui";
import * as actions from "./ip-actions";
import { SwitchRow } from "./ip-shared";
import { Field } from "../router-field";
import { Cloud, Loader2, X } from "lucide-react";
import { ReadFailure } from "../read-failure";
import { useConfirm } from "@/components/confirm-dialog";
import { useVpnRead } from "@/app/(app)/vpn/use-vpn-read";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { MAX_INTERNAL } from "@/lib/router/equipment/ros-internet";
import type { InternetView } from "@/lib/router/equipment/ros-ip-service";

type Upnp = NonNullable<InternetView["upnp"]>;

export function InternetPanel({ routerId }: { routerId: string }) {
    const t = useTranslations("router");
    const read = useVpnRead(
        `router:equipment:internet:${routerId}`,
        () => reads.readInternetAction({ routerId }),
        t("errors.generic")
    );
    const [confirm, confirmElement] = useConfirm();
    const [busy, setBusy] = useState<string | null>(null);
    const view = read.data?.view ?? null;

    async function run(key: string, call: () => Promise<{ error?: string }>) {
        setBusy(key);
        const answer = await call().catch(() => ({ error: t("errors.generic") }));
        setBusy(null);
        if (answer.error !== undefined) await confirm({ title: answer.error, alert: true });
        read.reload();
    }

    async function setUpnp(next: {
        enabled: boolean;
        internal: string[];
        external: string | null;
    }) {
        if (next.enabled && !view?.upnp?.enabled) {
            const yes = await confirm({
                title: t("ipServices.upnp.confirmTitle"),
                description: t("ipServices.upnp.risk"),
                confirmLabel: t("ipServices.upnp.confirm")
            });
            if (!yes) return;
        }
        await run("upnp", () => actions.setUpnpAction({ routerId, ...next }));
    }

    return (
        <ui.Card>
            <ui.CardHeader className="flex min-w-0 flex-row items-center gap-2">
                <Cloud className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                <ui.CardTitle className="min-w-0 flex-1 truncate">
                    {t("ipServices.internet.title")}
                </ui.CardTitle>
            </ui.CardHeader>
            <ui.CardBody className="flex min-w-0 flex-col gap-5">
                <ReadFailure error={read.error} onRetry={read.reload} />
                {view === null ? (
                    read.error ? null : (
                        <ui.Skeleton className="h-32 w-full" />
                    )
                ) : (
                    <>
                        {view.cloud ? (
                            <section className="flex min-w-0 flex-col gap-2">
                                <SwitchRow
                                    label={t("ipServices.cloud.title")}
                                    hint={t("ipServices.cloud.hint")}
                                    value={view.cloud.enabled}
                                    disabled={busy === "cloud"}
                                    onChange={(enabled) =>
                                        void run("cloud", () =>
                                            actions.setCloudAction({ routerId, enabled })
                                        )
                                    }
                                />
                                {view.cloud.enabled ? (
                                    <dl className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-sm">
                                        <dt className="text-muted-foreground">
                                            {t("ipServices.cloud.name")}
                                        </dt>
                                        <dd className="truncate font-mono" title={view.cloud.name}>
                                            {view.cloud.name || t("ipServices.cloud.waiting")}
                                        </dd>
                                        <dt className="text-muted-foreground">
                                            {t("ipServices.cloud.address")}
                                        </dt>
                                        <dd className="truncate font-mono">
                                            {view.cloud.address || t("ipServices.cloud.waiting")}
                                        </dd>
                                    </dl>
                                ) : null}
                            </section>
                        ) : (
                            <p className="text-sm text-muted-foreground">
                                {t("ipServices.cloud.missing")}
                            </p>
                        )}
                        {view.upnp ? (
                            <UpnpSection
                                upnp={view.upnp}
                                busy={busy === "upnp"}
                                onSave={(next) => void setUpnp(next)}
                            />
                        ) : (
                            <p className="text-sm text-muted-foreground">
                                {t("ipServices.upnp.missing")}
                            </p>
                        )}
                    </>
                )}
            </ui.CardBody>
            {confirmElement}
        </ui.Card>
    );
}

function UpnpSection({
    upnp,
    busy,
    onSave
}: {
    upnp: Upnp;
    busy: boolean;
    onSave: (next: { enabled: boolean; internal: string[]; external: string | null }) => void;
}) {
    const t = useTranslations("router");
    const [internal, setInternal] = useState<string[]>(upnp.internal);
    const [external, setExternal] = useState(upnp.external ?? "");
    const choices = upnp.choices.map((one) => ({ value: one, label: one }));
    const addable = choices.filter((one) => !internal.includes(one.value));
    const ready = internal.length > 0 && external !== "" && !internal.includes(external);
    const dirty =
        [...internal].sort().join(",") !== [...upnp.internal].sort().join(",") ||
        external !== (upnp.external ?? "");
    const send = (enabled: boolean) => onSave({ enabled, internal, external: external || null });
    return (
        <section className="flex min-w-0 flex-col gap-3">
            <SwitchRow
                label={t("ipServices.upnp.title")}
                hint={t("ipServices.upnp.hint")}
                value={upnp.enabled}
                disabled={busy || (!upnp.enabled && !ready)}
                onChange={send}
            />
            {!upnp.enabled ? (
                <p className="text-xs text-muted-foreground">{t("ipServices.upnp.risk")}</p>
            ) : null}
            <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
                <Field
                    id="upnp-internal"
                    label={`${t("ipServices.upnp.internal")} *`}
                    hint={t("ipServices.upnp.internalHint")}
                >
                    <div className="flex min-w-0 flex-col gap-2">
                        {internal.length > 0 ? (
                            <ul className="flex min-w-0 flex-col divide-y divide-border rounded-md border border-border">
                                {internal.map((name) => (
                                    <li
                                        key={name}
                                        className="flex min-w-0 items-center gap-2 py-1 ps-3 pe-1"
                                    >
                                        <span
                                            className="min-w-0 flex-1 truncate font-mono text-sm"
                                            title={name}
                                        >
                                            {name}
                                        </span>
                                        <ui.Button
                                            type="button"
                                            size="sm"
                                            variant="ghost"
                                            aria-label={t("ipServices.upnp.removeInternal", {
                                                name
                                            })}
                                            title={t("ipServices.upnp.removeInternal", { name })}
                                            onClick={() =>
                                                setInternal((now) =>
                                                    now.filter((one) => one !== name)
                                                )
                                            }
                                        >
                                            <X className="size-4" aria-hidden />
                                        </ui.Button>
                                    </li>
                                ))}
                            </ul>
                        ) : null}
                        {internal.length < MAX_INTERNAL && addable.length > 0 ? (
                            <ui.Select
                                id="upnp-internal"
                                aria-label={t("ipServices.upnp.addInternal")}
                                value=""
                                placeholder={t("ipServices.upnp.addInternal")}
                                onValueChange={(value) =>
                                    value && setInternal((now) => [...now, value])
                                }
                                options={addable}
                            />
                        ) : null}
                    </div>
                </Field>
                <Field
                    id="upnp-external"
                    label={`${t("ipServices.upnp.external")} *`}
                    hint={t("ipServices.upnp.externalHint")}
                    error={internal.includes(external) ? t("ipServices.upnp.same") : ""}
                >
                    <ui.Select
                        id="upnp-external"
                        aria-label={t("ipServices.upnp.external")}
                        value={external}
                        placeholder={t("ipServices.upnp.pick")}
                        onValueChange={setExternal}
                        options={choices}
                    />
                </Field>
            </div>
            {upnp.enabled && dirty ? (
                <div className="flex min-w-0 justify-end">
                    <ui.Button
                        size="sm"
                        aria-disabled={!ready || busy}
                        onClick={() => ready && !busy && send(true)}
                    >
                        {busy ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
                        {t("save")}
                    </ui.Button>
                </div>
            ) : null}
            {upnp.enabled ? (
                <div className="flex min-w-0 flex-col gap-1">
                    <h4 className="text-sm font-medium">{t("ipServices.upnp.mappings")}</h4>
                    {upnp.mappings.length === 0 ? (
                        <p className="text-sm text-muted-foreground">
                            {t("ipServices.upnp.noMappings")}
                        </p>
                    ) : (
                        <ul className="flex min-w-0 flex-col divide-y divide-border">
                            {upnp.mappings.map((one) => (
                                <li
                                    key={
                                        one.id ||
                                        `${one.protocol}:${one.externalPort}:${one.clientIp}`
                                    }
                                    className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-0.5 py-1.5"
                                >
                                    <span className="w-24 shrink-0 font-mono text-xs">
                                        {one.protocol.toUpperCase()} {one.externalPort}
                                    </span>
                                    <span
                                        className="min-w-0 flex-1 basis-48 truncate text-sm"
                                        title={one.clientName || one.clientIp}
                                    >
                                        {one.clientName || one.clientIp}
                                    </span>
                                    <span className="min-w-0 truncate font-mono text-xs text-muted-foreground">
                                        {one.clientIp}:{one.clientPort}
                                    </span>
                                </li>
                            ))}
                        </ul>
                    )}
                </div>
            ) : null}
        </section>
    );
}
