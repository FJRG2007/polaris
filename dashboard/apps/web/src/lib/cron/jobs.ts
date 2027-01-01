/**
 * The work Polaris does on a schedule, and how often each piece of it is due.
 *
 * These bodies used to live inside the `/api/cron/*` routes, which meant the only
 * way to run them was over HTTP with a secret - so on an instance where nobody had
 * wired an external scheduler, none of them ran at all. Some had a lazy fallback on
 * a read path and quietly became "runs while somebody is looking"; the rest simply
 * never happened. Here they are ordinary functions, called by the scheduler on a
 * timer and by the routes when somebody would still rather drive them from outside.
 *
 * Two of them take a lease, because two runners doing them at once costs something
 * real: a second backup of the same world, or a second copy of the same
 * notification. The rest are written to be re-run and several already are, from the
 * screens that sweep them lazily.
 */

import { sweepShares } from "@/lib/agents/machine/share";
import { sweepSavedMachines } from "@/lib/agents/machine/saved";
import { sweepMachineLimits } from "@/lib/agents/machine/limit";
import { sweepIdleMachines } from "@/lib/agents/machine/pause";
import { sweepIdleCompaction } from "@/lib/agents/idle-compact";
import { purgeRecycleBin } from "@/lib/deploy/recycle-bin";
import { pruneOldRestorePoints } from "@/lib/restore-points/service";
import { withLease } from "./lease";
import { runKnowledgePass } from "@/lib/polar/knowledge/ingest";
import { sweepTrash } from "@/lib/mailbox/trash";
import { sweepDriveTrash } from "@/lib/trash-service";
import { backfillItemSizes } from "@/lib/drive/limits-service";
import { expireGrants as expireDriveE2eeGrants } from "@/lib/drive/e2ee/service";
import { wakeSnoozed } from "@/lib/mailbox/messages";
import { sweepBounces } from "@/lib/mailbox/bounces";
import { sweepExpiredSends } from "@/lib/vault/sends";
import { sweepOAuth } from "@/lib/mcp/oauth/sweep";
import { sweepRateLimits } from "@/lib/rate-limit-service";
import { sweepDueSends } from "@/lib/mailbox/compose";
import { pruneOrphanDelegateDrafts } from "@/lib/mailbox/delegate-act";
import { pruneTelemetry } from "@/lib/telemetry/store";
import { pruneRiskDevices } from "@/lib/session-risk/prune";
import { rescoreStoredSessions } from "@/lib/session-risk/engine";
import { runPerformanceJob } from "@/lib/telemetry/performance-store";
import { checkCharts } from "@/lib/telemetry/chart-store";
import { runAutoscale } from "@/lib/deploy/autoscaler";
import { appJobs } from "@/lib/app-extensions/registry";
import { resumePurges } from "@/lib/backups/purge";
import { sweepDueBackups } from "@/lib/backups/service";
import { sweepRetention } from "@/lib/retention-service";
import { syncAllPolicies } from "@/lib/router/equipment/clients/policies";
import { reconcileSavedWifi } from "@/lib/router/equipment/wifi-reconcile";
import { watchRouters } from "@/lib/router/alerts/service";
import { scanDueRouters } from "@/lib/router/recommendations/service";
import { runAnnouncementClock } from "@/lib/announcements/service";
import { compactOutages } from "@/lib/connectivity/outage-tracker";
import { pollStarlink } from "@/lib/router/starlink/service";
import { sampleConnectivity } from "@/lib/connectivity/line-sampler";
import { runScheduledSpeedTest } from "@/lib/connectivity/speed-service";
import { runSleepPass } from "@/lib/deploy/sleep-service";
import { sweepOrphanUploads } from "@/lib/mailbox/uploads";
import { sweepUploads } from "@/lib/chat/uploads";
import { sweepPlanUsage } from "@/lib/polar/plan-usage/service";
import { sweepUnsentPolarAttachments } from "@/lib/polar/attachments";
import { sweepTemporaryPolarThreads } from "@/lib/polar/threads";
import { probeDueKeys } from "@/lib/agents/key-probe";
import { pruneBudgetAlerts, sweepKeyBudgets } from "@/lib/agents/key-budget-alerts";
import { sweepEmptyGroups } from "@/lib/chat/chat-service";
import { sweepViewOnce } from "@/lib/chat/view-once";
import { sweepEndedFriendRequestNotices } from "@/lib/friends-service";
import { probeAllDomains } from "@/lib/domain-health-probe";
import { tickServiceCrons } from "@/lib/deploy/service-cron";
import { tickGoalWaits } from "@/lib/agents/session-goal";
import { tickSessionSchedules } from "@/lib/agents/session-schedules";
import { tickAlwaysOn } from "@/lib/polar/always-on/engine";
import { tickDeployAutomations } from "@/lib/deploy/automations";
import { evaluateAlarms } from "@/lib/watch/alarm-evaluator";
import { scanServiceUpdates } from "@/lib/deploy/update-scan";
import { tickAppUpdates } from "@/lib/app-bundles/auto-update";
import { pruneDriveInvites, restoreDriveInviteRemainders } from "@/lib/drive-invites";
import { expireTransfers } from "@/lib/drive-transfer-service";
import { sweepDisposableTransfers } from "@/lib/disposable-transfer-service";
import { runAppMailPass, runMailServerPass } from "@/lib/mail-server/scheduled";
import { runAppStorePass } from "@/lib/deploy/app-store/pass";
import { runVpnPass } from "@/lib/vpn/wireguard-service";
import { runDesiredStatePass } from "@/lib/deploy/desired-state";
import { accountsToSync, syncAccount } from "@/lib/mailbox/sync";
import { sweepDueScheduledMessages } from "@/lib/chat/scheduled";
import { sweepDueReminders } from "@/lib/chat/reminders";
import { sweepExpiredMessages } from "@/lib/chat/vanish";
import { sweepConnectionHealth } from "@/lib/connections/health";
import { pollSpotify } from "@/lib/presence-activity/spotify-poll";
import { pollLastfm } from "@/lib/presence-activity/lastfm-poll";
import { pruneDriveJobs, sweepDriveJobs } from "@/lib/drive-jobs";
import { pruneMoveHistory, sweepLeftCopies, sweepStorageMoves } from "@/lib/storage-moves/service";
import { sweepAppStorage } from "@/lib/storage-moves/app-storage";
import { sweepServerMoves } from "@/lib/server-moves/service";
import { sweepStandbys } from "@/lib/server-moves/standby";
import { sweepServiceServers } from "@/lib/service-servers/service";
import { sweepEmptying } from "@/lib/server-moves/empty";
import { sweepPrivatePaths } from "@/lib/private-paths/service";
import { liftExpiredSuspensions } from "@/lib/user-admin-service";
import { sweepBadgeUnlocks } from "@/lib/badges/badge-service";
import { sweepSilentSessions, sweepStalledStarts } from "@/lib/agents/session-runtime";
import { sweepSessionQueue } from "@/lib/agents/session-queue";
import { releaseHeldWorkflowRuns } from "@/lib/agents/limit-hold";
import { resumeLimitedSessions } from "@/lib/agents/account-rotation";
import { sweepCodexTurnEnds } from "@/lib/agents/codex-turn-failures";
import { advanceActiveRuns } from "@/lib/agents/orchestration-service";
import { syncTaskItems } from "@/lib/agents/task-items";
import { reapLeftoverContainers, reapPoolLeftovers } from "@/lib/agents/leftover-containers";
import { closeDeadServerRuns } from "@/lib/agents/agent-run-service";
import { startWaitingServerRuns } from "@/lib/agents/server-run-slots";
import { sweepSpares } from "@/lib/agents/session-spares";
import { pollPullFacts } from "@/lib/agents/session-pr-facts";
import { sweepFinishes, sweepStalled } from "@/lib/agents/session-finish";
import { sweepReviews } from "@/lib/agents/session-reviewer-service";
import { sweepStaleGitlabReviews } from "@/lib/code-review/gitlab-review";
import { readPool } from "@/lib/agents/session-placement";
import { recheckReach } from "@/lib/agents/pool-reach";
import { removeLeftoverVolumes } from "@/lib/deploy/leftover-volumes";
import { sealAuditChain, verifyAuditChain } from "@/lib/audit-chain";
import { sweepDueDeletions } from "@/lib/scheduled-deletion-service";
import { dispatchDueReminders } from "@/lib/tasks/task-detail-service";
import { syncTracker, trackersToSync } from "@/lib/tasks/trackers/sync";
import { reconcilePrivateNetworks } from "@/lib/deploy/service-networks";
import { ensureManagedCertificates } from "@/lib/tls/managed-certificates";
import { captureRuntimeLogs, pruneRuntimeLogs } from "@/lib/deploy/runtime-logs";
import { drainLogs } from "@/lib/deploy/log-drains";
import { backfillCategories, sweepExpiredCodes } from "@/lib/mailbox/categories";
import { sweepHostSpace, sweepServerSpace } from "@/lib/deploy/host-housekeeping";
import { sweepReleaseImages } from "@/lib/deploy/release-retention";
import { watchDisks } from "@/lib/deploy/disk-watch";
import { settleEngines } from "@/lib/deploy/server-engine";
import { watchDiskHealth } from "@/lib/disk-health/service";
import { watchCrashes } from "@/lib/service-crashes/service";
import { watchOverload } from "@/lib/overload-guard/service";
import { reserve } from "@/lib/overload-guard/reserve";
import { watchdog } from "@/lib/overload-guard/watchdog";
import { ensureOwnProtection } from "@/lib/backups/own-protection";
import { runCutoverPass } from "@/lib/deploy/dns-cutover-service";
import { reapplyAfterClockChange, refreshServiceCategories } from "@/lib/dns-blocker/service";
import { followQueryLog, rollUpHistory } from "@/lib/dns-blocker/insights";
import { runReputationPass } from "@/lib/dns-blocker/reputation-service";
import { sweepExpired as sweepExpiredSignins } from "@/lib/agents/signin-runtime";

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

