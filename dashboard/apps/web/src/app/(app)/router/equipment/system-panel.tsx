"use client";

/**
 * A MikroTik router's System area: its health, name and clock, the people who can
 * sign in to it, its software, its backups and its log. Each part is read when its
 * tab opens, and every change is an administrator's.
 */

import { useState } from "react";
import * as ui from "@polaris/ui";
import { Field } from "../router-field";
import { SystemLog } from "./system-log";
import { formatBytes } from "@polaris/core";
import * as actions from "./system-actions";
import { SystemUsers } from "./system-users";
import { ReadFailure } from "../read-failure";
import { NoticeLine, type Notice } from "./system-notice";
import { SystemUpdates } from "./system-updates";
import { SystemBackups } from "./system-backups";
import { useVpnRead } from "@/app/(app)/vpn/use-vpn-read";
import { useTranslations } from "@/components/i18n/i18n-provider";
import {
    clockSchema,
    identitySchema,
    MAX_NTP_SERVERS,
    type SystemHealth
} from "@/lib/router/equipment/system";

const TABS = ["overview", "users", "updates", "backups", "log"] as const;
type Tab = (typeof TABS)[number];

export function SystemPanel({ routerId }: { routerId: string }) {
    const t = useTranslations("router");
    const [tab, setTab] = useState<Tab>("overview");
    return (
        <section className="flex min-w-0 flex-col gap-2">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
                <h3 className="text-sm font-medium">{t("equipment.system.title")}</h3>
                <ui.SegmentedControl
                    size="sm"
                    aria-label={t("equipment.system.title")}
                    value={tab}
                    onValueChange={setTab}
                    options={TABS.map((one) => ({
                        value: one,
                        label: t(`equipment.system.tabs.${one}`)
                    }))}
                />
            </div>
            <div className="flex min-w-0 flex-col gap-3 rounded-md border border-border p-3">
                {tab === "overview" ? <Overview routerId={routerId} /> : null}
                {tab === "users" ? <SystemUsers routerId={routerId} /> : null}
                {tab === "updates" ? <SystemUpdates routerId={routerId} /> : null}
                {tab === "backups" ? <SystemBackups routerId={routerId} /> : null}
                {tab === "log" ? <SystemLog routerId={routerId} /> : null}
            </div>
        </section>
    );
}

function Overview({ routerId }: { routerId: string }) {
    const t = useTranslations("router");
    const read = useVpnRead(
        `router:system:${routerId}`,
        () => actions.readSystemAction({ routerId }),
        t("errors.generic")
    );
    const view = read.data?.view ?? null;
    return (
        <>
            <ReadFailure error={read.error} onRetry={read.reload} />
            {view === null ? (
                read.error ? null : (
                    <ui.Skeleton className="h-24 w-full" />
                )
            ) : (
                <>
                    <HealthCard health={view.health} />
                    <div className="grid min-w-0 grid-cols-1 gap-4 lg:grid-cols-2">
                        <IdentityForm
                            routerId={routerId}
                            name={view.identity}
                            onSaved={(name) =>
                                read.set((now) =>
                                    now ? { view: { ...now.view, identity: name } } : now!
                                )
                            }
                        />
                        <ClockForm routerId={routerId} clock={view.clock} onSaved={read.reload} />
                    </div>
                </>
            )}
        </>
    );
}

function Figure({
    label,
    value,
    percent
}: {
    label: string;
    value: string;
    percent?: number | null;
}) {
    return (
        <div className="flex min-w-0 flex-col px-3 py-2">
            <span className="text-xs text-muted-foreground">{label}</span>
            <span className="truncate text-sm font-medium tabular-nums" title={value}>
                {value || "-"}
            </span>
            {percent != null ? (
                <span aria-hidden className="mt-1 h-1 overflow-hidden rounded-full bg-muted">
                    <span
                        className="block h-full rounded-full bg-primary"
                        style={{ width: `${Math.min(100, Math.max(0, percent))}%` }}
                    />
                </span>
            ) : null}
        </div>
    );
}

function ratio(
    used: number | null,
    total: number | null
): { text: string; percent: number | null } {
    if (used === null || !total) return { text: "", percent: null };
    return { text: `${formatBytes(used)} / ${formatBytes(total)}`, percent: (used / total) * 100 };
}

function HealthCard({ health }: { health: SystemHealth }) {
    const t = useTranslations("router");
    const memory = ratio(health.memoryUsed, health.memoryTotal);
    const disk = ratio(health.diskUsed, health.diskTotal);
    return (
        <div className="grid min-w-0 grid-cols-2 divide-border rounded-md border border-border bg-background sm:grid-cols-3 lg:grid-cols-4">
            <Figure label={t("equipment.model")} value={health.board} />
            <Figure label={t("equipment.version")} value={health.version} />
            <Figure label={t("equipment.uptime")} value={health.uptime} />
            <Figure
                label={t("equipment.cpu")}
                value={health.cpuLoad === null ? "" : `${health.cpuLoad}%`}
                percent={health.cpuLoad}
            />
            <Figure label={t("equipment.memory")} value={memory.text} percent={memory.percent} />
            <Figure label={t("equipment.system.disk")} value={disk.text} percent={disk.percent} />
            {health.temperature !== null ? (
                <Figure
                    label={t("equipment.system.temperature")}
                    value={`${health.temperature} °C`}
                />
            ) : null}
            {health.voltage !== null ? (
                <Figure label={t("equipment.system.voltage")} value={`${health.voltage} V`} />
            ) : null}
            {health.serial ? (
                <Figure label={t("equipment.system.serial")} value={health.serial} />
            ) : null}
        </div>
    );
}

