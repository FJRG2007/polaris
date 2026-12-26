"use client";

/**
 * Timed access: a person or device gets the internet from one date and time to
 * another, optionally only at set hours of the week, and it ends on its own - the
 * router does it, so it holds with Polaris off. Times are the router's own clock,
 * which the screen shows. Before it starts and after it ends the device keeps the
 * local network and has no internet.
 */

import * as reads from "../../reads";
import { useState } from "react";
import * as ui from "@polaris/ui";
import { Clock, Plus, Trash2 } from "lucide-react";
import { Field } from "@/app/(app)/router/router-field";
import { useConfirm } from "@/components/confirm-dialog";
import { useVpnRead } from "@/app/(app)/vpn/use-vpn-read";
import * as actions from "@/app/(app)/router/access-actions";
import { DAYS } from "@/lib/router/equipment/clients/shapes";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { GrantView, NetworkAccessView } from "@/lib/router/equipment/access/service";
import { grantInputSchema } from "@/lib/router/equipment/access/shapes";

type Day = (typeof DAYS)[number];

/** The refusals the schema gives, each with its sentence. */
const ERRORS = ["badTime", "badRange", "badMac", "badDays", "tooLong", "badText"] as const;

/** `2026-12-20T09:30` plus whole days, as the same kind of stamp. */
function plusDays(stamp: string, days: number): string {
    const date = new Date(`${stamp}:00Z`);
    date.setUTCDate(date.getUTCDate() + days);
    return date.toISOString().slice(0, 16);
}

export function TimedAccess({ routerId, networkId }: { routerId: string; networkId: string }) {
    const t = useTranslations("router");
    const toast = ui.useToast();
    const [confirm, confirmElement] = useConfirm();
    // Named, or the compiler may take the refusal's shape as the answer's.
    const grants = useVpnRead<{ grants: GrantView[]; clock: string | null }>(
        `router:grants:${routerId}`,
        () => reads.listGrantsAction(routerId),
        t("errors.generic")
    );
    const known = useVpnRead<NetworkAccessView>(
        `router:access:${routerId}:${networkId}`,
        () => reads.readNetworkAccessAction({ routerId, networkId }),
        t("errors.generic")
    );
    const [adding, setAdding] = useState(false);
    const list = grants.data?.grants ?? null;
    const suggestions = [
        ...(known.data?.waiting ?? []),
        ...(known.data?.approved ?? []),
        ...(known.data?.refusedKind ?? [])
    ]
        .slice(0, 8)
        .map((row) => ({ mac: row.mac, name: row.name || row.vendor || row.mac }));

    async function remove(grant: GrantView) {
        const yes = await confirm({
            title: t("access.timed.removeTitle"),
            description: t("access.timed.removeBody"),
            confirmLabel: t("access.timed.remove"),
            danger: true
        });
        if (!yes) return;
        const answer = await actions
            .removeGrantAction({ routerId, id: grant.id })
            .catch(() => ({ error: t("errors.generic") }));
        if (answer.error !== undefined) await confirm({ title: answer.error, alert: true });
        else toast.show({ title: t("access.timed.removed") });
        grants.reload();
    }

    return (
        <section className="flex min-w-0 flex-col gap-3 rounded-lg border border-border p-4">
            <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
                <div className="flex min-w-0 flex-col gap-1">
                    <h3 className="text-base font-semibold">{t("access.timed.title")}</h3>
                    <p className="text-sm text-muted-foreground">{t("access.timed.intro")}</p>
                </div>
                <ui.Button size="sm" onClick={() => setAdding(true)}>
                    <Plus aria-hidden="true" />
                    {t("access.timed.add")}
                </ui.Button>
            </div>
            {grants.data?.clock === null ? (
                <p role="status" className="text-xs text-warning">
                    {t("access.timed.clockUnknown")}
                </p>
            ) : null}
            {list === null ? (
                grants.error ? (
                    <p role="alert" className="text-sm text-danger">
                        {grants.error}
                    </p>
                ) : (
                    <ui.Skeleton className="h-16 w-full" />
                )
            ) : list.length === 0 ? (
                <ui.EmptyState bare title={t("access.timed.empty")} />
            ) : (
                <ul className="flex min-w-0 flex-col divide-y divide-border rounded-lg border border-border">
                    {list.map((grant) => (
                        <li
                            key={grant.id}
                            className="flex min-w-0 flex-wrap items-center gap-3 px-3 py-2"
                        >
                            <Clock className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                            <div className="flex min-w-0 flex-1 basis-56 flex-col">
                                <span className="truncate text-sm font-medium">
                                    {grant.label || grant.name || grant.mac}
                                </span>
                                <span className="text-xs text-muted-foreground">
                                    {t("access.timed.range", {
                                        start: grant.start.replace("T", " "),
                                        end: grant.end.replace("T", " ")
                                    })}
                                    {grant.hours
                                        ? ` - ${t("access.timed.hoursSummary", {
                                              days: grant.hours.days
                                                  .map((day) => t(`devices.access.dayNames.${day}`))
                                                  .join(", "),
                                              from: grant.hours.from,
                                              to: grant.hours.to
                                          })}`
                                        : ""}
                                </span>
                            </div>
                            <ui.Badge>{t(`access.timed.states.${grant.state}`)}</ui.Badge>
                            <ui.Button
                                size="icon-xs"
                                variant="ghost"
                                aria-label={t("access.timed.remove")}
                                title={t("access.timed.remove")}
                                onClick={() => void remove(grant)}
                            >
                                <Trash2 aria-hidden="true" />
                            </ui.Button>
                        </li>
                    ))}
                </ul>
            )}
            {adding ? (
                <GrantDialog
                    routerId={routerId}
                    clock={grants.data?.clock ?? null}
                    suggestions={suggestions}
                    onClose={() => setAdding(false)}
                    onSaved={() => {
                        setAdding(false);
                        toast.show({ title: t("access.timed.saved") });
                        grants.reload();
                    }}
                />
            ) : null}
            {confirmElement}
        </section>
    );
}

