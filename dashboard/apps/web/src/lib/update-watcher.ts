/**
 * Noticing that Polaris has an update, and acting on it.
 *
 * Two jobs on one loop. The first is that a published build reaches the people
 * who can install it: without this, an update is only ever found by opening
 * Settings, so a deployment nobody visits stays behind indefinitely. The second
 * is installing it unattended, when the deployment has been told to - straight
 * away, or at a set time of day so the restart lands when the box is idle.
 *
 * Everything that must happen once is claimed in the settings table rather than
 * held in memory. Two web containers serve at the same time during a rollover,
 * and both run this loop: a fact kept in a process would announce twice and, far
 * worse, could start two updates at once. Each claim is a conditional write, so
 * exactly one container wins it and the loser does nothing.
 *
 * The claims are keyed by the published build, so the announcement, the install
 * and the report of a failed install each happen once per version - never once
 * per tick, and never again for a version already dealt with. A failed install
 * is reported and then left alone until the next quiet hour at the earliest:
 * retrying a broken update every few minutes is how one bad build takes a
 * deployment down all night.
 */

import { prisma } from "@polaris/db";
import { getCapabilities, loadEnv } from "@polaris/config";
import { dataSaverActive } from "@/lib/backup-access";
import { usersWithPermission } from "@polaris/auth";
import { getUpdateSource } from "@/lib/update-source";
import { getUpdateStatus, type UpdateStatus } from "@/lib/update-service";
import { forgetSettingReads, getSetting, setSetting } from "@/lib/setting-store";
import { installedUpdate, recordInstallFrom } from "@/lib/update-installed";
import { postponeForActivity } from "@/lib/update-busy";
import { currentUpdateRun, runUpdateOnce } from "@/lib/update-timing-store";
import { notifyOperators, type OperatorAlert } from "@/lib/notifications/operators";
import { translatorFor } from "@/lib/i18n/translate";
import { DEFAULT_LOCALE } from "@polaris/core";
import type { NamespaceTranslator } from "@/lib/i18n/types";

/** An operator alert in one reader's words, and the same in the default language
 *  for when theirs cannot be worked out. */
function inWords(say: (t: NamespaceTranslator<"notices">) => { title: string; body: string }) {
    return { ...say(translatorFor(DEFAULT_LOCALE, "notices")), say };
}
import { sweepExpiringModelKeys } from "@/lib/agents/model-key-expiry";
import { refreshModelCatalogIfStale } from "@/lib/agents/model-catalog";
import { deleteNotificationsByType, markNotificationsReadByType } from "@/lib/notification-service";
import { notifyGithubPermissionGap } from "@/lib/integrations/github-permission-notice";
import {
    lastUpdateOutcome,
    publishUpdateSource,
    startHostUpdate,
    type UpdateTrigger
} from "@/lib/update-runner";
import {
    autoUpdateRunsAt,
    nextQuietRun,
    parseAutoUpdatePolicy,
    stringifyAutoUpdatePolicy,
    type AutoUpdatePolicy,
    type NotificationLevel,
    type Permission
} from "@polaris/core";
import { internetOffline } from "@/lib/offline/outbound-lookup";
import {
    DEFAULT_QUIET_HOUR,
    getSecurityUpdatePolicy,
    quietHour,
    updateChangelog
} from "@/lib/update-changelog";
import { DEFAULT_SECURITY_DAILY_AT, securityUpdateRunsAt, type SecuritySeverity } from "@polaris/core";

/** Who is told about an update - the same people allowed to install one. */
const UPDATE_PERMISSION: Permission = "system.manage";

/** The alerts this file raises, and therefore the ones it retires once the build
 *  they are about is the one being served. */
const UPDATE_EVENTS = ["system.update", "system.updated"] as const;

/**
 * The alert that says an update is waiting, on its own.
 *
 * Superseded rather than accumulated. Only the newest of these is worth
 * anything: installing takes the deployment to the latest build, never to the
 * one an older alert happened to name, so a bell holding five of them is one
 * instruction and four that are wrong. It is answered by the install as well,
 * whichever build was named.
 *
 * Kept apart from `system.updated`, which reports what happened - an install
 * that started, or one that failed. Those have to outlive the next
 * announcement: a failure swept away by the following build's alert is a
 * deployment that quietly stopped updating and told nobody twice.
 */
