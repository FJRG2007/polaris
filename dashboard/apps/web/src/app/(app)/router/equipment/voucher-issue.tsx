"use client";

/** The form that makes new codes, and the sources whose time spans become codes. */

import { useState } from "react";
import * as ui from "@polaris/ui";
import { Plus } from "lucide-react";
import { Field } from "../router-field";
import * as actions from "./portal-actions";
import { dataLabel } from "./voucher-labels";
import { DurationField } from "./duration-field";
import { useVpnRead } from "@/app/(app)/vpn/use-vpn-read";
import type { VoucherView } from "@/lib/router/portal/service";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { MAX_VOUCHER_DEVICES, MAX_VOUCHERS_PER_BATCH, voucherBatchSchema } from "@/lib/router/portal/schema";

const TIME_LIMITS = [30, 60, 120, 240, 480, 1440, 4320, 10080];
const DATA_LIMITS = [null, 100, 500, 1024, 5120, 10240];
/** Days a code stays valid, as the minutes the duration field counts in. */
const VALIDITY = [1, 3, 7, 14, 30, 90].map((days) => days * 1440);

export function VoucherIssueForm({
    routerId,
    networkId,
    onIssued,
    onCancel
}: {
    routerId: string;
    networkId: string;
    /** The codes made, and a sentence about them when there is more to say. */
    onIssued: (vouchers: VoucherView[], said: string | null) => void;
    onCancel: () => void;
}) {
    const t = useTranslations("router");
    const ref = { r: routerId, n: networkId };
    // One code, the usual case; several only when asked for.
    const [several, setSeveral] = useState(false);
    const [count, setCount] = useState("10");
    const [minutes, setMinutes] = useState<number | null>(null);
    const [megabytes, setMegabytes] = useState<number | null>(null);
    const [devices, setDevices] = useState("1");
    const [validity, setValidity] = useState(7 * 1440);
    const [label, setLabel] = useState("");
    const [assignedName, setAssignedName] = useState("");
    const [assignedContact, setAssignedContact] = useState("");
    // When the codes start working, as typed (this browser's time zone); empty is at once.
    const [startsAt, setStartsAt] = useState("");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const sources = useVpnRead(
        "router:portal:slot-sources",
        () => actions.slotSourcesAction(),
        t("errors.generic")
    );

    const batch = voucherBatchSchema.safeParse({
        ...ref,
        count: several ? Number(count.replace(/\D/g, "")) || 0 : 1,
        limitMinutes: minutes,
        limitMegabytes: megabytes,
        devices: Number(devices.replace(/\D/g, "")) || 0,
        validDays: Math.ceil(validity / 1440),
        startsAt: startsAt ? new Date(startsAt).toISOString() : null,
        label,
        assignedName,
        assignedContact
    });
    const bad = (field: string) =>
        !batch.success && batch.error.issues.some((one) => one.path[0] === field);

    async function make(
        task: () => Promise<{ error?: string; vouchers?: VoucherView[] }>,
        said: (count: number) => string | null
    ) {
        if (busy) return;
        setBusy(true);
        setError(null);
        try {
            const answer = await task();
            if (answer.error !== undefined) return setError(answer.error);
            const made = answer.vouchers ?? [];
            onIssued(made, said(made.length));
        } catch {
            setError(t("errors.generic"));
        } finally {
            setBusy(false);
        }
    }

    return (
        <div className="flex min-w-0 flex-col gap-3">
            <form
                className="grid min-w-0 grid-cols-1 gap-4 rounded-md border border-border bg-background p-4 sm:grid-cols-3"
                onSubmit={(event) => {
                    event.preventDefault();
                    if (batch.success)
                        void make(
                            () => actions.issueVouchersAction(batch.data),
                            () => null
                        );
                }}
            >
                <label className="flex min-w-0 items-center gap-2 text-sm sm:col-span-3">
                    <ui.Switch checked={several} onChange={setSeveral} aria-label={t("portal.several")} />
                    <span className="min-w-0">{t("portal.several")}</span>
                </label>
                {several ? (
                    <Field
                        id="vc-count"
                        label={`${t("portal.count")} *`}
                        error={bad("count") ? t("portal.errors.badCount", { max: MAX_VOUCHERS_PER_BATCH }) : null}
                    >
                        <ui.Input
                            id="vc-count"
                            inputMode="numeric"
                            value={count}
                            onChange={(event) => setCount(event.target.value)}
                        />
                    </Field>
                ) : null}
                <DurationField
                    id="vc-time"
                    label={t("portal.timeLimit")}
                    error={minutes !== null && minutes < 1 ? t("portal.errors.badLength") : null}
                    value={minutes}
                    presets={TIME_LIMITS}
                    allowNone
                    onChange={setMinutes}
                />
                <Field id="vc-data" label={t("portal.dataLimit")}>
                    <ui.Select
                        id="vc-data"
                        aria-label={t("portal.dataLimit")}
                        value={String(megabytes)}
                        onValueChange={(next) =>
                            setMegabytes(next === "null" ? null : Number(next))
                        }
                        options={DATA_LIMITS.map((one) => ({
                            value: String(one),
                            label: one === null ? t("portal.noLimit") : dataLabel(one, t)
                        }))}
                    />
                </Field>
                <Field
                    id="vc-devices"
                    label={t("portal.devices")}
                    hint={t("portal.devicesHint")}
                    error={
                        bad("devices")
                            ? t("portal.errors.badDevices", { max: MAX_VOUCHER_DEVICES })
                            : null
                    }
                >
                    <ui.Input
                        id="vc-devices"
                        inputMode="numeric"
                        value={devices}
                        onChange={(event) => setDevices(event.target.value)}
                    />
                </Field>
                <DurationField
                    id="vc-days"
                    label={t("portal.validFor")}
                    hint={t("portal.validForHint")}
                    error={validity < 1440 ? t("portal.errors.badLength") : null}
                    value={validity}
                    presets={VALIDITY}
                    allowNone={false}
                    units={["d"]}
                    onChange={(next) => setValidity(next ?? 7 * 1440)}
                />
                <Field id="vc-start" label={t("portal.startsAt")} hint={t("portal.startsAtHint")}>
                    <ui.DateInput
                        id="vc-start"
                        mode="datetime"
                        value={startsAt}
                        onValueChange={setStartsAt}
                        min={new Date(Date.now() - new Date().getTimezoneOffset() * 60_000)
                            .toISOString()
                            .slice(0, 16)}
                    />
                </Field>
                <Field id="vc-name" label={t("portal.assignedTo")}>
                    <ui.Input
                        id="vc-name"
                        maxLength={80}
                        value={assignedName}
                        onChange={(event) => setAssignedName(event.target.value)}
                    />
                </Field>
                <Field
                    id="vc-contact"
                    label={t("portal.contact")}
                    error={bad("assignedContact") ? t("portal.errors.badContact") : null}
                >
                    <ui.Input
                        id="vc-contact"
                        maxLength={254}
                        value={assignedContact}
                        onChange={(event) => setAssignedContact(event.target.value)}
                    />
                </Field>
                <Field id="vc-label" label={t("portal.label")} hint={t("portal.labelHint")}>
                    <ui.Input
                        id="vc-label"
                        maxLength={40}
                        value={label}
                        onChange={(event) => setLabel(event.target.value)}
                    />
                </Field>
                <div className="flex min-w-0 flex-wrap justify-end gap-2 sm:col-span-3">
                    <ui.Button type="button" variant="ghost" onClick={onCancel}>
                        {t("portal.back")}
                    </ui.Button>
                    <ui.Button type="submit" aria-disabled={!batch.success || busy}>
                        <Plus aria-hidden />
                        {several ? t("portal.issue") : t("portal.issueOne")}
                    </ui.Button>
                </div>
            </form>
            {error ? (
                <p role="alert" className="text-xs text-danger">
                    {error}
                </p>
            ) : null}
            {(sources.data?.sources ?? []).map((one) => (
                <div
                    key={one.app}
                    className="flex min-w-0 flex-wrap items-center gap-2 rounded-md border border-border p-2 text-sm"
                >
                    <span className="min-w-0 flex-1">
                        {t("portal.slotsFrom", { name: one.name })}
                    </span>
                    <ui.Button
                        type="button"
                        size="sm"
                        variant="secondary"
                        disabled={busy}
                        onClick={() =>
                            void make(
                                () =>
                                    actions.issueSlotVouchersAction({ ...ref, source: one.app }),
                                (made) => t("portal.slotsMade", { count: made })
                            )
                        }
                    >
                        <Plus aria-hidden />
                        {t("portal.slotsMake")}
                    </ui.Button>
                </div>
            ))}
        </div>
    );
}