/** Every connected tracker, one pass each. One that fails leaves the reason on
 *  itself and does not stop the others: a Jira that is down is not a reason for
 *  a Linear to go stale. */
async function syncTrackers(): Promise<number> {
    const ids = await trackersToSync();
    // Caught here as well as inside the sync. `syncTracker` puts the reason on the
    // connection and answers rather than throwing, and this is what makes that
    // promise true from the schedule even when something under it breaks it.
    for (const id of ids) await syncTracker(id).catch(() => undefined);
    return ids.length;
}

/** Mailboxes the sweep works on at once. */
const MAIL_SYNC_PARALLEL = 4;

/**
 * Every mailbox due a pass, one each.
 *
 * A mailbox that fails leaves the reason on itself and does not stop the next
 * one: somebody's expired password is not a reason for everybody else's mail to
 * stop arriving. `syncAccount` already answers rather than throwing, and the
 * catch here is the second line rather than the first.
 *
 * A few at a time rather than one after another: a server that sits on a
 * command holds its connection for minutes, and in a single line every mailbox
 * behind it waited that long too. `syncAccount` keeps one pass per mailbox.
 */
async function syncMailboxes(): Promise<number | { skipped: string }> {
    // On backup access the data saver spaces the passes out rather than stopping
    // them: mail keeps arriving, a quarter-hour late at most, instead of every
    // minute over the backup line.
    if (
        (await (await import("@/lib/backup-access")).dataSaverActive()) &&
        Date.now() - lastMailSync < MAIL_SAVER_GAP_MS
    )
        return { skipped: "Data saver: on backup access" };
    lastMailSync = Date.now();
    const ids = await accountsToSync();
    const queue = [...ids];
    const lane = async () => {
        for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
            await syncAccount(id).catch(() => undefined);
        }
    };
    await Promise.all(Array.from({ length: Math.min(MAIL_SYNC_PARALLEL, queue.length) }, lane));
    return ids.length;
}

/** How far apart mail passes are while the data saver holds them. */
const MAIL_SAVER_GAP_MS = 15 * 60 * 1000;
let lastMailSync = 0;

/**
 * Both disks Polaris is responsible for: its own box, and every server it
 * deploys to.
 *
 * One job rather than two because they are one question - "is anything Polaris
 * put on a disk still there for no reason" - and because a second entry would be
 * a second thing to notice was missing. The server pass runs even when the local
 * one found nothing to do: they fill at completely different rates, and the local
 * box is usually the one with room.
 */
async function sweepEveryDisk(): Promise<{ local: number; servers: number; releases: number }> {
    // Release images first and whatever the disk says: keeping only what a
    // rollback can use is a rule, not a reaction to a full disk, and the prunes
    // below never touch a release image.
    const releases = await sweepReleaseImages().catch(() => []);
    const local = await sweepHostSpace();
    const servers = await sweepServerSpace().catch(() => []);
    return {
        local: local.freed,
        servers: servers.reduce((total, one) => total + one.freed, 0),
        releases: releases.reduce((total, one) => total + one.removed, 0)
    };
}

export interface ScheduledJob {
    /** Names the job everywhere: the route that triggers it, the lease it takes,
     *  and the line it logs. */
    readonly key: string;
    readonly everyMs: number;
    /** How long a lease is held if the process running this one dies partway
     *  through. Null for the jobs where two runners are harmless. */
    readonly leaseMs: number | null;
    /** The pass. Called with no arguments - several are services that take an
     *  optional one of their own - and run inside its `JobContext`, which the
     *  code that wants the signal or a step reads with `currentPass()`. */
    readonly run: () => Promise<unknown>;
    /** How long one pass may run before it is aborted. Defaults to the lease, or
     *  ten minutes for an unleased job, and is never more than thirty. */
    readonly timeoutMs?: number;
    /** Reaches into containers or other machines: runs under the shared ceiling
     *  on such passes, so a slow fleet cannot have all of them going at once. */
    readonly heavy?: boolean;
}

/**
 * Cadences are set by what going late actually costs, not by how cheap the job is.
 *
 * A reminder is asked for at a minute, so it is checked every minute. A temporary
 * ban is only ever lifted by the firewall walk, so that runs often too - but not
 * every minute, because it opens a connection to each running server and there is
 * no ten-minute cool-off that minds being two minutes long. Backups are hourly at
 * their finest, so five minutes is already far below the granularity anybody can
 * choose, and a deletion scheduled for a date does not care about ten.
 */