const READY_EVENT = "system.update";

/**
 * How long an unread "update ready" alert goes on speaking for the builds after
 * it.
 *
 * On a project that merges often a build is published every hour or so, and
 * each one used to raise a fresh alert - a chime, a phone buzzing - for news the
 * reader had been told an hour earlier and had not even opened yet. Heard from an
 * idle tab, that is a sound with no cause anybody can see. While the last one is
 * still unread and this recent, it already says the true thing - an update is
 * waiting, and installing takes the newest build - so the next build is noted
 * without a word. Once it is read, or a day has passed, the next build is
 * announced as before.
 *
 * Decided for each reader on their own: one operator who never signs in must
 * not hold the news back from the others. Mail, a text or a webhook carries no
 * "read", so for somebody told only that way an alert delivered this recently
 * is the one still standing.
 */
const STANDING_ALERT_MS = 24 * 60 * 60_000;

const POLICY_KEY = "updates.auto";
const ANNOUNCED_KEY = "updates.announced";
const INSTALLED_KEY = "updates.installed";

/** A run whose log was written this recently and has no exit code yet is
 *  still going. Older than this without one, it was cut off. */
const RUNNING_MS = 15 * 60_000;

/** Close enough that a schedule set to 05:00 runs at 05:00, cheap enough to
 *  leave running: the status behind it is cached, so most ticks read nothing. */
const INTERVAL_MS = Number(process.env.POLARIS_UPDATE_WATCH_MS) || 5 * 60_000;
/** Let the deployment finish coming up before reaching for the registry. */
const FIRST_PASS_MS = 40_000;

let started = false;
/** Whether this container has cleared the bell of "update ready" rows. */
let bellSwept = false;

/** How this deployment installs updates on its own. */
export async function getAutoUpdatePolicy(): Promise<AutoUpdatePolicy> {
    return parseAutoUpdatePolicy(await getSetting(POLICY_KEY));
}

/**
 * The policy the watcher acts on. The quiet hour is the default, so a host that
 * cannot install from here (no host agent, or updates blocked on it) reads it
 * as "only tell me": it would otherwise try every night and fail every night.
 * A schedule somebody set by hand is left as they set it.
 */
export async function autoUpdatePolicyHere(): Promise<AutoUpdatePolicy> {
    const policy = await getAutoUpdatePolicy();
    if (policy.mode === "quiet" && !getCapabilities().autoUpdate) return { ...policy, mode: "off" };
    return policy;
}

export async function saveAutoUpdatePolicy(policy: AutoUpdatePolicy): Promise<void> {
    await setSetting(POLICY_KEY, stringifyAutoUpdatePolicy(policy));
}

/**
 * Take one fact about one build, once, whichever container gets there first.
 *
 * The row is written only when it is not already about this build, which is a
 * single conditional statement in the database and therefore a decision only one
 * caller can win. Returns false for everyone else.
 */
async function claim(key: string, sha: string, value: string): Promise<boolean> {
    try {
        return await claimRow(key, sha, value);
    } finally {
        forgetSettingReads();
    }
}

async function claimRow(key: string, sha: string, value: string): Promise<boolean> {
    try {
        await prisma.setting.create({ data: { key, value, scope: "global" } });
        return true;
    } catch {
        // The row exists (or the create raced another one): move it on only if it
        // is still about an older build.
        const taken = await prisma.setting.updateMany({
            where: { key, NOT: { value: { startsWith: `${sha} ` } } },
            data: { value }
        });
        return taken.count === 1;
    }
}

/** Tell everyone who could act on this. One alert each, through their own rules. */
async function tellOperators(input: {
    event: string;
    title: string;
    body: string;
    level?: NotificationLevel;
    actionRequired?: boolean;
    say?: OperatorAlert["say"];
    recipients?: OperatorAlert["recipients"];
    href?: string;
}): Promise<void> {
    await notifyOperators({ ...input, permission: UPDATE_PERMISSION, href: input.href ?? "/admin/updates" });
}

/**
 * Who a newly published build is announced to: everyone allowed to install it,
 * less those an earlier "update ready" alert is still standing for - see
 * `STANDING_ALERT_MS`. Nothing stands once the build it named has landed, which
 * is when there is no earlier announcement left to speak for the next one.
 */