function IdentityForm({
    routerId,
    name,
    onSaved
}: {
    routerId: string;
    name: string;
    onSaved: (name: string) => void;
}) {
    const t = useTranslations("router");
    const [value, setValue] = useState(name);
    const [busy, setBusy] = useState(false);
    const [notice, setNotice] = useState<Notice>(null);
    const dirty = value.trim() !== name;
    const parsed = identitySchema.safeParse({ routerId, name: value });
    const problem =
        value.trim() !== "" && !parsed.success
            ? t(`equipment.system.problems.${parsed.error.issues[0]?.message ?? "badIdentity"}`)
            : null;
    async function save() {
        if (!dirty || !parsed.success || busy) return;
        setBusy(true);
        const answer = await actions
            .setIdentityAction({ routerId, name: value })
            .catch(() => ({ error: t("errors.generic") }));
        setBusy(false);
        if (answer.error !== undefined) return setNotice({ tone: "danger", text: answer.error });
        onSaved(answer.name);
        setValue(answer.name);
        setNotice({ tone: "success", text: t("equipment.system.saved") });
    }
    return (
        <div className="flex min-w-0 flex-col gap-2">
            <Field
                id="system-identity"
                label={`${t("equipment.system.identity")} *`}
                error={problem}
                hint={t("equipment.system.identityHint")}
            >
                <div className="flex min-w-0 gap-2">
                    <ui.Input
                        id="system-identity"
                        value={value}
                        maxLength={63}
                        aria-invalid={problem !== null}
                        onChange={(event) => setValue(event.target.value)}
                    />
                    <ui.Button
                        size="sm"
                        aria-disabled={!dirty || !parsed.success || busy}
                        onClick={() => void save()}
                    >
                        {t("save")}
                    </ui.Button>
                </div>
            </Field>
            <NoticeLine notice={notice} />
        </div>
    );
}

function ClockForm({
    routerId,
    clock,
    onSaved
}: {
    routerId: string;
    clock: {
        timeZone: string;
        date: string;
        time: string;
        ntpEnabled: boolean;
        servers: readonly string[];
    };
    onSaved: () => void;
}) {
    const t = useTranslations("router");
    const [timeZone, setTimeZone] = useState(clock.timeZone);
    const [ntpEnabled, setNtpEnabled] = useState(clock.ntpEnabled);
    const [servers, setServers] = useState(clock.servers.join(", "));
    const [busy, setBusy] = useState(false);
    const [notice, setNotice] = useState<Notice>(null);
    const list = servers
        .split(/[\s,]+/)
        .map((one) => one.trim())
        .filter(Boolean);
    const dirty =
        timeZone.trim() !== clock.timeZone ||
        ntpEnabled !== clock.ntpEnabled ||
        list.join(",") !== clock.servers.join(",");
    const parsed = clockSchema.safeParse({ routerId, timeZone, ntpEnabled, servers: list });
    const issues = parsed.success ? [] : parsed.error.issues;
    const zoneProblem =
        timeZone.trim() !== "" && issues.some((one) => one.path[0] === "timeZone")
            ? t("equipment.system.problems.badTimeZone")
            : null;
    const serverProblem = issues.some((one) => one.path[0] === "servers")
        ? t("equipment.system.problems.badServer")
        : null;
    async function save() {
        if (!dirty || !parsed.success || busy) return;
        setBusy(true);
        const answer = await actions
            .setClockAction({ routerId, timeZone, ntpEnabled, servers: list })
            .catch(() => ({ error: t("errors.generic") }));
        setBusy(false);
        if (answer.error !== undefined) return setNotice({ tone: "danger", text: answer.error });
        setNotice({ tone: "success", text: t("equipment.system.saved") });
        onSaved();
    }
    return (
        <div className="flex min-w-0 flex-col gap-2">
            <p className="text-xs text-muted-foreground">
                {t("equipment.system.clockNow", {
                    date: clock.date || "-",
                    time: clock.time || "-"
                })}
            </p>
            <Field
                id="system-zone"
                label={`${t("equipment.system.timeZone")} *`}
                error={zoneProblem}
                hint={t("equipment.system.timeZoneHint")}
            >
                <ui.Input
                    id="system-zone"
                    className="font-mono"
                    placeholder={t("equipment.system.timeZonePlaceholder")}
                    value={timeZone}
                    aria-invalid={zoneProblem !== null}
                    onChange={(event) => setTimeZone(event.target.value)}
                />
            </Field>
            <label className="flex min-w-0 items-center gap-2 text-sm">
                <ui.Switch
                    checked={ntpEnabled}
                    onCheckedChange={setNtpEnabled}
                    aria-label={t("equipment.system.ntp")}
                />
                {t("equipment.system.ntp")}
            </label>
            <Field
                id="system-ntp"
                label={t("equipment.system.ntpServers")}
                error={serverProblem}
                hint={t("equipment.system.ntpHint", { max: MAX_NTP_SERVERS })}
            >
                <ui.Input
                    id="system-ntp"
                    className="font-mono"
                    placeholder="pool.ntp.org"
                    value={servers}
                    aria-invalid={serverProblem !== null}
                    onChange={(event) => setServers(event.target.value)}
                />
            </Field>
            <div>
                <ui.Button
                    size="sm"
                    aria-disabled={!dirty || !parsed.success || busy}
                    onClick={() => void save()}
                >
                    {t("save")}
                </ui.Button>
            </div>
            <NoticeLine notice={notice} />
        </div>
    );
}
