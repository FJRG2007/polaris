/**
 * Watch alarm evaluator. On an interval, evaluates each enabled alarm against
 * recent metrics (CPU, memory, disk and network from MetricSample, for a service
 * or a server) or reachability (domain health, app running state), tracks a
 * breach streak so a blip does not fire, and on a
 * state transition (ok <-> alarm) records an AlarmEvent, raises the alert through
 * the account's notification rules, and optionally messages a channel.
 *
 * Run from the schedule (`alarms` in `lib/cron/jobs.ts`) rather than from a timer
 * of its own, and that is not a tidying-up: a timer takes no lease, and during an
 * update two web containers serve at once. Both evaluated every alarm, both saw
 * the same threshold crossing, and both announced it - so the one thing an alarm
 * has to get right, being believed, was the thing it lost.
 */

import { prisma } from "@polaris/db";
import { notify } from "@/lib/notifications/dispatch";
import { wordsFor } from "@/lib/notifications/notice-words";
import { watchText } from "@/lib/watch/words";
import { sendThroughChannel } from "@/lib/messaging/channel-runtime";
import { LOCAL_HOST_SUBJECT } from "@/lib/metrics-shared";
import { stepAlarm } from "@/lib/alarm-state";
import { localMachineIdentity, type LocalMachineIdentity } from "@/lib/local-machine";
import {
    alarmUnit,
    breaches,
    formatAlarmValue,
    formatThreshold,
    METRIC_LABEL
} from "./alarm-metrics";
import {
    hostSubject,
    latestMetricValue,
    RECENT_SAMPLE_MS,
    serviceDiskGb,
    type MetricReading,
    type MetricSubject
} from "./metric-reading";

interface AlarmRow {
    id: string;
    ownerId: string;
    name: string;
    targetType: string;
    targetId: string;
    metric: string;
    operator: string;
    threshold: number | null;
    forPeriods: number;
    state: string;
    breachStreak: number;
    notifyChannelId: string | null;
    notifyPeerId: string | null;
}

interface Evaluation {
    breach: boolean;
    value: number | null;
    detail: string;
    /** No data to judge on; keep the streak, mark the alarm insufficient. */
    insufficient: boolean;
}

async function evaluateCondition(alarm: AlarmRow, context: PassContext): Promise<Evaluation> {
    // Domain reachability (or an app's http metric pointed at a domain id).
    if (alarm.targetType === "domain" || alarm.metric === "http") {
        const domain = context.domains.get(alarm.targetId);
        if (!domain)
            return { breach: false, value: null, detail: "Domain not found", insufficient: true };
        if (domain.healthStatus !== "up" && domain.healthStatus !== "down") {
            return { breach: false, value: null, detail: "Not checked yet", insufficient: true };
        }
        const breach = domain.healthStatus === "down";
        return {
            breach,
            value: null,
            detail: breach ? (domain.healthDetail ?? "unreachable") : "reachable",
            insufficient: false
        };
    }

    // App service liveness: down if it should be up but has no recent metrics.
    if (alarm.metric === "service") {
        const app = context.apps.get(alarm.targetId);
        if (!app)
            return { breach: false, value: null, detail: "App not found", insufficient: true };
        if (app.desiredState !== "running") {
            return {
                breach: false,
                value: null,
                detail: "stopped (not expected up)",
                insufficient: false
            };
        }
        // Asleep for being idle is stopped on purpose, and wakes on the next visit.
        if (app.asleepSince) {
            return {
                breach: false,
                value: null,
                detail: "asleep (wakes on the next visit)",
                insufficient: false
            };
        }
        const sample = await prisma.metricSample.findFirst({
            where: { subjectType: "app", subjectId: alarm.targetId },
            orderBy: { ts: "desc" },
            select: { ts: true }
        });
        const recent = sample !== null && Date.now() - sample.ts.getTime() < RECENT_SAMPLE_MS;
        return {
            breach: !recent,
            value: null,
            detail: recent ? "running" : "no recent metrics (down?)",
            insufficient: false
        };
    }

    const unit = alarmUnit(alarm.metric, alarm.targetType);
    if (unit === null)
        return { breach: false, value: null, detail: "unknown metric", insufficient: true };

    // A service's disk is what its volumes hold, measured as subjects of their own.
    const value =
        alarm.metric === "disk" && alarm.targetType === "application"
            ? valueOf(await serviceDiskGb(alarm.targetId))
            : await subjectValue(alarm, context);
    if (typeof value === "string")
        return { breach: false, value: null, detail: value, insufficient: true };

    const threshold = alarm.threshold ?? 0;
    const label = METRIC_LABEL[alarm.metric as keyof typeof METRIC_LABEL] ?? alarm.metric;
    return {
        breach: breaches(value, alarm.operator, threshold),
        value,
        detail: `${label} ${formatAlarmValue(value, unit)} (threshold ${formatThreshold(alarm.operator, threshold, unit)})`,
        insufficient: false
    };
}