async function recipientsFor(now: Date, earlier: string | null): Promise<string[]> {
    const operators = await usersWithPermission(UPDATE_PERMISSION);
    if (!earlier || operators.length === 0) return operators;
    const since = new Date(now.getTime() - STANDING_ALERT_MS);
    const [onBell, offBell] = await Promise.all([
        prisma.notification.findMany({
            where: { userId: { in: operators }, type: READY_EVENT, createdAt: { gt: since } },
            select: { userId: true, readAt: true }
        }),
        prisma.notificationDelivery.findMany({
            where: {
                userId: { in: operators },
                event: READY_EVENT,
                kind: { not: "inapp" },
                status: "sent",
                createdAt: { gt: since }
            },
            select: { userId: true }
        })
    ]);
    const bell = new Set(onBell.map((row) => row.userId));
    const unread = new Set(onBell.filter((row) => row.readAt === null).map((row) => row.userId));
    const reached = new Set(offBell.map((row) => row.userId));
    return operators.filter((userId) =>
        bell.has(userId) ? !unread.has(userId) : !reached.has(userId)
    );
}

/**
 * When this deployment first saw the published build, which is what a daily
 * schedule counts from. Announces it on the way, if this container is the one
 * that noticed.
 */
async function firstSeen(
    sha: string,
    policy: AutoUpdatePolicy,
    security: SecurityPlan | null,
    quiet: number
): Promise<Date> {
    const now = new Date();
    const earlier = await getSetting(ANNOUNCED_KEY);
    if (await claim(ANNOUNCED_KEY, sha, `${sha} ${now.toISOString()}`)) {
        const recipients = await recipientsFor(now, earlier);
        if (recipients.length === 0) return now;
        // Before raising this one, take away the ones it replaces - they name
        // builds this announcement supersedes. Done here rather than in the
        // reader so what reaches a phone or a chat webhook is superseded too,
        // and so the bell holds the latest rather than the pile: marked read,
        // each one stayed in the list.
        await deleteNotificationsByType([READY_EVENT], recipients);
        await tellOperators({
            event: "system.update",
            recipients,
            ...inWords((t) => ({
                title: t("update.readyTitle"),
                body: t("update.readyBody", {
                    sha,
                    plan: security
                        ? security.at === null
                            ? t("update.planSecurityNow", {
                                  severity: t(`update.severity.${security.severity}`)
                              })
                            : t(security.quiet ? "update.planSecurityQuiet" : "update.planSecurityDaily", {
                                  severity: t(`update.severity.${security.severity}`),
                                  at: security.at
                              })
                        : policy.mode === "daily"
                            ? t("update.planDaily", { at: policy.at })
                            : policy.mode === "quiet"
                              ? t("update.planQuiet", { at: hourText(quiet) })
                            : policy.mode === "immediate"
                              ? t("update.planNow")
                              : t("update.planManual")
                })
            })),
            actionRequired: policy.mode === "off" && !security
        });
        return now;
    }
    const stored = (await getSetting(ANNOUNCED_KEY))?.split(" ")[1];
    const at = stored ? new Date(stored) : null;
    return at && !Number.isNaN(at.getTime()) ? at : now;
}

/**
 * Start an update on the host, having first told it which kind to run. The two
 * go together everywhere - the button in Settings and the schedule below - so a
 * deployment that was switched to building its own image while the shared file
 * was unwritable still gets the update it asked for rather than the other one.
 */
export async function startUpdate(): Promise<UpdateTrigger> {
    // One at a time: a second press, or the schedule during a press, attaches to
    // the run already going instead of starting an updater beside it.
    const outcome = await lastUpdateOutcome().catch(() => null);
    return runUpdateOnce(outcome, launchUpdate);
}

async function launchUpdate(): Promise<UpdateTrigger> {
    await publishUpdateSource(await getUpdateSource());
    // Only where an update can start at all: otherwise the copy is for nothing.
    // Loaded here, not at the top: every backup source comes with it.
    if (getCapabilities().autoUpdate) {
        const { copyBeforeUpdate } = await import("@/lib/backups/before-update");
        await copyBeforeUpdate();
    }
    const trigger = await startHostUpdate();
    if (trigger === "started") {
        // And the build it starts from, so the next one can still say what
        // this update changed once it has landed.
        try {
            await recordInstallFrom(loadEnv().POLARIS_BUILD_SHA ?? "");
        } catch {
            // Best-effort: without it the screen says the range is unknown.
        }
    }
    return trigger;
}

