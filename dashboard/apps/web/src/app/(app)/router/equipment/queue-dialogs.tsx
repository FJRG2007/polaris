"use client";

/**
 * The two dialogs of the Queues panel: the full editor of a simple queue (target,
 * limits, burst, schedule) and the plain speed cap of one device. A device's cap
 * is the Clients screen's own record, written through its action, so there is one
 * source of truth for it.
 */

import { useState } from "react";
import * as ui from "@polaris/ui";
import { Field } from "../router-field";
import { findListed } from "@/lib/list-entry";
import { AlreadyListed } from "@/components/already-listed";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { DAYS, type Day } from "@/lib/router/equipment/clients/shapes";
import { customQueueSchema, type QueueRow } from "@/lib/router/equipment/queues";

const toNumber = (text: string): number | null => (text.trim() === "" ? null : Number(text));

function NumberInput({
    id,
    value,
    onChange,
    placeholder
}: {
    id: string;
    value: string;
    onChange: (value: string) => void;
    placeholder?: string;
}) {
    return (
        <ui.Input
            id={id}
            inputMode="numeric"
            className="font-mono"
            value={value}
            placeholder={placeholder}
            onChange={(event) => onChange(event.target.value.replace(/[^0-9]/g, ""))}
        />
    );
}

const megabits = (bits: number | null) => (bits === null ? "" : String(Math.round(bits / 1e6)));