export const SCHEDULED_JOBS: readonly ScheduledJob[] = [
    {
        key: "polar-knowledge",
        // Short: somebody who just added a source is watching it wait. Each
        // source takes its own lease, so no job-wide one is held.
        everyMs: 15_000,
        leaseMs: null,
        heavy: true,
        run: () => runKnowledgePass()
    },
    {
        key: "announcements",
        // Every minute: a maintenance window starts at a minute somebody wrote,
        // and "in progress" a minute late is the one notice that matters.
        everyMs: MINUTE,
        // Leased as well as claimed row by row: a send fans out to every reader,
        // and one runner doing it is the whole point.
        leaseMs: 5 * MINUTE,
        run: () => runAnnouncementClock()
    },
    {
        key: "polar-plan-usage",
        // Every minute it only looks for accounts that are due: each provider's
        // own floor and backoff decide whether one is asked.
        everyMs: MINUTE,
        // Unleased: each account is claimed on its own row before it is read.
        leaseMs: null,
        run: () => sweepPlanUsage()
    },
    {
        key: "drive-e2ee-grants",
        // Every five minutes. A grant already stops opening the moment it runs
        // out (`activeGrantKeys` checks the time); this pass destroys the keys
        // it kept, so an expired grant holds nothing at rest for long.
        everyMs: 5 * MINUTE,
        // Unleased: one conditional update, and two runners expire the same rows.
        leaseMs: null,
        run: () => expireDriveE2eeGrants()
    },
    {
        key: "retention",
        // Hourly. What this removes is a record nobody is waiting on, and the
        // periods are measured in days - a pass that runs an hour late has
        // removed exactly the same rows.
        everyMs: Number(process.env.POLARIS_RETENTION_SWEEP_MS) || HOUR,
        // Unleased. Each pass names the rows it is deleting by id, so two
        // runners doing it at once delete the same rows and one of them counts
        // zero. Nothing is written twice and nothing is lost.
        leaseMs: null,
        run: sweepRetention
    },
    {
        key: "router-device-policies",
        // Every minute: a device that takes a new DHCP address or a new IPv6 address
        // is outside its policy's lists until this has moved them, and that is the
        // whole length of the gap a restriction can be walked around in.
        everyMs: MINUTE,
        // Leased: two runners would each rewrite the same router's rules and one
        // of them would hold its undo window against the other.
        leaseMs: 2 * MINUTE,
        // Reaches into the operator's routers.
        heavy: true,
        // A router with no devices in a policy costs one short read, and one that
        // does not answer is skipped until the next pass.
        run: () => syncAllPolicies()
    },
    {
        key: "router-starlink",
        // Every minute it only asks whether a look is due: a dish that answers is
        // read every 90 seconds, and a place without one backs off to hours.
        everyMs: MINUTE,
        // Leased: two runners would announce the same outage twice.
        leaseMs: 2 * MINUTE,
        run: () => pollStarlink()
    },
    {
        key: "router-saved-wifi",
        // Every two minutes: saved Wi-Fi that a failed apply left off the controller
        // is put on without anybody pressing Apply. A pass that finds nothing missing
        // only lists the controller's Wi-Fi networks, and a failing one backs off.
        everyMs: 2 * MINUTE,
        // Leased: two runners would each create the same missing network.
        leaseMs: 5 * MINUTE,
        // Reaches into the operator's controllers.
        heavy: true,
        run: () => reconcileSavedWifi()
    },
    {
        key: "router-alerts",
        // Every minute: a state must hold for three passes before it is announced.
        everyMs: MINUTE,
        // Leased: two runners would announce the same drop twice.
        leaseMs: 2 * MINUTE,
        // Reaches into the operator's routers.
        heavy: true,
        // Reuses the status and the device list Router already reads; a router that
        // does not answer is itself the news, and the rest keep their state.
        run: () => watchRouters()
    },
    {
        key: "router-recommendations",
        // Every hour it only looks at the routers whose last scan is six hours old.
        everyMs: HOUR,
        // Leased: two runners would send the same notice twice.
        leaseMs: 2 * HOUR,
        // Reaches into the operator's routers.
        heavy: true,
        run: () => scanDueRouters()
    },
    {
        key: "connectivity-outages",
        // Every six hours. It folds outages that have just turned a year old into
        // their month, and nothing reads that roll-up closer than a month apart.
        everyMs: 6 * HOUR,
        // Unleased. A pass deletes the rows it rolls up in the same transaction
        // and rolls back if another runner removed any of them first, so two at
        // once count every outage exactly once.
        leaseMs: null,
        run: compactOutages
    },
    {
        key: "connectivity-samples",
        // Every minute: the line's latency and loss, and the down or up that two
        // samples in a row decide. A late pass is a minute of history missing and
        // a notification a minute late.
        everyMs: MINUTE,
        // Leased: two samplers would each announce the same outage.
        leaseMs: 2 * MINUTE,
        run: sampleConnectivity
    },
    {
        key: "connectivity-speed",
        // Every five minutes it only asks whether a test is due; the schedule,
        // the budget and a busy line decide whether one actually runs.
        everyMs: 5 * MINUTE,
        // Leased: two runners would each spend the line on a test.
        // Longer than the five-minute cadence, as every lease here is: a capped
        // test ends well inside it and releases it on the way out.
        leaseMs: 10 * MINUTE,
        run: () => runScheduledSpeedTest()
    },
    {
        key: "lan-address-follow",
        // Every minute, and first at boot: a server that comes back on another
        // lease leaves its DNS server unable to start and every device in the
        // house without names, so this sets how long that lasts. It also
        // restarts the call server when the preferred address changes. A quiet
        // pass reads one file, two settings and two rows.
        everyMs: MINUTE,
        // Leased: two web containers during an update would both redeploy the
        // DNS server and both announce the move.
        leaseMs: 5 * MINUTE,
        run: async () => (await import("@/lib/lan-address-follow")).followLanAddress()
    },
    {
        key: "dns-blocker-devices",
        // Every five minutes, and first at boot: sends each managed router's
        // devices to the filter once it answers, so an install from before this
        // is covered too. A pass with every router done reads a few rows.
        everyMs: 5 * MINUTE,
        // Leased: two runners would write the same router's rules at once.
        leaseMs: 10 * MINUTE,
        run: async () => (await import("@/lib/dns-blocker/auto-send")).sendDevicesToFilter()
    },
    {
        key: "dns-blocker-clock",
        // Every fifteen minutes, so a daylight-saving change has moved the ad
        // blocker's schedules within minutes of the clock moving. A pass that
        // finds the configuration current reads two rows and renders it once.
        everyMs: 15 * MINUTE,
        // Leased: two runners would each redeploy the DNS server, and the
        // second restart would drop the answers the first had just resumed.
        leaseMs: 20 * MINUTE,
        run: () => reapplyAfterClockChange()
    },
    {
        key: "dns-blocker-history",
        // Hourly. A finished day is rolled up the first pass after midnight UTC,
        // and the DNS server keeps each day a day past what is asked of it, so
        // a pass that runs hours late still finds the file.
        everyMs: HOUR,
        // Leased: a pass reads whole days of log from the DNS server, and two at
        // once would each read the same files (the row itself is written once).
        leaseMs: 2 * HOUR,
        run: () => rollUpHistory()
    },
    {
        key: "dns-blocker-log",
        // Every five minutes, and first shortly after boot: keeps this
        // process's read of the last 24 hours of lookups caught up, so the
        // Network filter opens on it instead of copying both days' files. A
        // pass reads what was written since the last one, a few commands'
        // worth; with no DNS server it reads one row.
        everyMs: 5 * MINUTE,
        // Unleased: what it reads is held by each process for its own screens.
        leaseMs: null,
        run: () => followQueryLog()
    },
    {
        key: "dns-blocker-services",
        // Daily: a service added to a group blocked whole is blocked within a
        // day. A pass with no group blocked reads one row.
        everyMs: 24 * HOUR,
        // Longer than the gap between passes, as every lease here is.
        leaseMs: 25 * HOUR,
        run: () => refreshServiceCategories()
    },
    {
        key: "dns-blocker-reputation",
        // Every five minutes: how long a domain nobody had asked for before
        // goes unchecked after its first visit. A pass with the lookups off
        // reads two rows; one with them on asks about twenty names at most.
        everyMs: 5 * MINUTE,
        // Leased: two passes would each spend the budget on the same names.
        leaseMs: 10 * MINUTE,
        run: () => runReputationPass()
    },
    {
        key: "dns-cutovers",
        // Every minute: a cutover's lowered TTL is a minute, so a minute is the
        // finest step at which a resolver's answer can have changed. Free when
        // nothing is moving.
        everyMs: MINUTE,
        // Leased. Each step claims its phase before it acts, so a second runner
        // does nothing, but there is no reason to ask the resolvers twice.
        leaseMs: 5 * MINUTE,
        run: runCutoverPass
    },
    {
        key: "audit-seal",
        // Every minute, so an entry is part of the chain within a minute of being
        // written - the window in which deleting it leaves no trace. Free once
        // there is nothing unsealed.
        everyMs: MINUTE,
        // Leased, and this one matters more than most: it is the chain's only
        // writer, and two passes at once would hand out the same places twice.
        leaseMs: 5 * MINUTE,
        run: async () => ({ sealed: await sealAuditChain() })
    },
    {
        key: "audit-verify",
        // Daily. Verification walks the whole chain, which is the one expensive
        // read here, and the answer is kept for the screen that shows it.
        everyMs: 24 * HOUR,
        // Longer than the gap between passes, as every lease here is.
        leaseMs: 25 * HOUR,
        run: async () => {
            const result = await verifyAuditChain();
            return { ok: result.ok, checked: result.checked };
        }
    },
    {
        key: "telemetry-prune",
        // Hourly, like retention and for the same reason: what it removes is a
        // stack trace older than the project keeps, and a pass that runs late
        // removes exactly the same rows. The daily counts are not touched, so a
        // chart does not develop a hole where the events used to be.
        everyMs: Number(process.env.POLARIS_TELEMETRY_PRUNE_MS) || HOUR,
        // Unleased. Two runners delete the same rows and one of them counts
        // zero; nothing is written and nothing is lost.
        leaseMs: null,
        run: pruneTelemetry
    },
    {
        key: "risk-devices-prune",
        // Daily: a device record goes after months unseen, so a day late
        // removes the same rows.
        everyMs: 24 * HOUR,
        // Unleased. Two runners delete the same rows and one of them counts zero.
        leaseMs: null,
        run: () => pruneRiskDevices()
    },
    {
        key: "session-risk-rescore",
        // Hourly, so an update corrects idle sessions soon after it lands.
        everyMs: HOUR,
        // Unleased. A second runner finds the rows already corrected.
        leaseMs: null,
        run: rescoreStoredSessions
    },
    {
        key: "drive-invites-prune",
        // Every ten minutes, for the step that puts back what an accepted
        // invitation left for after an earlier end date: a person waits that long
        // for the rest of their access. What the prune removes was over weeks ago,
        // and a pass takes one batch, so a large backlog goes within days.
        everyMs: 10 * MINUTE,
        // Unleased. Two runners delete the same rows and one of them counts zero;
        // a remainder is taken under the grant's lock, so two put one back once.
        leaseMs: null,
        run: async () => {
            const restored = await restoreDriveInviteRemainders();
            return { ...(await pruneDriveInvites()), restored: restored.restored };
        }
    },
    {
        key: "telemetry-metrics",
        // A limit is over some minutes, so a minute's wait does not change what it says.
        everyMs: MINUTE,
        // Two passes at once would work out every limit twice and tell it once.
        leaseMs: 5 * MINUTE,
        run: () => checkCharts()
    },
    {
        key: "telemetry-performance",
        // Every ten minutes: a page that turned slow is an issue within the
        // quarter hour, and each pass reads only the routes that reported in
        // the last day, a bounded batch at a time.
        everyMs: 10 * MINUTE,
        // Longer than the gap, as every lease here is: two passes at once would
        // fold the same hours into their day twice.
        leaseMs: 15 * MINUTE,
        run: () => runPerformanceJob()
    },
    {
        key: "drive-jobs",
        // The backstop behind the kick a button press gives a new job: one whose
        // worker died mid-batch, one queued by a process that then restarted, one
        // left running by a container that went away during a rollover. Often
        // enough that a lost job is picked up in a minute rather than an hour.
        everyMs: Number(process.env.POLARIS_DRIVE_JOBS_MS) || MINUTE,
        // Unleased. Each job is taken under its own lease inside the sweep, which
        // is the lock that matters - two runners here find nothing to take and
        // return.
        leaseMs: null,
        run: sweepDriveJobs
    },
    {
        key: "storage-moves",
        // The backstop behind the kick the Move button gives: a move whose worker
        // went away with the container during a rollover is picked up here, at
        // the step it had reached. Each move is taken under its own lease.
        everyMs: Number(process.env.POLARIS_STORAGE_MOVES_MS) || MINUTE,
        leaseMs: null,
        run: sweepStorageMoves
    },
    {
        key: "server-moves",
        // Carries on a service's move to another server whose worker went away with
        // the container during an update, and follows DNS for the ones waiting on
        // it. Each move is taken under its own lease.
        everyMs: MINUTE,
        leaseMs: null,
        run: sweepServerMoves
    },
    {
        key: "server-standby",
        // Whether the servers of the services with a backup server answer. Often: how
        // long a service is down when its server dies starts with noticing.
        everyMs: 15_000,
        // Leased, so a silence is counted once. A pass only asks and starts: images
        // are carried outside it.
        leaseMs: 2 * MINUTE,
        run: sweepStandbys
    },
    {
        key: "service-servers",
        // Whether each server of the services that run on several answers for them, so
        // nobody is led to one that stopped.
        everyMs: 15_000,
        // Leased, so a silence is counted once. Releases are started outside a pass.
        leaseMs: 2 * MINUTE,
        run: sweepServiceServers
    },
    {
        key: "server-emptying",
        // Every minute: the next service leaves soon after the one before arrived.
        everyMs: MINUTE,
        // Leased: two passes would each start a service moving, and only one goes at
        // a time.
        leaseMs: 10 * MINUTE,
        run: sweepEmptying
    },
    {
        key: "private-paths",
        // The connections that let services on different servers call each other by
        // name: brought up where they are needed, taken away where nothing needs them.
        everyMs: 2 * MINUTE,
        // Leased: two passes would start the same ends twice. Long enough for several
        // servers that do not answer.
        leaseMs: 15 * MINUTE,
        run: () => sweepPrivatePaths()
    },
    {
        key: "storage-move-leftovers",
        // Hourly. A copy a failed move could not empty waits on the NAS until
        // this finds it, and a finished move is history for months - neither is
        // urgent, and emptying a copy runs a container.
        everyMs: HOUR,
        // No lease: each failed move is worked under the move's own lease, and
        // the history is deleted by id.
        leaseMs: null,
        run: async () => ({ ...(await sweepLeftCopies()), ...(await pruneMoveHistory()) })
    },
    {
        key: "app-storage",
        // Measures every app's data inside its container.
        heavy: true,
        // Takes each stopped service with a storage mode to where that mode keeps
        // it: a parked one to the NAS once it has been stopped for a while, and
        // every game server to the instance's choice when owners may not choose.
        everyMs: Number(process.env.POLARIS_APP_STORAGE_MS) || 5 * MINUTE,
        leaseMs: 10 * MINUTE,
        run: sweepAppStorage
    },
    {
        key: "deploy-recycle-bin",
        // Hourly. Retention is counted in days; a purge an hour late frees the
        // same data. Each pass purges a bounded handful, so a large bin drains
        // over several passes instead of holding one for long.
        everyMs: HOUR,
        // Longer than the interval, so a slow pass is never joined by the next
        // one purging the same rows.
        leaseMs: 2 * HOUR,
        run: async () => ({ ...(await purgeRecycleBin()), ...(await pruneOldRestorePoints()) })
    },
    {
        key: "drive-jobs-prune",
        // Daily. A finished job is worth keeping only long enough for the screen
        // that started it to see that it finished.
        everyMs: Number(process.env.POLARIS_DRIVE_JOBS_PRUNE_MS) || 24 * HOUR,
        leaseMs: null,
        run: pruneDriveJobs
    },
    {
        key: "backups",
        // Archives inside containers.
        heavy: true,
        everyMs: Number(process.env.POLARIS_BACKUP_SWEEP_MS) || 5 * MINUTE,
        // Long, because the work is: this is the one that archives worlds and
        // dumps databases. A pass bounds itself, so twice that bound leaves room
        // for the copy in flight when the budget ran out.
        leaseMs: 20 * MINUTE,
        // Held by the data saver while the domain is on backup access: a world
        // archive or database dump copied off-site would fill the backup line.
        run: async () =>
            (await (await import("@/lib/backup-access")).dataSaverActive())
                ? { skipped: "Data saver: on backup access" }
                : {
                      ...(await resumePurges().catch(() => ({ resumed: 0 }))),
                      ...(await sweepDueBackups())
                  }
    },
    {
        key: "connection-health",
        // Slow on purpose. A token expires on a date rather than at a moment,
        // nothing here is undone by hearing about it four hours late, and every
        // pass is a request per linked account to somebody else's API.
        everyMs: Number(process.env.POLARIS_CONNECTION_HEALTH_MS) || 4 * HOUR,
        // Leased, and for longer than the gap between passes as every lease
        // here is: two runners would each raise the announcement before either
        // wrote that it had been made, which is the one thing this must not do.
        leaseMs: 5 * HOUR,
        run: sweepConnectionHealth
    },
    {
        key: "mail-sync",
        // Every minute, but a mailbox is only asked when its own interval has
        // passed - the default is five minutes and its owner can set it lower.
        // The job running often is what makes that setting mean anything.
        everyMs: Number(process.env.POLARIS_MAIL_SYNC_MS) || MINUTE,
        // Leased. Two passes over the same mailbox at once is two IMAP sessions
        // per account, which is how a client gets rate limited by Gmail.
        leaseMs: 10 * MINUTE,
        run: syncMailboxes
    },
    {
        key: "mail-server",
        // The mail servers Polaris runs: whether each still answers, and the
        // DMARC reports that arrived in its report mailbox since the last pass.
        // Receivers send those daily, so a quarter of an hour is prompt enough.
        everyMs: 15 * MINUTE,
        // Leased: two passes would read the same report mailbox at once. Does
        // nothing on a Polaris that has not installed the Mail server app.
        leaseMs: 20 * MINUTE,
        run: runMailServerPass
    },
    {
        key: "app-mail",
        // Every minute, which is the soonest a message that could not leave is
        // tried again. One indexed read when nothing is waiting.
        everyMs: MINUTE,
        // Leased, so a slow server is not asked by two passes at once. Each
        // message is claimed on its own besides.
        leaseMs: 10 * MINUTE,
        run: runAppMailPass
    },
    {
        key: "app-store",
        // What deployed apps kept that ran out of time, and the bytes of files
        // they replaced or removed. Neither can be read any more: this only gives
        // the room back.
        everyMs: 10 * MINUTE,
        leaseMs: 15 * MINUTE,
        run: runAppStorePass
    },
    {
        key: "vpn-nodes",
        // What each device used, and whoever ran out of allowance or time leaves
        // the node's peer list. Does nothing until a node exists.
        everyMs: 5 * MINUTE,
        leaseMs: 10 * MINUTE,
        run: runVpnPass
    },
    {
        key: "mail-categories",
        // Every minute while there is a backlog, and free once there is not:
        // the pass looks for messages with no category and stops finding any.
        everyMs: MINUTE,
        // Leased, because two passes would decide the same batch twice.
        leaseMs: 5 * MINUTE,
        run: async () => {
            const sorted = await backfillCategories();
            const cleared = await sweepExpiredCodes();
            return { sorted, cleared };
        }
    },
    {
        key: "mail-send",
        // The safety net under the in-process timer, for anything a restart
        // dropped. A message queued a moment before a deploy goes late rather
        // than never.
        everyMs: Number(process.env.POLARIS_MAIL_SEND_MS) || MINUTE,
        // Leased, because sending twice is the one thing this must not do.
        leaseMs: 5 * MINUTE,
        run: sweepDueSends
    },
    {
        key: "mail-bounces",
        // What came back about what was sent. Five minutes, because the thing
        // being waited for took minutes to hours to arrive and nothing is
        // watching the screen for it - and because a pass only reads mailboxes
        // that are actually waiting to hear about a message.
        everyMs: 5 * MINUTE,
        // Leased: two passes would read the same reports and tell somebody
        // twice about the same message not arriving.
        leaseMs: 10 * MINUTE,
        run: sweepBounces
    },
    {
        key: "mail-snooze",
        // A snooze is set to an hour, so a pass every five minutes is already
        // finer than anybody chooses.
        everyMs: 5 * MINUTE,
        // Unleased: waking a message twice is setting the same column to null
        // twice.
        leaseMs: null,
        run: wakeSnoozed
    },
    {
        key: "mail-trash",
        // Once a day: what this does is delete mail that has been in a bin for
        // thirty days, and the hour it happens on the thirtieth is nobody's
        // business. Leased, because two passes are two IMAP sessions per mailbox
        // and the large services answer that by rate limiting the account.
        everyMs: 24 * HOUR,
        leaseMs: 25 * HOUR,
        run: sweepTrash
    },
    {
        key: "drive-trash",
        // Every few hours, so "after a day" means about a day. Leased: two
        // passes would each ask the storage to delete the same files.
        everyMs: 6 * HOUR,
        leaseMs: 7 * HOUR,
        run: sweepDriveTrash
    },
    {
        key: "drive-sizes",
        // Measures what people already keep, a batch a pass, once a storage cap
        // is set. Leased: two passes would stat the same files twice.
        everyMs: 10 * MINUTE,
        leaseMs: 15 * MINUTE,
        run: backfillItemSizes
    },
    {
        key: "mail-uploads",
        // Files somebody attached in a composer they then closed. Nothing is
        // waiting on this.
        everyMs: HOUR,
        leaseMs: null,
        run: sweepOrphanUploads
    },
    {
        key: "mail-delegate-drafts",
        // What a delegate left unsent on a mailbox no longer lent to them,
        // which nobody can reach any more. Nothing is waiting on this.
        everyMs: HOUR,
        leaseMs: null,
        run: () => pruneOrphanDelegateDrafts()
    },
    {
        key: "chat-uploads",
        // The same thing for a conversation: a file streamed to the storage by
        // somebody who then closed the tab without sending. Hourly, and nothing is
        // waiting on it - what it reclaims is disk.
        everyMs: HOUR,
        leaseMs: null,
        run: sweepUploads
    },
    {
        key: "polar-media-jobs",
        // Every minute: a video whose process went away (a restart, an update)
        // is taken up again, or marked as interrupted when it cannot be.
        everyMs: MINUTE,
        // Unleased: each job is claimed on its own row.
        leaseMs: null,
        run: async () => (await import("@/lib/polar/media/service")).sweepMediaJobs()
    },
    {
        key: "polar-engine-updates",
        // Daily: asks llama.cpp's and Ollama's releases for newer builds. A
        // server takes llama.cpp the next time it loads a model, and Ollama
        // only while nothing is loaded.
        everyMs: 24 * HOUR,
        // Longer than the gap between passes, as every lease here is.
        leaseMs: 25 * HOUR,
        run: async () => {
            const llama = await import("@/lib/polar/local-models/engine-service");
            const found = await llama.checkEngineReleases();
            await (await import("@/lib/polar/local-models/ollama-updates")).autoUpdateOllama();
            return found;
        }
    },
    {
        key: "polar-unsent-files",
        // A file given to Polar that no saved message carries: taken out of the
        // composer, or left there when the tab closed. Hourly; it only reclaims disk.
        everyMs: HOUR,
        leaseMs: null,
        run: sweepUnsentPolarAttachments
    },
    {
        key: "polar-key-probe",
        // Every ten minutes, a bounded batch of the keys due: each key is asked
        // every few hours at most, and backs off while its provider says
        // nothing useful (`key-probe.ts`). Leased: one runner a deployment.
        everyMs: 10 * MINUTE,
        leaseMs: 15 * MINUTE,
        run: () => probeDueKeys()
    },
    {
        key: "polar-key-budgets",
        // Every five minutes: an 80% warning an hour late has lost its point.
        // Leased, and each alert is also claimed by a unique row, so a second
        // runner could not send one twice anyway.
        everyMs: 5 * MINUTE,
        leaseMs: 10 * MINUTE,
        run: async () => {
            const run = await sweepKeyBudgets();
            await pruneBudgetAlerts().catch(() => 0);
            return run;
        }
    },
    {
        key: "polar-temporary-chats",
        // A temporary chat whose tab closed without saying so: gone a day after
        // its last message. Hourly; nothing reads them in the meantime.
        everyMs: HOUR,
        leaseMs: null,
        run: async () => {
            await sweepTemporaryPolarThreads();
        }
    },
    {
        key: "chat-view-once",
        // A view-once file nobody can open any more: everyone had their look,
        // or it waited fourteen days. Hourly - what it reclaims is disk, and a
        // file is refused to everyone the moment it is past its wait anyway.
        everyMs: HOUR,
        leaseMs: null,
        run: async () => {
            await sweepViewOnce();
        }
    },
    {
        key: "chat-empty-groups",
        // A group whose last member went some other way than leaving - an
        // account deleted takes its memberships with it. Hourly: nobody can see
        // an empty group, so this only reclaims what it was holding.
        everyMs: HOUR,
        leaseMs: null,
        run: sweepEmptyGroups
    },
    {
        key: "friend-request-notices",
        // "Wants to be added" alerts whose request was answered, withdrawn or
        // ended by a block before those paths tidied their own. Hourly, a page
        // per pass: nothing is waiting on it.
        everyMs: HOUR,
        leaseMs: null,
        run: sweepEndedFriendRequestNotices
    },
    {
        key: "service-crons",
        // Every minute, because a cron's finest grain is the minute. Not leased:
        // each firing is claimed by a compare-and-swap on the job's own row, so
        // two processes cannot both start the same one, and a lease here would
        // hold every job hostage to the slowest.
        everyMs: MINUTE,
        leaseMs: null,
        run: tickServiceCrons
    },
    {
        key: "session-schedules",
        // Every minute, a cron's finest grain. Not leased, for the same reason
        // as scheduled jobs: each firing is claimed by a compare-and-swap on the
        // schedule's own `nextRunAt`, so two processes cannot start it twice.
        everyMs: MINUTE,
        leaseMs: null,
        run: async () => ({
            ...(await tickSessionSchedules()),
            events: await (await import("@/lib/agents/schedule-events")).tickScheduleEvents(),
            goals: await tickGoalWaits()
        })
    },
    {
        key: "polar-always-on",
        // Every minute. Not leased: every wake and run is claimed by a
        // compare-and-set on its own row, so two processes cannot take one.
        everyMs: MINUTE,
        leaseMs: null,
        run: () => tickAlwaysOn()
    },
    {
        key: "deploy-automations",
        // Every minute, a cron's finest grain. Leased, so one process walks the
        // due rules; each firing is also claimed by a compare-and-swap on the
        // rule's own `nextRunAt`, so the on-demand route cannot start it twice.
        everyMs: MINUTE,
        leaseMs: 5 * MINUTE,
        run: () => tickDeployAutomations()
    },
    {
        key: "service-autoscale",
        // Every minute: the decision counts consecutive readings, and a minute is
        // the grain its thresholds are written in. Leased, so two processes never
        // read the same streak and both add a replica.
        everyMs: MINUTE,
        leaseMs: 5 * MINUTE,
        run: () => runAutoscale()
    },
    {
        key: "service-sleep",
        // Every fifteen seconds: this is also what wakes a sleeping service, and the
        // visitor is looking at the waking page for as long as it takes. A pass with
        // no service that sleeps reads nothing.
        everyMs: 15_000,
        // Leased, so two processes never both stop or start the same container.
        leaseMs: 2 * MINUTE,
        run: () => runSleepPass()
    },
    {
        key: "activity-spotify",
        // Every five seconds, and almost every pass asks nothing: each linked
        // account carries its own next moment (a track's end, at most thirty
        // seconds on, never sooner than five, backing off to five minutes when
        // nothing plays), and only accounts that are here with sharing on - or
        // listening along - are asked at all. With no Spotify app connected it
        // reads one row.
        everyMs: 5_000,
        // Leased: two runners would ask Spotify everything twice, and put every
        // listen-along song on twice.
        leaseMs: 2 * MINUTE,
        run: () => pollSpotify()
    },
    {
        key: "activity-lastfm",
        // Every five seconds, and each person is asked at most once in ten
        // (longer while nothing plays). Only people here, sharing music, with no
        // Spotify link of their own. With no Last.fm key connected it reads one row.
        everyMs: 5_000,
        // Leased: two runners would ask Last.fm about everybody twice.
        leaseMs: 2 * MINUTE,
        run: () => pollLastfm()
    },
    {
        key: "service-desired-state",
        // Every five minutes. A service somebody stopped is stopped for good, so
        // this is only ever repairing the rare stop whose container half failed -
        // and the machine is asked once per target, about services that are
        // believed to be down and usually are.
        everyMs: 5 * MINUTE,
        // Leased, so two processes never both stop the same container.
        leaseMs: 10 * MINUTE,
        run: () => runDesiredStatePass()
    },
    {
        key: "update-scan",
        // Half-hourly: a registry is asked once per image and tag and GitHub once
        // per repository service, and nothing published is urgent to the minute.
        // Unleased: two passes write the same answer.
        everyMs: 30 * MINUTE,
        leaseMs: null,
        run: () => scanServiceUpdates()
    },
    {
        key: "outbound-hosts",
        // Every minute, in every runner and not leased: each process notes its own
        // connections, and each has to learn which names were cut off.
        everyMs: MINUTE,
        leaseMs: null,
        run: async () => (await import("@/lib/outbound/service")).recordOutbound()
    },
    {
        key: "weekly-summary",
        // Half-hourly: it only does anything on a Monday, and a large instance is
        // told a few hundred people at a time.
        everyMs: 30 * MINUTE,
        // Leased, although each person's week is claimed on its own.
        leaseMs: 60 * MINUTE,
        run: async () => (await import("@/lib/deploy/weekly-summary")).sendWeeklySummaries()
    },
    {
        key: "analytics-payments",
        // Hourly: a passing look at each connected account, well inside what Stripe
        // lets an account be read in a month.
        everyMs: 60 * MINUTE,
        // Leased, so an account is read once at a time.
        leaseMs: 90 * MINUTE,
        run: async () => (await import("@/lib/analytics-revenue/service")).syncAllPayments()
    },
    {
        key: "page-previews",
        // A few each pass, soon after a release is up.
        everyMs: 2 * MINUTE,
        // Leased, so a server never runs two browsers for the same page. As long as
        // the first pass on a server can take, which fetches the browser.
        leaseMs: 20 * MINUTE,
        run: async () => (await import("@/lib/deploy/page-previews")).sweepPagePreviews()
    },
    {
        key: "secret-sources",
        // Ticks every minute; each source is read every five.
        everyMs: MINUTE,
        // Leased, so a change restarts the services that use it once.
        leaseMs: 10 * MINUTE,
        run: async () => (await import("@/lib/deploy/secret-sources/service")).sweepSecretSources()
    },
    {
        key: "registry-logins",
        // Hourly, for logins last tried over a day ago and tokens about to expire, and
        // for servers that do not have the Docker Hub mirror yet.
        everyMs: 60 * MINUTE,
        // Leased, so nobody is told twice about the same login.
        leaseMs: 90 * MINUTE,
        run: async () => ({
            ...(await (await import("@/lib/registries/registry-health")).sweepRegistryLogins()),
            mirrors: await (await import("@/lib/registries/mirror")).sweepMirror()
        })
    },
    {
        key: "app-updates",
        // Ticks every five minutes; a pass runs every six hours, sooner while
        // the registry could not be reached (`tickAppUpdates` keeps that pace).
        everyMs: 5 * MINUTE,
        // Leased: a pass updates apps and announces releases, and two at once
        // would race the same update and say the same thing twice.
        leaseMs: 30 * MINUTE,
        run: () => tickAppUpdates()
    },
    {
        key: "runtime-logs",
        // Every minute. What a service printed is kept by reading its tail and
        // storing what is new, so the gap between passes is the most a service
        // can print before the middle of it is lost, and a minute is what keeps
        // that gap to a tail's worth for anything but a flood.
        everyMs: Number(process.env.POLARIS_RUNTIME_LOG_CAPTURE_MS) || MINUTE,
        // Leased: each pass reads the newest line kept and stores what follows
        // it, so two passes at once would both store the same lines.
        leaseMs: 5 * MINUTE,
        run: captureRuntimeLogs
    },
    {
        key: "log-drains",
        // Every minute, as often as lines are kept.
        everyMs: MINUTE,
        // Leased: two passes would send the same lines twice.
        leaseMs: 5 * MINUTE,
        run: () => drainLogs()
    },
    {
        key: "service-crashes",
        // Every minute: a service that keeps going down is news, and what the
        // engine says of the last run is only there until the next one starts.
        everyMs: MINUTE,
        // Leased: two passes would each tell the same crash.
        leaseMs: 5 * MINUTE,
        run: () => watchCrashes()
    },
    {
        key: "runtime-logs-prune",
        // Hourly. The bounds are a week and a count per service, and a pass that
        // runs an hour late removes the same lines.
        everyMs: Number(process.env.POLARIS_RUNTIME_LOG_PRUNE_MS) || HOUR,
        // Unleased: two runners delete the same lines and one of them counts
        // zero.
        leaseMs: null,
        run: async () => ({ removed: await pruneRuntimeLogs() })
    },
    {
        key: "chat-scheduled",
        // Every minute, and the floor on how far ahead a message may be
        // scheduled is the same minute: anything finer would be a promise the
        // sweep cannot keep, and anything coarser is a message that goes late by
        // as much as the gap.
        everyMs: Number(process.env.POLARIS_CHAT_SCHEDULE_MS) || MINUTE,
        // Leased, because sending twice is the one thing this must not do.
        leaseMs: 5 * MINUTE,
        run: sweepDueScheduledMessages
    },
    {
        key: "chat-media-shapes",
        // Hourly, a bounded number of pictures a pass: the size and blur of
        // pictures sent before they were measured, filled in a little at a time
        // - see `lib/chat/media-backfill`. Nothing waits on it.
        everyMs: HOUR,
        // Leased so two runners do not read the same pictures off the storage;
        // a row is only ever written while it is still unmeasured, so a second
        // pass is harmless either way.
        leaseMs: 2 * HOUR,
        run: async () => (await import("@/lib/chat/media-backfill")).backfillMediaShapes()
    },
    {
        key: "chat-reminders",
        // Every minute, for the same reason as the scheduled messages above: a
        // reminder is asked for at a minute, and the soonest one may be set is
        // a minute away.
        everyMs: Number(process.env.POLARIS_CHAT_REMINDER_MS) || MINUTE,
        // Leased so two runners do not both walk the list. Each row is claimed
        // before it fires as well, which is what makes a second pass harmless.
        leaseMs: 5 * MINUTE,
        run: () => sweepDueReminders()
    },
    {
        key: "chat-disappearing",
        // Every minute: a disappearing message is already never served past its
        // expiry, so this is what makes it gone from the disk as well. Bounded
        // per run; what is left is the next minute's.
        everyMs: MINUTE,
        leaseMs: 5 * MINUTE,
        run: async () => ({ removed: await sweepExpiredMessages() })
    },
    {
        key: "task-trackers",
        // A connected Linear or Jira is read on a timer rather than pushed to:
        // both can push, and neither can push to a Polaris that is not on the
        // public internet - which most of them are not. Two minutes is as far
        // behind somebody else's board as anybody notices.
        everyMs: Number(process.env.POLARIS_TRACKER_SYNC_MS) || 2 * MINUTE,
        // Leased, because two passes over one connection would create the same
        // issue as two tasks: the link that stops that is written after the task.
        leaseMs: 10 * MINUTE,
        run: syncTrackers
    },
    {
        key: "agent-queue",
        // Sessions waiting for a slot, and orchestration tasks whose turn has
        // come. A Stop already sweeps the moment it frees a slot; this catches a
        // session that ended on its own, and every queue left by a restart.
        everyMs: MINUTE,
        leaseMs: 5 * MINUTE,
        run: sweepAgentQueue
    },
    {
        key: "agent-sessions",
        // A session reports through its own hooks, so silence is the only signal
        // there is that its container was reaped or its server went away. Five
        // minutes rather than thirty, because the other half of this pass is a
        // sign-in container somebody opened and walked away from, which holds
        // that account's only slot: the next attempt is refused until this
        // clears it, and that is a wait a person is sitting through.
        everyMs: Number(process.env.POLARIS_SESSION_SWEEP_MS) || 5 * MINUTE,
        // Leased now that it tears containers down. Two runners removing the
        // same one race each other, and the one that loses fails on a container
        // the other already took.
        leaseMs: 10 * MINUTE,
        run: sweepAgentLeftovers
    },
    {
        key: "agent-pull-facts",
        // The fallback for pull requests no webhook refreshed: an instance with
        // no public address gets none, and a missed delivery is never resent.
        // Five minutes, the age past which a fact is read again; each pass asks
        // GitHub about at most 25 pull requests, stalest first.
        everyMs: Number(process.env.POLARIS_PULL_FACTS_SWEEP_MS) || 5 * MINUTE,
        // Leased: two runners would ask GitHub about the same pull requests
        // twice, out of the same installation's quota.
        leaseMs: 10 * MINUTE,
        // Work left to finish on its own that never reached its pull request
        // has no facts to poll, so it is looked for first.
        run: async () => {
            await sweepFinishes().catch((error: unknown) =>
                console.error("polaris: unfinished sessions could not be swept:", error)
            );
            await sweepStalled().catch((error: unknown) =>
                console.error("polaris: stuck sessions could not be picked up:", error)
            );
            return pollPullFacts();
        }
    },
    {
        key: "agent-session-reviews",
        // Collects reviewer passes whose container has exited, and stops one
        // past its timeout. Leased: two runners would read the same logs. The
        // GitLab reviews a restart interrupted are closed in the same pass.
        everyMs: Number(process.env.POLARIS_SESSION_REVIEW_SWEEP_MS) || MINUTE,
        leaseMs: 5 * MINUTE,
        run: async () => {
            await sweepStaleGitlabReviews().catch((error: unknown) =>
                console.error("polaris: interrupted GitLab reviews could not be closed:", error)
            );
            return sweepReviews();
        }
    },
    {
        key: "task-reminders",
        everyMs: Number(process.env.POLARIS_REMINDER_SWEEP_MS) || MINUTE,
        leaseMs: 2 * MINUTE,
        run: dispatchDueReminders
    },
    {
        key: "scheduled-deletions",
        everyMs: Number(process.env.POLARIS_DELETION_SWEEP_MS) || 10 * MINUTE,
        leaseMs: null,
        // No connection id: that argument is the browser-driven path, which is
        // throttled per connection. This is the pass that catches what nobody
        // browsed.
        run: () => sweepDueDeletions()
    },
    {
        key: "vault-sends",
        everyMs: 15 * MINUTE,
        // No lease: deleting what is already past its date is the same work
        // however many runners do it, and a second one finds nothing left.
        leaseMs: null,
        // A Send's deletion date is a promise to whoever made it. Enforcing it
        // only when somebody opens the link would mean a Send nobody opened
        // sitting there forever, which is the case it was set for.
        run: () => sweepExpiredSends()
    },
    {
        key: "oauth-sweep",
        // Hourly. What it removes is an expired code or token, a disconnected
        // connection past its grace, and an app registration nobody approved -
        // none of it can be presented or shown, so an hour late removes the
        // same rows.
        everyMs: HOUR,
        // No lease: each batch names its rows by id, so two runners delete the
        // same rows and one of them counts zero.
        leaseMs: null,
        run: () => sweepOAuth()
    },
    {
        key: "rate-limit-sweep",
        // Hourly. A counter is keyed per visitor IP, per link, per account, so
        // a busy public page leaves a row per visitor; one whose window has run
        // out counts nothing and goes.
        everyMs: HOUR,
        // No lease, for the same reason as the OAuth sweep: rows named by id.
        leaseMs: null,
        run: () => sweepRateLimits()
    },
    {
        key: "host-space",
        // Six hours. What this cleans up accumulates over weeks, not minutes,
        // and the cache it hands back is cache the next build would have reused
        // - so running it often costs every build to save nothing.
        everyMs: Number(process.env.POLARIS_HOST_SPACE_MS) || 6 * 60 * MINUTE,
        // Leased for longer than the gap between passes, like every other job
        // here: two runners pruning the same store race each other onto the same
        // records, and one of them fails on what the other already took.
        leaseMs: 7 * 60 * MINUTE,
        run: sweepEveryDisk
    },
    {
        key: "disk-watch",
        // Fifteen minutes. A disk goes from low to full in one or two builds,
        // and this is what puts it on the screen before that happens. Reading a
        // disk is one `df` per server.
        everyMs: Number(process.env.POLARIS_DISK_WATCH_MS) || 15 * MINUTE,
        // Leased: a low disk is swept here, and two sweeps of one store race.
        leaseMs: 30 * MINUTE,
        run: watchDisks
    },
    {
        key: "server-engines",
        // Ten minutes. Asks only servers recorded as swarms, which almost always turn
        // out to be none and are never asked again.
        everyMs: 10 * MINUTE,
        // Unleased: two passes would write the same answer.
        leaseMs: null,
        run: settleEngines
    },
    {
        key: "disk-health",
        // Ten minutes. A disk that is dying gives minutes of notice at best -
        // the first read errors, then a filesystem remounted read-only - and
        // this is what turns the first of them into a notice and a copy of
        // Polaris's own data off the machine. Reading one is a question to the
        // host daemon or one short SSH command per server.
        everyMs: Number(process.env.POLARIS_DISK_HEALTH_MS) || 10 * MINUTE,
        leaseMs: 20 * MINUTE,
        run: async () => (await watchDiskHealth()).filter((one) => one.level !== null).length
    },
    {
        key: "overload-guard",
        // Every minute. The guard acts by itself, on the machine; this is what
        // installs it on a server that has none, hands it the policy, and says
        // what it had to do while it is still news.
        everyMs: Number(process.env.POLARIS_OVERLOAD_GUARD_MS) || MINUTE,
        // Leased: two passes would each tell the same event, and race to start
        // the same container on a server. Long, for a first image on a slow line.
        leaseMs: 15 * MINUTE,
        run: watchOverload
    },
    {
        key: "server-reserve",
        // A server with no swap is given a file for it, a few servers a pass.
        everyMs: 10 * MINUTE,
        // Leased: two passes would write the same file at once. Long, because it is
        // written slowly on purpose.
        leaseMs: 60 * MINUTE,
        run: () => reserve.sweep()
    },
    {
        key: "server-watchdog",
        // A server that would stay frozen is set to restart by itself.
        everyMs: 10 * MINUTE,
        leaseMs: 15 * MINUTE,
        run: () => watchdog.sweep()
    },
    {
        key: "own-data-protection",
        // Half an hour. Cheap queries; it only acts the first time a NAS is
        // connected and nothing copies Polaris's own data off this machine.
        everyMs: Number(process.env.POLARIS_OWN_PROTECTION_MS) || 30 * MINUTE,
        leaseMs: 60 * MINUTE,
        run: async () => (await ensureOwnProtection()).action
    },
    {
        key: "orphan-releases",
        // Hourly, and first a minute or so after boot. A release left running
        // beside the one serving is still claiming the service's address on the
        // edge, so this is not housekeeping that can wait for a day.
        everyMs: Number(process.env.POLARIS_ORPHAN_RELEASES_MS) || HOUR,
        // Leased: two runners would list the same machine and race to remove the
        // same containers, and one of them would log a failure for nothing.
        leaseMs: 2 * HOUR,
        run: async () => {
            const swept = await (await import("@/lib/deploy/release-sweep")).sweepOrphanReleases();
            return swept.reduce((total, one) => total + one.removed.length, 0);
        }
    },
    {
        key: "dead-containers",
        // Hourly, and first a minute or so after boot: a sidecar left behind is
        // memory and, for a tunnel, a public address still pointing at this box.
        everyMs: Number(process.env.POLARIS_DEAD_CONTAINERS_MS) || HOUR,
        // Leased: two runners would list the same machine and race to remove the
        // same containers.
        leaseMs: 2 * HOUR,
        run: async () => (await import("@/lib/deploy/dead-containers")).reapDeadContainers()
    },
    {
        key: "leftover-volumes",
        // A week is the grace, so a day is plenty: nothing here is urgent, and a
        // pass lists every volume and measures them.
        everyMs: Number(process.env.POLARIS_LEFTOVER_VOLUMES_MS) || 24 * 60 * MINUTE,
        // Longer than the gap between passes, like every leased job here.
        leaseMs: 25 * 60 * MINUTE,
        run: removeLeftoverVolumes
    },
    {
        key: "retired-apps",
        // Hourly, so an update takes a retired app down soon after it boots and a
        // pass that failed (a server out of reach) tries again.
        everyMs: 60 * MINUTE,
        // Leased: during an update two dashboards run, and one uninstall is enough.
        // Longer than the interval, like every lease, so a slow pass is never
        // started a second time beside itself.
        leaseMs: 90 * MINUTE,
        run: async () => (await import("@/lib/apps/retired-apps")).retireRetiredApps()
    },
    {
        key: "removed-install-secrets",
        // Daily: it only catches rows left before an uninstall cleared them itself.
        everyMs: 24 * 60 * MINUTE,
        // Unleased: clearing what is already clear changes nothing.
        leaseMs: null,
        run: async () => (await import("@/lib/apps/install-service")).forgetRemovedInstallSecrets()
    },
    {
        key: "domain-health",
        // A minute, which is what it was as a timer of its own.
        everyMs: Number(process.env.POLARIS_HEALTH_POLL_MS) || MINUTE,
        // Leased, and this is why it moved here from a bare interval: during an
        // update two web containers serve at once, and both were probing. The
        // probe itself survives that - it writes the result before it decides
        // whether to announce anything - but there is no reason for a deployment
        // to be dialed twice by the same Polaris, and the evaluator below did
        // not survive it.
        leaseMs: 5 * MINUTE,
        run: probeAllDomains
    },
    {
        key: "public-ip-follow",
        // Two minutes, and first at boot: while the ISP's new address is not in
        // the zone, the dashboard and every deployed app are unreachable, so the
        // window this leaves is the outage. A quiet pass is two echo requests and
        // one Cloudflare read per owned name.
        everyMs: 2 * MINUTE,
        // Leased: two web containers during an update would both repoint the same
        // records and both announce it.
        leaseMs: 5 * MINUTE,
        run: async () => (await import("@/lib/domain-address-sync")).syncZoneAddress()
    },
    {
        key: "polaris-cloud",
        // Two minutes: an address change reaches the instance's Polaris Cloud name
        // within that. A pass on an instance that is not linked reads one setting
        // and makes no call; a linked one probes the address and only talks to the
        // service when the address moved or a sparse keep-alive is due.
        everyMs: 2 * MINUTE,
        // Leased, and long enough for a certificate order (DNS settle and Let's
        // Encrypt's validation) to finish inside it: two web containers during an
        // update must not order twice.
        leaseMs: 10 * MINUTE,
        run: async () => (await import("@/lib/polaris-cloud/service")).runCloudPass()
    },
    {
        key: "backup-access",
        // Every minute: three failed checks in a row move the domain to the backup
        // path, so this is what sets how long visitors wait. A quiet pass is two
        // connection attempts and one echo request; DNS is only read when it moves.
        everyMs: MINUTE,
        // Leased: two web containers during an update must not flip twice.
        leaseMs: 3 * MINUTE,
        run: async () => (await import("@/lib/backup-access/service")).runBackupAccess()
    },
    {
        key: "domain-security",
        // Hourly, a few domains a run: each domain is re-audited once a day,
        // and no single run spends long on lookups however many domains there are.
        everyMs: Number(process.env.POLARIS_DOMAIN_SECURITY_MS) || HOUR,
        // Leased: the pass tells people about regressions and applies fixes to
        // dedicated domains, and two runners would do both twice.
        leaseMs: 2 * HOUR,
        run: async () => (await import("@/lib/domain-security/service")).runDomainSecuritySweep()
    },
    {
        key: "server-templates",
        // Hourly, a few servers a pass: each assignment is re-read about every
        // six hours, and no pass holds many SSH sessions at once.
        everyMs: Number(process.env.POLARIS_SERVER_TEMPLATES_MS) || HOUR,
        // Leased: the pass can put drift back, and two runners would run the
        // same fix on the same server at once.
        leaseMs: 2 * HOUR,
        run: async () => (await import("@/lib/server-templates/service")).runTemplateSweep()
    },
    {
        key: "monitors",
        // The shortest interval a monitor may ask for. A pass with nothing due
        // is one indexed query that returns no rows.
        everyMs: 30_000,
        // Leased: two passes would run the same monitors twice and count each
        // run twice in the day's uptime. A full pass is 100 monitors, 8 at
        // once, 15 seconds each at worst: a little over three minutes.
        leaseMs: 6 * MINUTE,
        run: async () => (await import("@/lib/monitors/runner")).runDueChecks()
    },
    {
        key: "monitors-prune",
        everyMs: 60 * MINUTE,
        leaseMs: 2 * HOUR,
        run: async () => (await import("@/lib/monitors/runner")).pruneMonitorHistory()
    },
    {
        key: "alarms",
        everyMs: Number(process.env.POLARIS_ALARM_POLL_MS) || MINUTE,
        // The one that was actually broken. An alarm crossing its threshold is
        // announced on the transition, so two processes evaluating the same alarm
        // in the same minute both saw the same crossing and both told somebody -
        // and an alarm that fires twice is how people learn to ignore alarms.
        leaseMs: 5 * MINUTE,
        run: evaluateAlarms
    },
    {
        key: "agent-pressure",
        everyMs: MINUTE,
        // Leased so two processes do not each stop a run for the same minute.
        leaseMs: 2 * MINUTE,
        run: async () => (await import("@/lib/agents/run-admission")).relieveHost()
    },
    {
        key: "private-networks",
        // Ten minutes. An update recreates the edge without its attachments to the
        // private networks, and until this runs a service with its port closed in
        // an isolated environment is routed but not reached; the first pass after
        // boot is the one that matters, and the rest catch anything since.
        everyMs: Number(process.env.POLARIS_PRIVATE_NETWORKS_MS) || 10 * MINUTE,
        // Unleased: attaching what is already attached and removing what is
        // already gone are both no-ops, so a second runner changes nothing.
        leaseMs: null,
        run: reconcilePrivateNetworks
    },
    {
        key: "managed-certificates",
        // A quarter of an hour. A pass with nothing due reads a few rows and
        // writes nothing a server has not already got, and a domain proven or a
        // token saved on a screen is picked up on this cadence if the pass that
        // screen started was already running.
        everyMs: Number(process.env.POLARIS_MANAGED_CERTS_MS) || 15 * MINUTE,
        // Unleased here because the pass takes its own lease: a screen starts one
        // as well, and both must hold the same one.
        leaseMs: null,
        run: ensureManagedCertificates
    },
    {
        key: "storage-whereabouts",
        // Five minutes: a NAS whose lease moved overnight should be followed
        // before the first upload of the morning finds it gone, and asking a
        // storage that is where it was costs one SMB greeting.
        everyMs: 5 * MINUTE,
        // Unleased: two runners each ask the same device who it is, and the move
        // itself is written only if the address is still the old one.
        leaseMs: null,
        run: async () => (await import("@/lib/storage-whereabouts/follow")).checkWhereabouts()
    },
    {
        key: "storage-returns",
        // Five minutes, and also run the moment a storage answers again: this is
        // the pass that catches up with what that moment missed.
        everyMs: 5 * MINUTE,
        // Unleased: each file is claimed before it is touched, so a second
        // runner skips the ones the first has.
        leaseMs: null,
        run: async () => {
            await (await import("@/lib/storage-returns")).returnFallbackFiles();
        }
    },
    {
        key: "drive-transfers",
        // Hourly, because a fortnight is what an offer stands for and nothing is
        // waiting on the minute it stops. What this ends is an offer the
        // recipient already cannot see - it still counts against how many the
        // sender may have out, and still sits in their own list under "waiting
        // to be answered" with no way but Take back to clear it.
        everyMs: Number(process.env.POLARIS_TRANSFER_SWEEP_MS) || HOUR,
        // Unleased: it names the rows it changes by their state, so a second
        // runner finds nothing left.
        leaseMs: null,
        run: expireTransfers
    },
    {
        key: "drive-quick-send",
        // Every five minutes: a link that expired or ran out of downloads should
        // lose its bytes soon after, not at the end of the day.
        everyMs: 5 * MINUTE,
        // Unleased: it deletes rows by their state, so a second runner finds
        // nothing left to delete.
        leaseMs: null,
        run: () => sweepDisposableTransfers()
    },
    {
        key: "badge-unlocks",
        // Every ten minutes. It records the badge levels people reached so rarity
        // counts the whole instance; a level noticed late only moves its day.
        everyMs: Number(process.env.POLARIS_BADGE_SWEEP_MS) || 10 * MINUTE,
        // Leased: the pass continues from a shared cursor, and two runners would
        // walk the same people twice.
        leaseMs: 15 * MINUTE,
        run: () => sweepBadgeUnlocks()
    },
    {
        key: "suspensions",
        // A minute, because the thing waiting on it is a person being told they
        // are still shut out of an account that is due back.
        everyMs: Number(process.env.POLARIS_SUSPENSION_SWEEP_MS) || MINUTE,
        // Unleased: it names the rows it would change, so a second runner finds
        // nothing left to do.
        leaseMs: null,
        run: liftExpiredSuspensions
    },
    {
        key: "database-upgrades",
        // A minute, because a maintenance window is picked to the minute.
        everyMs: MINUTE,
        // Unleased: each upgrade is claimed by moving its row out of "scheduled",
        // so a second runner finds nothing left to start.
        leaseMs: null,
        run: async () => (await import("@/lib/database-ops/upgrade")).sweepDueUpgrades()
    },
    {
        key: "database-archives",
        // Hourly: a base backup is taken for each archiving instance once its
        // newest is a day old, so an instance whose day comes round mid-hour
        // waits at most an hour, and the log keeps it recoverable meanwhile.
        everyMs: HOUR,
        // Leased past the gap: a base backup of a large instance takes a while,
        // and two runners would take two.
        leaseMs: 3 * HOUR,
        run: async () => (await import("@/lib/database-ops/pitr")).sweepArchives()
    },
    {
        key: "billing-budgets",
        // Hourly: the figures a budget is measured against are folded by the
        // hour, so a pass more often would read the same spend again.
        everyMs: HOUR,
        // Leased, because the pass tells people something: two runners would
        // each find the same threshold crossed and each tell everybody.
        leaseMs: 2 * HOUR,
        run: async () => (await import("@/lib/billing/budgets")).sweepBudgets()
    },
    {
        key: "object-replication",
        // Five minutes: how long a bucket replication can be down after its
        // store's container was recreated before it is started again.
        everyMs: 5 * MINUTE,
        // Leased: two runners checking the same process at once could both find
        // it stopped and start two.
        leaseMs: 10 * MINUTE,
        run: async () => (await import("@/lib/object-storage/store")).sweepReplications()
    },
    {
        key: "automations",
        // Every five seconds: a schedule, a webhook or a finished wait should not
        // sit for a minute before its run starts. Free when nothing is due.
        everyMs: 5_000,
        // Unleased: admission takes the automations intake lease itself, and
        // every run and step is claimed on its own row, so two passes at once
        // only share the work.
        leaseMs: null,
        run: async () => (await import("@/lib/automations/job")).runAutomationsPass()
    },
    {
        key: "analytics-alerts",
        // Every five minutes: a spike is told by the visitors on the site in the
        // realtime panel's five-minute window, so checking more often only reads
        // the same window again. Summaries and drops are daily-grained.
        everyMs: 5 * MINUTE,
        // Leased: two runners would both find the same spike due and tell it twice.
        leaseMs: 10 * MINUTE,
        run: async () => (await import("@/lib/analytics-alerts")).runAnalyticsAlerts()
    },
    {
        key: "analytics-lab",
        // Every minute: a check somebody asked for should start within a minute.
        // Free when nothing is queued or due.
        everyMs: MINUTE,
        // Leased: two runners would both claim the queue's head and start two
        // Chromes for one audit. A pass runs at most one check (two audits of up
        // to twelve minutes each), so the lease outlasts it.
        leaseMs: 30 * MINUTE,
        run: async () => (await import("@/lib/analytics-lab")).runAnalyticsLab()
    },
    {
        key: "outbound-webhooks",
        // Every minute: the first retry of a signed webhook is due a minute after
        // the try that failed. Also drops log rows past their thirty days, and
        // the inbound gateway's expired replay ids.
        everyMs: MINUTE,
        // Leased, although every row is claimed on its own: two passes would only
        // race each other for the same rows and both lose time doing it.
        leaseMs: 5 * MINUTE,
        run: async () => {
            const [outbound, inbound] = await Promise.all([
                import("@/lib/notifications/outbound-hooks"),
                import("@/lib/deploy/inbound-hooks")
            ]);
            // The inbound gateway's replay ids ride along: they expire by the minute too.
            const sent = await outbound.runOutboundHooks();
            return { ...sent, receiptsPruned: await inbound.pruneInboundReceipts() };
        }
    },
    {
        key: "model-marketplace",
        // Daily: the public catalogs change by the day, and a failed source keeps its rows.
        everyMs: 24 * HOUR,
        leaseMs: 25 * HOUR,
        run: async () => (await import("@/lib/marketplace/refresh")).refreshMarketplace()
    },
    {
        key: "model-marketplace-enrich",
        // Hourly, a bounded batch: fills size, context and license from the weights'
        // own files across the whole catalog over a few runs, then weekly per model.
        everyMs: HOUR,
        leaseMs: 2 * HOUR,
        run: async () => (await import("@/lib/marketplace/enrich")).enrichMarketplace()
    }
];