/** Start the install, and say whether it got going. */
async function install(sha: string): Promise<void> {
    const trigger = await startUpdate();
    if (trigger === "started") {
        await tellOperators({
            event: "system.updated",
            ...inWords((t) => ({
                title: t("update.installingTitle"),
                body: t("update.installingBody", { sha })
            }))
        });
        return;
    }
    // Nothing was started, so nothing will report back: this is the only chance
    // to say that an unattended update did not happen.
    await setSetting(INSTALLED_KEY, `${sha} failed ${new Date().toISOString()}`);
    await tellOperators({
        event: "system.updated",
        ...inWords((t) => ({
            title: t("update.notStartedTitle"),
            body: t("update.notStartedBody", {
                sha,
                reason:
                    trigger === "unavailable"
                        ? t("update.reasonUnavailable")
                        : trigger === "disabled"
                          ? t("update.reasonDisabled")
                          : t("update.reasonUnreachable")
            })
        })),
        level: "danger",
        actionRequired: true
    });
}

/**
 * Report an install that was started and never landed.
 *
 * Reached only when this deployment started an install for a build it is still
 * not running, so a successful update never comes through here - it takes the
 * new build's own container past the "nothing to do" check at the top of a tick.
 * A run still writing its log has not failed yet, and one that ended without a
 * code cannot be called either way, so both are left for the next tick.
 *
 * The result has to be newer than the install that was started, because the log
 * still holds the last run's exit marker until this one gets far enough to
 * truncate it - and "far enough" can mean after a slow pull of the updater
 * image. Without the comparison a previous failure is reported as this one, and
 * the real result is then never reported at all.
 */
async function reportFailedInstall(sha: string): Promise<void> {
    const startedAt = Date.parse((await getSetting(INSTALLED_KEY))?.split(" ")[2] ?? "");
    if (Number.isNaN(startedAt)) return;
    const outcome = await lastUpdateOutcome();
    if (!outcome || outcome.exitCode === null || outcome.exitCode === 0) return;
    if (outcome.endedAt < startedAt) return;
    const claimed = await prisma.setting.updateMany({
        where: { key: INSTALLED_KEY, value: { startsWith: `${sha} started` } },
        data: { value: `${sha} failed ${new Date().toISOString()}` }
    });
    if (claimed.count !== 1) return;
    const exitCode = outcome.exitCode;
    await tellOperators({
        event: "system.updated",
        ...inWords((t) => ({
            title: t("update.failedTitle"),
            body: t("update.failedBody", { sha, code: exitCode })
        })),
        level: "danger",
        actionRequired: true
    });
}

/**
 * Put down the alerts about a build that has now landed.
 *
 * Everything raised here - the announcement, the install, a failure along the
 * way - is about a version that was not being served yet. Once it is, none of it
 * describes anything left to do, and an operator should not have to empty their
 * bell by hand after every release. The container that notices is the new build's
 * own: it is the one whose stamp matches what was announced.
 *
 * A deployment that reports nothing left to install has landed it too, whatever
 * sha the row happens to name. Installing pulls the latest build rather than the
 * one that was announced, so an operator who installs while a newer build has
 * already been published ends up on a sha the row never named - and a row that
 * only ever matched the exact build it announced would then sit there forever,
 * describing an update that does not exist to everything that reads it.
 *
 * Both rows are dropped rather than marked, which is what makes this happen once
 * across the containers serving at the same time - the delete is a conditional
 * write exactly one of them can win. A later build re-announces itself normally,
 * since the claims are keyed by version and this one's are gone with it.
 */
async function retireLandedNotices(status: UpdateStatus): Promise<void> {
    const announced = (await getSetting(ANNOUNCED_KEY))?.split(" ")[0];
    if (!announced) return;
    if (announced !== status.current && !status.upToDate) return;
    const claimed = await prisma.setting.deleteMany({
        where: { key: ANNOUNCED_KEY, value: { startsWith: `${announced} ` } }
    });
    if (claimed.count !== 1) return;
    const unattended = (await getSetting(INSTALLED_KEY))?.startsWith(`${announced} started`);
    await prisma.setting.deleteMany({
        where: { key: INSTALLED_KEY, value: { startsWith: `${announced} ` } }
    });
    await markNotificationsReadByType(UPDATE_EVENTS);
    // An install nobody pressed for: whoever can update is told it landed, and
    // on which build. One pressed from Settings was watched on that screen.
    if (!unattended) return;
    const sha = status.current ?? announced;
    await tellOperators({
        event: "system.updated",
        // Straight to what this update changed, kept on the Updates screen.
        href: "/admin/updates#installed",
        ...inWords((t) => ({
            title: t("update.installedTitle"),
            body: t("update.installedBody", { sha })
        }))
    });
}