export function QueueDialog({
    routerId,
    row,
    listed,
    busy,
    onClose,
    onShow,
    onCloseAutoFocus,
    onSave
}: {
    routerId: string;
    /** The queue being changed; null for a new one. */
    row: QueueRow | null;
    /** Every queue the panel holds: a name the router already has is refused as typed. */
    listed: readonly QueueRow[];
    busy: boolean;
    onClose: () => void;
    /** Closes the dialog on the queue that already has the name typed. */
    onShow: (existing: QueueRow) => void;
    onCloseAutoFocus: (event: Event) => void;
    onSave: (input: unknown) => void;
}) {
    const t = useTranslations("router");
    const [name, setName] = useState(row?.name ?? "");
    const [targets, setTargets] = useState(row?.targets.join(", ") ?? "");
    const [down, setDown] = useState(megabits(row?.maxDown ?? null));
    const [up, setUp] = useState(megabits(row?.maxUp ?? null));
    const [atDown, setAtDown] = useState(megabits(row?.guaranteedDown ?? null));
    const [atUp, setAtUp] = useState(megabits(row?.guaranteedUp ?? null));
    const [burst, setBurst] = useState(row?.burst !== null && row?.burst !== undefined);
    const [burstDown, setBurstDown] = useState(megabits(row?.burst?.down ?? null));
    const [burstUp, setBurstUp] = useState(megabits(row?.burst?.up ?? null));
    const [burstTime, setBurstTime] = useState(String(row?.burst?.seconds ?? 10));
    const [scheduled, setScheduled] = useState(
        row?.schedule !== null && row?.schedule !== undefined
    );
    const [days, setDays] = useState<Day[]>(
        (row?.schedule?.days as Day[] | undefined) ?? [...DAYS]
    );
    const [from, setFrom] = useState(row?.schedule?.from ?? "08:00");
    const [to, setTo] = useState(row?.schedule?.to ?? "18:00");
    const [disabled, setDisabled] = useState(row?.disabled ?? false);
    const [shown, setShown] = useState(false);

    const candidate = {
        routerId,
        ...(row ? { id: row.id } : {}),
        name,
        targets: targets
            .split(/[\s,]+/)
            .map((one) => one.trim())
            .filter(Boolean),
        down: toNumber(down),
        up: toNumber(up),
        guaranteedDown: toNumber(atDown),
        guaranteedUp: toNumber(atUp),
        burst: burst
            ? { down: toNumber(burstDown), up: toNumber(burstUp), seconds: toNumber(burstTime) }
            : null,
        schedule: scheduled ? { days, from, to } : null,
        disabled
    };
    const checked = customQueueSchema.safeParse(candidate);
    const problems = new Set(
        checked.success ? [] : checked.error.issues.map((issue) => String(issue.path[0]))
    );
    const repeated = findListed(
        listed.filter((one) => !(row && one.kind === row.kind && one.id === row.id)),
        name,
        (one) => one.name,
        (value) => value.trim()
    );
    const complete =
        name.trim() !== "" && targets.trim() !== "" && down !== "" && up !== "" && !repeated;
    const issue = (field: string, message: string) =>
        shown && problems.has(field) ? message : undefined;

    function submit() {
        if (!complete || !checked.success) return setShown(true);
        onSave(checked.data);
    }

    return (
        <ui.Dialog open onOpenChange={(open) => !open && onClose()}>
            <ui.DialogContent onCloseAutoFocus={onCloseAutoFocus}>
                <ui.DialogHeader>
                    <ui.DialogTitle>
                        {row ? t("queues.editTitle") : t("queues.addTitle")}
                    </ui.DialogTitle>
                    <ui.DialogDescription>{t("queues.editBody")}</ui.DialogDescription>
                </ui.DialogHeader>
                <div className="flex min-w-0 flex-col gap-3">
                    <Field
                        id="queue-name"
                        label={`${t("queues.name")} *`}
                        error={
                            repeated ? (
                                <AlreadyListed
                                    name={repeated.name}
                                    onShow={() => onShow(repeated)}
                                />
                            ) : (
                                issue("name", t("queues.badName"))
                            )
                        }
                    >
                        <ui.Input
                            id="queue-name"
                            value={name}
                            maxLength={32}
                            onChange={(event) => setName(event.target.value)}
                        />
                    </Field>
                    <Field
                        id="queue-targets"
                        label={`${t("queues.targets")} *`}
                        hint={t("queues.targetsHint")}
                        error={issue("targets", t("queues.badTarget"))}
                    >
                        <ui.Input
                            id="queue-targets"
                            className="font-mono"
                            value={targets}
                            placeholder="10.20.30.0/24"
                            onChange={(event) => setTargets(event.target.value)}
                        />
                    </Field>
                    <div className="grid min-w-0 grid-cols-2 gap-3">
                        <Field
                            id="queue-down"
                            label={`${t("queues.down")} *`}
                            error={issue("down", t("queues.badRate"))}
                        >
                            <NumberInput id="queue-down" value={down} onChange={setDown} />
                        </Field>
                        <Field
                            id="queue-up"
                            label={`${t("queues.up")} *`}
                            error={issue("up", t("queues.badRate"))}
                        >
                            <NumberInput id="queue-up" value={up} onChange={setUp} />
                        </Field>
                        <Field
                            id="queue-at-down"
                            label={t("queues.guaranteedDown")}
                            hint={t("queues.guaranteedHint")}
                            error={issue("guaranteedDown", t("queues.badGuarantee"))}
                        >
                            <NumberInput id="queue-at-down" value={atDown} onChange={setAtDown} />
                        </Field>
                        <Field id="queue-at-up" label={t("queues.guaranteedUp")}>
                            <NumberInput id="queue-at-up" value={atUp} onChange={setAtUp} />
                        </Field>
                    </div>
                    <div className="flex min-w-0 items-center justify-between gap-3">
                        <div className="min-w-0">
                            <p className="text-sm font-medium">{t("queues.burst")}</p>
                            <p className="text-xs text-muted-foreground">{t("queues.burstHint")}</p>
                        </div>
                        <ui.Switch
                            checked={burst}
                            onChange={setBurst}
                            aria-label={t("queues.burst")}
                        />
                    </div>
                    {burst ? (
                        <div className="grid min-w-0 grid-cols-3 gap-3">
                            <Field id="burst-down" label={t("queues.down")}>
                                <NumberInput
                                    id="burst-down"
                                    value={burstDown}
                                    onChange={setBurstDown}
                                />
                            </Field>
                            <Field id="burst-up" label={t("queues.up")}>
                                <NumberInput id="burst-up" value={burstUp} onChange={setBurstUp} />
                            </Field>
                            <Field id="burst-time" label={t("queues.burstSeconds")}>
                                <NumberInput
                                    id="burst-time"
                                    value={burstTime}
                                    onChange={setBurstTime}
                                />
                            </Field>
                            {issue("burst", t("queues.badBurst")) ? (
                                <p role="alert" className="col-span-3 text-xs text-danger">
                                    {t("queues.badBurst")}
                                </p>
                            ) : null}
                        </div>
                    ) : null}
                    <div className="flex min-w-0 items-center justify-between gap-3">
                        <div className="min-w-0">
                            <p className="text-sm font-medium">{t("queues.schedule")}</p>
                            <p className="text-xs text-muted-foreground">
                                {t("queues.scheduleHint")}
                            </p>
                        </div>
                        <ui.Switch
                            checked={scheduled}
                            onChange={setScheduled}
                            aria-label={t("queues.schedule")}
                        />
                    </div>
                    {scheduled ? (
                        <div className="flex min-w-0 flex-col gap-2">
                            <div className="flex min-w-0 flex-wrap gap-1">
                                {DAYS.map((day) => (
                                    <ui.Button
                                        key={day}
                                        size="sm"
                                        type="button"
                                        variant={days.includes(day) ? "primary" : "outline"}
                                        aria-pressed={days.includes(day)}
                                        onClick={() =>
                                            setDays((now) =>
                                                now.includes(day)
                                                    ? now.filter((one) => one !== day)
                                                    : [...now, day]
                                            )
                                        }
                                    >
                                        {t(`queues.days.${day}`)}
                                    </ui.Button>
                                ))}
                            </div>
                            <div className="grid min-w-0 grid-cols-2 gap-3">
                                <Field id="queue-from" label={t("queues.from")}>
                                    <ui.Input
                                        id="queue-from"
                                        type="time"
                                        value={from}
                                        onChange={(event) => setFrom(event.target.value)}
                                    />
                                </Field>
                                <Field id="queue-to" label={t("queues.to")}>
                                    <ui.Input
                                        id="queue-to"
                                        type="time"
                                        value={to}
                                        onChange={(event) => setTo(event.target.value)}
                                    />
                                </Field>
                            </div>
                            {issue("schedule", t("queues.badSchedule")) ? (
                                <p role="alert" className="text-xs text-danger">
                                    {t("queues.badSchedule")}
                                </p>
                            ) : null}
                        </div>
                    ) : null}
                    <div className="flex min-w-0 items-center justify-between gap-3">
                        <p className="text-sm font-medium">{t("queues.paused")}</p>
                        <ui.Switch
                            checked={disabled}
                            onChange={setDisabled}
                            aria-label={t("queues.paused")}
                        />
                    </div>
                </div>
                <ui.DialogFooter>
                    <ui.Button variant="outline" onClick={onClose}>
                        {t("cancel")}
                    </ui.Button>
                    <ui.Button aria-disabled={busy || !complete} onClick={submit}>
                        {t("save")}
                    </ui.Button>
                </ui.DialogFooter>
            </ui.DialogContent>
        </ui.Dialog>
    );
}