/**
 * Everything to run now: Polaris' own jobs and the installed apps'.
 *
 * Asked again on every tick rather than read once, because an app's jobs arrive
 * with its code - at boot, a moment after the schedule starts when its bundle had
 * to be fetched first, or whenever somebody installs it.
 */
export function scheduledJobs(): ScheduledJob[] {
    return [...SCHEDULED_JOBS, ...appJobs()];
}

/** Run one job's body, taking its lease first when it has one. Null means another
 *  process is already running it. */
export async function runJobBody(job: ScheduledJob): Promise<unknown> {
    if (job.leaseMs === null) return job.run();
    return withLease(job.key, job.leaseMs, job.run);
}

/**
 * The machines an agent left behind.
 *
 * Two sweeps rather than one job each, because they are the same fact from two
 * directions: something Polaris started for a person is still running and the
 * person is not coming back. A session whose machine stopped reporting has no
 * one watching it, and a sign-in container is abandoned far more often than it
 * is finished - somebody opens it, reads what it wants, and goes to find the
 * browser they are signed in on.
 *
 * Neither failing may stop the other: they touch different machines, and a
 * daemon that will not answer about one has nothing to do with the other. A
 * third pass takes down the containers any of them - or a Stop - ended without
 * managing to remove.
 */
/** Start what the ceilings allow, then move every orchestration run on. Neither
 *  failing stops the other. */