/** "HH:00" for an hour of the day. */
function hourText(hour: number): string {
    return `${String(hour).padStart(2, "0")}:00`;
}

/** Whether an update run is writing its log right now - the button in
 *  Settings, or one started here a moment ago. */
async function updateRunning(): Promise<boolean> {
    const outcome = await lastUpdateOutcome().catch(() => null);
    return Boolean(outcome && outcome.exitCode === null && Date.now() - outcome.endedAt < RUNNING_MS);
}

/**
 * Take a failed install of `sha` back for another go, once the quiet hour after
 * the failure has come round. Claimed like the first attempt, so one container
 * retries; a failure with no time on it (written before times were kept) is
 * left alone.
 */
async function retryFailedInstall(sha: string, hour: number): Promise<boolean> {
    const row = await getSetting(INSTALLED_KEY);
    const [rowSha, state, at] = row?.split(" ") ?? [];
    if (!row || rowSha !== sha || state !== "failed") return false;
    const failedAt = Date.parse(at ?? "");
    if (Number.isNaN(failedAt)) return false;
    if (Date.now() < nextQuietRun(hour, new Date(failedAt + 1)).getTime()) return false;
    const taken = await prisma.setting.updateMany({
        where: { key: INSTALLED_KEY, value: { startsWith: row } },
        data: { value: `${sha} started ${new Date().toISOString()}` }
    });
    return taken.count === 1;
}

/** What a security fix in the build on offer asks of this deployment. */
interface SecurityPlan {
    readonly severity: SecuritySeverity;
    readonly policy: Awaited<ReturnType<typeof getSecurityUpdatePolicy>>;
    /** The quiet hour, for a severity set to wait for it. */
    readonly hour: number;
    /** "HH:MM" when it waits - for the quiet hour or a picked time - and null
     *  when it installs at once. */
    readonly at: string | null;
    /** Whether `at` is the quiet hour rather than a time somebody picked. */
    readonly quiet: boolean;
}

/**
 * The security rule for the range from the running build to `sha`, or null
 * when the range fixes nothing this deployment installs on its own for. Reading
 * the range is best-effort: GitHub out of reach means the general policy alone
 * decides, as it did before this rule existed.
 */
async function securityPlan(current: string | null, sha: string): Promise<SecurityPlan | null> {
    const changelog = await updateChangelog(current, sha).catch(() => null);
    const severity = changelog?.security ?? null;
    if (!severity) return null;
    const policy = await getSecurityUpdatePolicy();
    const timing = policy[severity];
    if (timing === "off") return null;
    const hour = timing === "quiet" ? await quietHour().catch(() => DEFAULT_QUIET_HOUR) : 0;
    return {
        severity,
        policy,
        hour,
        at:
            timing === "quiet"
                ? hourText(hour)
                : timing === "daily"
                  ? (policy.times[severity] ?? DEFAULT_SECURITY_DAILY_AT)
                  : null,
        quiet: timing === "quiet"
    };
}

function earliest(a: Date | null, b: Date | null): Date | null {
    if (!a) return b;
    if (!b) return a;
    return a.getTime() <= b.getTime() ? a : b;
}