function GrantDialog({
    routerId,
    clock,
    suggestions,
    onClose,
    onSaved
}: {
    routerId: string;
    clock: string | null;
    suggestions: readonly { mac: string; name: string }[];
    onClose: () => void;
    onSaved: () => void;
}) {
    const t = useTranslations("router");
    const [confirm, confirmElement] = useConfirm();
    const [mac, setMac] = useState("");
    const [label, setLabel] = useState("");
    const [start, setStart] = useState(clock ?? "");
    const [end, setEnd] = useState(clock ? plusDays(clock, 1) : "");
    const [weekly, setWeekly] = useState(false);
    const [days, setDays] = useState<readonly Day[]>(["mon", "tue", "wed", "thu", "fri"]);
    const [from, setFrom] = useState("08:00");
    const [to, setTo] = useState("15:00");
    const [busy, setBusy] = useState(false);
    const [touched, setTouched] = useState(false);

    const parsed = grantInputSchema.safeParse({
        routerId,
        mac,
        label,
        start,
        end,
        hours: weekly ? { days: [...days], from, to } : null
    });
    const issue = (path: string) =>
        touched
            ? parsed.success
                ? undefined
                : parsed.error.issues.find((one) => one.path.join(".").startsWith(path))?.message
            : undefined;
    const say = (message: string | undefined) =>
        message ? t(`access.timed.errors.${ERRORS.find((one) => one === message) ?? "badText"}`) : undefined;

    async function save(confirmSelf = false) {
        setTouched(true);
        if (!parsed.success || busy) return;
        setBusy(true);
        const answer = await actions
            .saveGrantAction({ ...parsed.data, confirmSelf })
            .catch(() => ({ error: t("errors.generic"), code: undefined }));
        setBusy(false);
        if (answer.error === undefined) return onSaved();
        if (answer.code === "clientSelf" && !confirmSelf) {
            const yes = await confirm({
                title: t("access.self.title"),
                description: t("access.timed.selfBody"),
                confirmLabel: t("access.self.confirm"),
                danger: true
            });
            if (yes) return save(true);
            return;
        }
        await confirm({ title: answer.error, alert: true });
    }

    return (
        <ui.Dialog open onOpenChange={(next) => (next ? undefined : onClose())}>
            <ui.DialogContent className="max-w-lg">
                <ui.DialogHeader>
                    <ui.DialogTitle>{t("access.timed.add")}</ui.DialogTitle>
                    <ui.DialogDescription>{t("access.timed.dialogIntro")}</ui.DialogDescription>
                </ui.DialogHeader>
                <div className="flex min-w-0 flex-col gap-4">
                    <Field
                        id="grant-mac"
                        label={t("access.timed.device")}
                        error={say(issue("mac"))}
                        hint={t("access.timed.deviceHint")}
                    >
                        <ui.Input
                            id="grant-mac"
                            value={mac}
                            onChange={(event) => setMac(event.target.value)}
                            placeholder="AA:BB:CC:DD:EE:FF"
                            autoComplete="off"
                        />
                        {suggestions.length > 0 ? (
                            <div className="flex min-w-0 flex-wrap gap-1.5 pt-1">
                                {suggestions.map((one) => (
                                    <ui.Button
                                        key={one.mac}
                                        size="xs"
                                        variant="outline"
                                        onClick={() => setMac(one.mac)}
                                        title={one.mac}
                                    >
                                        <span className="max-w-40 truncate">{one.name}</span>
                                    </ui.Button>
                                ))}
                            </div>
                        ) : null}
                    </Field>
                    <Field id="grant-label" label={t("access.timed.label")} error={say(issue("label"))}>
                        <ui.Input
                            id="grant-label"
                            value={label}
                            maxLength={64}
                            onChange={(event) => setLabel(event.target.value)}
                        />
                    </Field>
                    <div className="grid min-w-0 gap-3 sm:grid-cols-2">
                        <Field id="grant-start" label={t("access.timed.start")} error={say(issue("start"))}>
                            <ui.DateInput
                                id="grant-start"
                                mode="datetime"
                                value={start}
                                onValueChange={setStart}
                                clearable={false}
                            />
                        </Field>
                        <Field id="grant-end" label={t("access.timed.end")} error={say(issue("end"))}>
                            <ui.DateInput
                                id="grant-end"
                                mode="datetime"
                                value={end}
                                onValueChange={setEnd}
                                clearable={false}
                            />
                        </Field>
                    </div>
                    <p className="text-xs text-muted-foreground">
                        {clock
                            ? t("access.timed.clockNow", { time: clock.replace("T", " ") })
                            : t("access.timed.clockUnknown")}
                    </p>
                    <label className="flex min-w-0 items-center gap-3">
                        <ui.Switch
                            checked={weekly}
                            onChange={setWeekly}
                            aria-label={t("access.timed.weekly")}
                        />
                        <span className="text-sm font-medium">{t("access.timed.weekly")}</span>
                    </label>
                    {weekly ? (
                        <div className="flex min-w-0 flex-col gap-3 ps-1">
                            <div className="flex flex-wrap gap-1.5" role="group" aria-label={t("devices.access.days")}>
                                {DAYS.map((day) => {
                                    const on = days.includes(day);
                                    return (
                                        <ui.Button
                                            key={day}
                                            size="sm"
                                            variant={on ? "secondary" : "outline"}
                                            aria-pressed={on}
                                            onClick={() =>
                                                setDays(on ? days.filter((one) => one !== day) : [...days, day])
                                            }
                                        >
                                            {t(`devices.access.dayNames.${day}`)}
                                        </ui.Button>
                                    );
                                })}
                            </div>
                            <div className="grid min-w-0 gap-3 sm:grid-cols-2">
                                <Field id="grant-from" label={t("devices.access.from")} error={say(issue("hours"))}>
                                    <ui.DateInput
                                        id="grant-from"
                                        mode="time"
                                        value={from}
                                        onValueChange={setFrom}
                                        clearable={false}
                                    />
                                </Field>
                                <Field id="grant-to" label={t("devices.access.to")}>
                                    <ui.DateInput
                                        id="grant-to"
                                        mode="time"
                                        value={to}
                                        onValueChange={setTo}
                                        clearable={false}
                                    />
                                </Field>
                            </div>
                        </div>
                    ) : null}
                    <p className="text-xs text-muted-foreground">{t("access.timed.routerEnds")}</p>
                </div>
                <ui.DialogFooter>
                    <ui.Button variant="ghost" onClick={onClose}>
                        {t("access.timed.cancel")}
                    </ui.Button>
                    <ui.Button onClick={() => void save()} disabled={busy}>
                        {t("access.timed.save")}
                    </ui.Button>
                </ui.DialogFooter>
            </ui.DialogContent>
            {confirmElement}
        </ui.Dialog>
    );
}
