"use client";

/**
 * What can be done to one device from its sheet: name it, block it, fix its
 * address, cap its speed. Each change is written to the router with its undo
 * waiting there until the router has answered again, so a button here is safe to
 * press; the sheet says what is happening and the list reads the router again once
 * it is done.
 */

import { useState } from "react";
import * as ui from "@polaris/ui";
import * as actions from "./actions";
import { Field } from "../router-field";
import { useConfirm } from "@/components/confirm-dialog";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { Client } from "@/lib/router/equipment/clients/merge";
import { Ban, Gauge, Loader2, Pin, Save, ShieldCheck } from "lucide-react";

/** The most a cap can be, in megabits a second either way. */
const LIMIT = { min: 1, max: 10_000 } as const;

/** A whole number in range, or null while it is empty or not one. */
function mbps(text: string): number | null {
    if (!/^\d{1,5}$/.test(text.trim())) return null;
    const value = Number(text);
    return value >= LIMIT.min && value <= LIMIT.max ? value : null;
}

export function ClientActions({
    routerId,
    client,
    onChanged
}: {
    routerId: string;
    client: Client;
    /** Called once a change has been made, so the list reads the router again. */
    onChanged: () => void;
}) {
    const t = useTranslations("router");
    const toast = ui.useToast();
    const [confirm, confirmElement] = useConfirm();
    const [busy, setBusy] = useState<string | null>(null);
    const [name, setName] = useState(client.customName);
    const [down, setDown] = useState(client.limit ? String(client.limit.down) : "");
    const [up, setUp] = useState(client.limit ? String(client.limit.up) : "");

    async function run(
        key: string,
        call: () => Promise<{ error?: string }>,
        done: string
    ): Promise<void> {
        setBusy(key);
        const answer = await call().catch(() => ({ error: t("errors.generic") }));
        setBusy(null);
        if (answer.error !== undefined) await confirm({ title: answer.error, alert: true });
        else toast.show({ title: done });
        onChanged();
    }

    async function block() {
        const yes = await confirm({
            title: t("devices.actions.blockTitle"),
            description: t("devices.actions.blockBody"),
            confirmLabel: t("devices.actions.block"),
            danger: true
        });
        if (yes)
            await run(
                "block",
                () => actions.blockClientAction({ routerId, mac: client.mac, blocked: true }),
                t("devices.actions.blocked")
            );
    }

    const downValue = mbps(down);
    const upValue = mbps(up);
    const limitIncomplete = down.trim() === "" || up.trim() === "";
    const limitInvalid = !limitIncomplete && (downValue === null || upValue === null);
    const limitSame =
        client.limit !== null && client.limit.down === downValue && client.limit.up === upValue;
    const nameChanged = name.trim() !== client.customName;
    const working = busy !== null;
    const spinner = <Loader2 className="size-4 animate-spin" aria-hidden />;

    return (
        <section className="flex min-w-0 flex-col gap-4">
            {confirmElement}
            <h3 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                {t("devices.actions.title")}
            </h3>
            <form
                className="flex min-w-0 flex-col gap-2"
                onSubmit={(event) => {
                    event.preventDefault();
                    if (nameChanged && !working)
                        void run(
                            "name",
                            () => actions.renameClientAction({ routerId, mac: client.mac, name }),
                            t("devices.actions.saved")
                        );
                }}
            >
                <Field
                    id="client-name"
                    label={t("devices.actions.name")}
                    hint={t("devices.actions.nameHint")}
                >
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                        <ui.Input
                            id="client-name"
                            className="min-w-40 flex-1"
                            value={name}
                            maxLength={64}
                            placeholder={client.hostName || t("devices.actions.namePlaceholder")}
                            onChange={(event) => setName(event.target.value)}
                        />
                        <ui.Button
                            size="sm"
                            type="submit"
                            disabled={!nameChanged || working}
                            aria-disabled={!nameChanged || working}
                        >
                            {busy === "name" ? spinner : <Save className="size-4" aria-hidden />}
                            {t("devices.actions.save")}
                        </ui.Button>
                    </div>
                </Field>
            </form>

            <div className="flex min-w-0 flex-col gap-1">
                <div className="flex min-w-0 flex-wrap gap-2">
                    {client.blocked ? (
                        <ui.Button
                            size="sm"
                            variant="outline"
                            disabled={working}
                            onClick={() =>
                                void run(
                                    "block",
                                    () =>
                                        actions.blockClientAction({
                                            routerId,
                                            mac: client.mac,
                                            blocked: false
                                        }),
                                    t("devices.actions.unblocked")
                                )
                            }
                        >
                            {busy === "block" ? (
                                spinner
                            ) : (
                                <ShieldCheck className="size-4" aria-hidden />
                            )}
                            {t("devices.actions.unblock")}
                        </ui.Button>
                    ) : (
                        <ui.Button
                            size="sm"
                            variant="outline"
                            disabled={working}
                            onClick={() => void block()}
                        >
                            {busy === "block" ? spinner : <Ban className="size-4" aria-hidden />}
                            {t("devices.actions.block")}
                        </ui.Button>
                    )}
                    <ui.Button
                        size="sm"
                        variant="outline"
                        disabled={working}
                        onClick={() =>
                            void run(
                                "fixed",
                                () =>
                                    actions.fixedClientAction({
                                        routerId,
                                        mac: client.mac,
                                        fixed: !client.fixed
                                    }),
                                client.fixed
                                    ? t("devices.actions.fixedReleased")
                                    : t("devices.actions.fixedMade")
                            )
                        }
                    >
                        {busy === "fixed" ? spinner : <Pin className="size-4" aria-hidden />}
                        {client.fixed
                            ? t("devices.actions.fixedRelease")
                            : t("devices.actions.fixedMake")}
                    </ui.Button>
                </div>
                <p className="text-xs text-muted-foreground">{t("devices.actions.fixedHint")}</p>
            </div>

            <div className="flex min-w-0 flex-col gap-2">
                <h4 className="text-sm font-medium">{t("devices.actions.limitTitle")}</h4>
                <p className="text-xs text-muted-foreground">
                    {client.limit
                        ? t("devices.actions.limitNow", {
                              down: client.limit.down,
                              up: client.limit.up
                          })
                        : t("devices.actions.limitHint")}
                </p>
                <div className="flex min-w-0 flex-wrap items-start gap-2">
                    <Field
                        id="client-down"
                        label={t("devices.actions.down")}
                        error={limitInvalid && downValue === null ? t("devices.actions.badLimit") : null}
                    >
                        <ui.Input
                            id="client-down"
                            className="w-32"
                            inputMode="numeric"
                            value={down}
                            maxLength={5}
                            onChange={(event) => setDown(event.target.value)}
                        />
                    </Field>
                    <Field
                        id="client-up"
                        label={t("devices.actions.up")}
                        error={limitInvalid && upValue === null ? t("devices.actions.badLimit") : null}
                    >
                        <ui.Input
                            id="client-up"
                            className="w-32"
                            inputMode="numeric"
                            value={up}
                            maxLength={5}
                            onChange={(event) => setUp(event.target.value)}
                        />
                    </Field>
                </div>
                <div className="flex min-w-0 flex-wrap gap-2">
                    <ui.Button
                        size="sm"
                        disabled={
                            working ||
                            limitIncomplete ||
                            limitInvalid ||
                            limitSame ||
                            downValue === null ||
                            upValue === null
                        }
                        onClick={() =>
                            void run(
                                "limit",
                                () =>
                                    actions.limitClientAction({
                                        routerId,
                                        mac: client.mac,
                                        limit: { down: downValue!, up: upValue! }
                                    }),
                                t("devices.actions.limitApplied")
                            )
                        }
                    >
                        {busy === "limit" ? spinner : <Gauge className="size-4" aria-hidden />}
                        {t("devices.actions.limitApply")}
                    </ui.Button>
                    {client.limit ? (
                        <ui.Button
                            size="sm"
                            variant="outline"
                            disabled={working}
                            onClick={() => {
                                setDown("");
                                setUp("");
                                void run(
                                    "unlimit",
                                    () =>
                                        actions.limitClientAction({
                                            routerId,
                                            mac: client.mac,
                                            limit: null
                                        }),
                                    t("devices.actions.limitRemoved")
                                );
                            }}
                        >
                            {busy === "unlimit" ? spinner : null}
                            {t("devices.actions.limitRemove")}
                        </ui.Button>
                    ) : null}
                </div>
            </div>
            {working ? (
                <p className="text-xs text-muted-foreground" role="status">
                    {t("devices.actions.working")}
                </p>
            ) : null}
        </section>
    );
}