/** One pass: notice, then install if it is time to. */
export async function checkForUpdate(): Promise<void> {
    // An update waiting is shown on the Apps list, never on the bell (the
    // catalog marks it `offBell`). Builds before that left a row on every
    // operator's bell; once per container is enough to clear them.
    if (!bellSwept) {
        await deleteNotificationsByType([READY_EVENT]);
        bellSwept = true;
    }
    const status = await getUpdateStatus();
    // Before anything else: the build this deployment was told about may be the
    // one it is now serving - or there may be nothing left to install at all -
    // in which case what it was told is answered.
    await retireLandedNotices(status);
    // And the standing alert goes with it, whichever build it named, even where
    // another container got to the row first.
    if (status.upToDate) await deleteNotificationsByType([READY_EVENT]);
    // Only a published image that this deployment can actually move to. Anything
    // else - up to date, still building, a commit that failed its checks - is
    // nothing to announce and nothing to install.
    if (status.phase !== "available" || !status.latest) return;
    const sha = status.latest;

    const policy = await autoUpdatePolicyHere();
    const security = await securityPlan(status.current, sha);
    // The same hour, worked out the same way, as a security fix waits for.
    const quiet =
        policy.mode === "quiet" ? await quietHour().catch(() => DEFAULT_QUIET_HOUR) : DEFAULT_QUIET_HOUR;
    const seen = await firstSeen(sha, policy, security, quiet);

    // Whichever comes first: the general schedule, or the one a security fix in
    // this build asks for. A fix never waits longer than the operator's own
    // schedule would have.
    const runsAt = earliest(
        autoUpdateRunsAt(policy, seen, quiet),
        security ? securityUpdateRunsAt(security.policy, security.severity, seen, security.hour) : null
    );
    if (!runsAt || Date.now() < runsAt.getTime()) return;
    // Never on top of a run already going; the next tick looks again.
    if (await updateRunning()) return;
    // A scheduled install - the quiet hour or a picked time - steps back while a
    // venue is in service or somebody is on a call, and the next tick looks
    // again, up to a cap. "Immediately" means immediately and never waits.
    const immediate =
        policy.mode === "immediate" ||
        (security !== null && security.policy[security.severity] === "immediate");
    if (!immediate && (await postponeForActivity(runsAt))) return;

    // The moment goes in the row: it is what tells this run's result from the one
    // still sitting in the log the updater has not truncated yet.
    if (await claim(INSTALLED_KEY, sha, `${sha} started ${new Date().toISOString()}`)) {
        await install(sha);
        return;
    }
    // On the quiet-hour schedule a failed build gets another go the next night,
    // so one bad night does not leave the deployment behind for good.
    if (policy.mode === "quiet" && (await retryFailedInstall(sha, quiet))) {
        await install(sha);
        return;
    }
    await reportFailedInstall(sha);
}

/** Set once the installed build's changelog is in the database. */
let installedWarm = false;

/**
 * Reads what the update that installed this build changed into its database
 * row before anybody opens it. Otherwise the first visit to the Updates screen
 * after every update waits on a dozen GitHub requests. Retried on the next tick
 * while GitHub is out of reach; done once the row holds it, or when the range
 * is not known at all.
 */
export async function warmInstalledChangelog(): Promise<void> {
    if (installedWarm) return;
    const installed = await installedUpdate(loadEnv().POLARIS_BUILD_SHA ?? null);
    if (installed.changelog || !installed.from) installedWarm = true;
}

export function startUpdateWatcher(): void {
    if (started) return;
    started = true;
    const tick = (): void => {
        // The key sweep below is a database read and runs regardless; everything
        // else asks the internet, and offline would only log the same miss again.
        void sweepExpiringModelKeys().catch(() => undefined);
        // Measures an update that landed with nobody watching the screen.
        void lastUpdateOutcome()
            .then((outcome) => currentUpdateRun(outcome))
            .catch(() => undefined);
        if (internetOffline()) return;
        // On backup access the data saver holds the check (it may pull an image).
        void warmInstalledChangelog().catch(() => undefined);
        void dataSaverActive()
            .then((saver) => (saver ? undefined : checkForUpdate()))
            .catch((error) => console.error("polaris: update watcher tick failed:", error));
        // Rides along rather than starting a timer of its own: both ask "is this
        // deployment waiting on somebody", both are cheap when the answer is no,
        // and one interval is one thing to reason about. An update that widened
        // the App's permissions is also exactly when a new gap appears.
        void notifyGithubPermissionGap();
        // Same reasoning, and the same shape: an indexed read on almost every
        // tick, one download a day. Nothing waits on it - the model pickers cope
        // with an empty catalog - so a failure is logged at debug and retried
        // on the next tick rather than reported to anybody.
        void refreshModelCatalogIfStale().catch(() => undefined);
    };
    setTimeout(tick, FIRST_PASS_MS).unref();
    setInterval(tick, INTERVAL_MS).unref();
}