/** A device's cap: the same rate the Clients screen sets, changed from here. */
export function CapDialog({
    row,
    busy,
    onClose,
    onSave
}: {
    row: QueueRow;
    busy: boolean;
    onClose: () => void;
    onSave: (limit: { down: number; up: number }) => void;
}) {
    const t = useTranslations("router");
    const [down, setDown] = useState(megabits(row.maxDown));
    const [up, setUp] = useState(megabits(row.maxUp));
    const ok = (value: string) => Number.isInteger(Number(value)) && Number(value) >= 1;
    const valid = ok(down) && ok(up);
    return (
        <ui.Dialog open onOpenChange={(open) => !open && onClose()}>
            <ui.DialogContent>
                <ui.DialogHeader>
                    <ui.DialogTitle>{t("queues.capTitle")}</ui.DialogTitle>
                    <ui.DialogDescription>{t("queues.capBody")}</ui.DialogDescription>
                </ui.DialogHeader>
                <div className="grid min-w-0 grid-cols-2 gap-3">
                    <Field id="cap-down" label={`${t("queues.down")} *`}>
                        <NumberInput id="cap-down" value={down} onChange={setDown} />
                    </Field>
                    <Field id="cap-up" label={`${t("queues.up")} *`}>
                        <NumberInput id="cap-up" value={up} onChange={setUp} />
                    </Field>
                </div>
                <ui.DialogFooter>
                    <ui.Button variant="outline" onClick={onClose}>
                        {t("cancel")}
                    </ui.Button>
                    <ui.Button
                        aria-disabled={busy || !valid}
                        onClick={() => valid && onSave({ down: Number(down), up: Number(up) })}
                    >
                        {t("save")}
                    </ui.Button>
                </ui.DialogFooter>
            </ui.DialogContent>
        </ui.Dialog>
    );
}