async function sweepAgentQueue(): Promise<void> {
    await sweepSessionQueue().catch(() => 0);
    await advanceActiveRuns().catch(() => 0);
    // Tasks items following those sessions, moved to where the sessions are.
    await syncTaskItems().catch(() => 0);
    // Codex turns that failed on a limit or were stopped, which fire no hook:
    // read from the rollout.
    await sweepCodexTurnEnds().catch(() => 0);
    // Sessions that waited for an account to come back from its limit.
    await resumeLimitedSessions().catch(() => 0);
    // Repository runs that waited for the same: held ones start at the reset.
    await releaseHeldWorkflowRuns().catch(() => 0);
    await startWaitingServerRuns().catch(() => 0);
}

async function sweepAgentLeftovers(): Promise<void> {
    await sweepSilentSessions().catch(() => 0);
    // Sessions that never came up, ended with the reason (BUG-0279).
    await sweepStalledStarts().catch(() => 0);
    // Long idle conversations compacted first, while their machine is awake.
    await sweepIdleCompaction().catch(() => 0);
    // Machines nobody has used for a while sleep, keeping their memory.
    await sweepIdleMachines().catch(() => 0);
    await sweepMachineLimits().catch(() => 0);
    await sweepSavedMachines().catch(() => undefined);
    await sweepShares().catch(() => undefined);
    await sweepExpiredSignins().catch(() => 0);
    // Server runs whose container stopped, closed with what their log says,
    // then the waiting ones started into the slots that freed - also when no
    // webhook arrives to do it.
    await closeDeadServerRuns().catch(() => 0);
    await startWaitingServerRuns().catch(() => 0);
    // After both: what they ended in this pass is inside its grace and waits for
    // the next one; what an earlier pass or a Stop failed to take down goes now.
    await reapLeftoverContainers().catch(() => 0);
    await reapPoolLeftovers().catch(() => 0);
    await sweepSpares().catch(() => 0);
    // Whether each pool server still reaches Polaris, a few servers a run.
    await readPool()
        .then((pool) => recheckReach(pool.servers.map((server) => server.hostId)))
        .catch(() => 0);
}