/**
 * What one pass knows once rather than per alarm: the domains, services and
 * servers the alarms name, each read in one query for the whole pass rather
 * than one per alarm.
 */
interface PassContext {
    identity: LocalMachineIdentity | null;
    domains: Map<string, { healthStatus: string | null; healthDetail: string | null }>;
    apps: Map<string, { desiredState: string; asleepSince: Date | null }>;
    hosts: Map<string, { id: string; dockerId: string | null; address: string | null }>;
}

async function passContext(alarms: readonly AlarmRow[]): Promise<PassContext> {
    const domainIds = new Set<string>();
    const appIds = new Set<string>();
    const hostIds = new Set<string>();
    for (const alarm of alarms) {
        if (alarm.targetType === "domain" || alarm.metric === "http") domainIds.add(alarm.targetId);
        else if (alarm.metric === "service") appIds.add(alarm.targetId);
        else if (alarm.targetType === "host" && alarm.targetId !== LOCAL_HOST_SUBJECT)
            hostIds.add(alarm.targetId);
    }
    const [domains, apps, hosts] = await Promise.all([
        domainIds.size > 0
            ? prisma.domain.findMany({
                  where: { id: { in: [...domainIds] } },
                  select: { id: true, healthStatus: true, healthDetail: true }
              })
            : [],
        appIds.size > 0
            ? prisma.application.findMany({
                  where: { id: { in: [...appIds] } },
                  select: { id: true, desiredState: true, asleepSince: true }
              })
            : [],
        hostIds.size > 0
            ? prisma.host.findMany({
                  where: { id: { in: [...hostIds] } },
                  select: { id: true, dockerId: true, address: true }
              })
            : []
    ]);
    return {
        identity: null,
        domains: new Map(domains.map((row) => [row.id, row])),
        apps: new Map(apps.map((row) => [row.id, row])),
        hosts: new Map(hosts.map((row) => [row.id, row]))
    };
}

/**
 * The metric subject an alarm reads: the service itself, or the server - where
 * the machine Polaris runs on is filed under its reserved subject whichever way
 * the alarm names it, since that is where its samples are.
 */
async function subjectOf(alarm: AlarmRow, context: PassContext): Promise<MetricSubject> {
    if (alarm.targetType !== "host") return { type: "app", id: alarm.targetId };
    if (alarm.targetId === LOCAL_HOST_SUBJECT) return { type: "host", id: LOCAL_HOST_SUBJECT };
    context.identity ??= await localMachineIdentity().catch(() => null);
    return hostSubject(alarm.targetId, context.hosts.get(alarm.targetId) ?? null, context.identity);
}

/** The alarm's metric from its subject's latest sample, or why there is none. */
async function subjectValue(alarm: AlarmRow, context: PassContext): Promise<number | string> {
    return valueOf(await latestMetricValue(await subjectOf(alarm, context), alarm.metric));
}

function valueOf(reading: MetricReading): number | string {
    return typeof reading === "string" ? reading : reading.value;
}

/**
 * Where an alarm's notice opens: the server or service it watches, on its
 * Alarms tab with this alarm marked; a domain's alarm, the alarm list with it
 * marked. Never the Watch overview, which does not say which alarm fired.
 */
export function alarmHref(alarm: Pick<AlarmRow, "id" | "targetType" | "targetId">): string {
    const marked = `?alarm=${encodeURIComponent(alarm.id)}`;
    const target = encodeURIComponent(alarm.targetId);
    if (alarm.targetType === "host") return `/watch/server/${target}${marked}`;
    if (alarm.targetType === "application") return `/watch/service/${target}${marked}`;
    return `/watch/alarms${marked}`;
}

/** The Deploy project of the service an alarm watches, when it watches one. */
async function projectOf(alarm: AlarmRow): Promise<string | undefined> {
    if (alarm.targetType !== "application") return undefined;
    const app = await prisma.application.findUnique({
        where: { id: alarm.targetId },
        select: { environment: { select: { projectId: true } } }
    });
    return app?.environment.projectId;
}

async function notifyTransition(
    alarm: AlarmRow,
    kind: "triggered" | "resolved",
    detail: string
): Promise<void> {
    const triggered = kind === "triggered";
    // Stored as the sentence it says, so it is worded for the owner who reads it.
    const t = await wordsFor(alarm.ownerId, "watch");
    const said = watchText(t, detail);
    await notify({
        userId: alarm.ownerId,
        event: triggered ? "watch.alarm" : "watch.ok",
        title: triggered
            ? t("notices.alarm", { name: alarm.name })
            : t("notices.recovered", { name: alarm.name }),
        body: said,
        actionRequired: triggered,
        href: alarmHref(alarm),
        projectId: await projectOf(alarm),
        metadata: { alarmId: alarm.id }
    });
    if (alarm.notifyChannelId && alarm.notifyPeerId) {
        try {
            await sendThroughChannel(
                alarm.notifyChannelId,
                {
                    peerId: alarm.notifyPeerId,
                    text: triggered
                        ? t("notices.alarmMessage", { name: alarm.name, detail: said })
                        : t("notices.recoveredMessage", { name: alarm.name, detail: said })
                },
                { accountId: alarm.ownerId, kind: "alarm", ref: alarm.id }
            );
        } catch {
            // The channel may be disconnected; the in-app notification still fired.
        }
    }
}

/** Evaluate one alarm. Says whether it only needs its check time moving - no
 *  state or streak to write - so the pass can stamp all of those at once. */
async function evaluateOne(
    alarm: AlarmRow,
    context: PassContext
): Promise<"unchanged" | "written"> {
    const result = await evaluateCondition(alarm, context);
    const { state, streak, transition } = stepAlarm(
        { state: alarm.state, streak: alarm.breachStreak },
        result,
        alarm.forPeriods
    );

    if (state === alarm.state && streak === alarm.breachStreak) return "unchanged";

    await prisma.alarm.update({
        where: { id: alarm.id },
        data: { state, breachStreak: streak, lastEvaluatedAt: new Date() }
    });

    if (transition) {
        await prisma.alarmEvent.create({
            data: {
                alarmId: alarm.id,
                kind: transition,
                value: result.value,
                detail: result.detail
            }
        });
        await notifyTransition(alarm, transition, result.detail);
    }
    return "written";
}

export async function evaluateAlarms(): Promise<void> {
    // A carried alarm is its automation's now (`alarm-carry.ts`): evaluating it
    // here too would announce the same crossing twice.
    const alarms = await prisma.alarm.findMany({ where: { enabled: true, carriedToId: null } });
    if (alarms.length === 0) return;
    // One failed batch read falls back to each alarm reading what it names, so
    // it fails that alarm alone rather than the whole pass.
    const shared = await passContext(alarms).catch((error: unknown) => {
        console.error("polaris: alarm evaluation failed:", error);
        return null;
    });
    // Most alarms, most passes, are exactly where they were. They still show
    // when they were last checked, so their stamp moves too - in one statement
    // at the end rather than one write each.
    const unchanged: string[] = [];
    for (const alarm of alarms) {
        try {
            const context = shared ?? (await passContext([alarm]));
            if ((await evaluateOne(alarm, context)) === "unchanged") unchanged.push(alarm.id);
        } catch (error) {
            console.error("polaris: alarm evaluation failed:", error);
        }
    }
    if (unchanged.length > 0) {
        // Failing on its own, like each alarm above: a stamp that did not move
        // must not turn a pass whose transitions were all written into an error.
        try {
            await prisma.alarm.updateMany({
                where: { id: { in: unchanged } },
                data: { lastEvaluatedAt: new Date() }
            });
        } catch (error) {
            console.error("polaris: alarm evaluation failed:", error);
        }
    }
}
