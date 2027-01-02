/**
 * The job table itself.
 *
 * Unlike the rest of these, this one really imports the module - which is the
 * point. Every job reaches into the service that owns the work, so this is what
 * catches an import that only fails when something actually loads it: a cycle, a
 * module that reads configuration as it is imported, a path that survives the
 * type checker because nothing on the running server ever pulled it in.
 */

import { describe, expect, it, vi } from "vitest";

// Reaching the services reaches the auth module, which reads configuration as it
// is imported. A running server has all of this; a test process has to say so.
vi.stubEnv("POLARIS_DATABASE_URL", "postgresql://polaris:polaris@localhost:5432/polaris");
vi.stubEnv("POLARIS_AUTH_SECRET", "a-long-enough-string-for-the-schema");
vi.stubEnv("POLARIS_MASTER_KEY", Buffer.alloc(32, 7).toString("base64"));

vi.mock("@polaris/db", () => ({
    // Some of the services put their SQL together as they load.
    Prisma: { sql: () => ({}), raw: () => ({}), join: () => ({}), empty: {} },
    prisma: {
        installedApp: { findMany: async () => [] },
        protectedResource: { findMany: async () => [] },
        setting: { create: async () => ({}), updateMany: async () => ({ count: 0 }) }
    },
    VISIBLE_USER: { bannedAt: null, disabledAt: null }
}));

const { SCHEDULED_JOBS: CORE_JOBS } = await import("../../src/lib/cron/jobs");
const { placesExtension } = await import("@polaris-app/places/src/lib/places-extension");
const { gameServersExtension } = await import("@polaris-app/game-servers/src/lib/games-extension");
const { calendarExtension } = await import("@polaris-app/calendar/src/lib/calendar-extension");

/** Polaris' own jobs and the installed apps', as the schedule runs them with both
 *  apps installed. The apps' come from their packages, as their bundles would. */
const SCHEDULED_JOBS = [
    ...CORE_JOBS,
    ...(placesExtension.jobs?.() ?? []),
    ...(gameServersExtension.jobs?.() ?? []),
    ...(calendarExtension.jobs?.() ?? [])
];

describe("the work Polaris runs on a schedule", () => {
    it("loads at all, with every service behind it", () => {
        expect(SCHEDULED_JOBS.length).toBeGreaterThanOrEqual(6);
    });

    it("names each job once", () => {
        const keys = SCHEDULED_JOBS.map((job) => job.key);
        expect(new Set(keys).size).toBe(keys.length);
    });

    it("gives each one a cadence and something to run", () => {
        for (const job of SCHEDULED_JOBS) {
            expect(job.everyMs).toBeGreaterThan(0);
            expect(typeof job.run).toBe("function");
        }
    });

    it("leases the ones where a second runner would cost something", () => {
        // Backups would take a second copy of the same world; reminders would send
        // somebody the same notification twice; the health pass would stop a
        // server twice and tell its owner twice; the schedule pass now also writes
        // down who was playing, and two runners open a second visit for everybody
        // already on. The two home passes write and delete footage: one would
        // record the same minutes twice, the other would race itself on a file
        // one of them had already dropped, and the availability pass would have
        // two runners each decide they were the one to write an outage down, so
        // the house is told twice that its cameras went dark. The connection
        // sweep announces that a
        // linked account has stopped working, and two runners would each announce
        // it before either wrote that it had been announced. The rest are written
        // to be re-run and several already are, from the screens that sweep them
        // lazily. A scheduled message is the plainest case of all: two runners
        // would send it twice, into a room, under somebody's name. A tracker pull
        // writes the link that stops an issue arriving twice AFTER it creates the
        // task, so two passes over one connection produce two of everything it
        // had not seen before.
        const leased = SCHEDULED_JOBS.filter((job) => job.leaseMs !== null).map((job) => job.key);
        expect(leased.sort()).toEqual([
            // Two runners would ask Last.fm about everybody twice.
            "activity-lastfm",
            // Two runners would ask Spotify about everybody twice, and put every
            // listen-along song on twice.
            "activity-spotify",
            // Two runners would each stop a run for the same overloaded minute.
            "agent-pressure",
            // Two runners would ask GitHub about the same pull requests twice,
            // out of the same installation's quota.
            "agent-pull-facts",
            // Two runners would each see the same free slot and start two queued
            // sessions, or dispatch the same orchestration task twice.
            "agent-queue",
            // Two runners would read the same reviewer's logs and send the same
            // requested changes back to the session twice.
            "agent-session-reviews",
            // Two runners tearing the same container down race each other onto
            // the same daemon call, and the one that loses fails on a container
            // the other already removed.
            "agent-sessions",
            // An alarm is announced on the transition, so two evaluators in the
            // same minute both see the same crossing and both tell somebody. An
            // alarm that arrives twice is one people learn to ignore.
            "alarms",
            // Two passes would both find the same spike due and tell it twice.
            "analytics-alerts",
            // Two passes would both claim the same queued audit and run it twice.
            "analytics-lab",
            "analytics-payments",
            // An announcement fans out to every reader, so two clocks in the same
            // minute would both send it and everybody would be told twice.
            "announcements",
            // Two passes would send the same message, or delete the same files, twice.
            "app-mail",
            // Two sweeps would both see the same stopped server off its place and
            // both start moving it, and the second copy fails on the first's lease.
            "app-storage",
            "app-store",
            // Two runners would race the same app's update and announce the
            // same release twice.
            "app-updates",
            // The audit chain has exactly one writer, and two sealing passes
            // would hand out the same places twice. Verification walks the whole
            // chain and has no reason to do that twice at once.
            "audit-seal",
            "audit-verify",
            // Two passes would each flip the base domain's DNS to the backup path
            // (or back) and announce it twice.
            "backup-access",
            "backups",
            // The badge sweep walks people from a shared cursor; two passes
            // would walk the same people twice.
            "badge-unlocks",
            // A budget crossing its threshold is told to the people running
            // the organization once; two passes would each tell them.
            "billing-budgets",
            // Two housekeeping passes would purge the same trash; two syncs would
            // push the same pending change to Google twice, a duplicated meeting;
            // two reminder passes would send every reminder twice,
            // and two follow-up passes every follow-up.
            "calendar-booking-follow-ups",
            "calendar-booking-reminders",
            "calendar-housekeeping",
            "calendar-reminders",
            "calendar-sync",
            // Two passes would delete the same expired rows and race each other
            // on the ones the other already took.
            "chat-disappearing",
            // Two passes would delete the same rooms and their files twice.
            "chat-match-rooms",
            // Two passes would read the same pictures off the storage twice.
            "chat-media-shapes",
            // Two passes would each fire the same reminder; each row is also
            // claimed before it fires.
            "chat-reminders",
            "chat-scheduled",
            "connection-health",
            // Two samplers would each announce the same outage.
            "connectivity-samples",
            // Two runners would each spend the line on a test.
            "connectivity-speed",
            // Two passes would send the same base backup twice.
            "database-archive-copies",
            // Two passes would take two base backups of the same instance, and
            // two replication checks could each find a copy stopped and start one.
            "database-archives",
            // Two passes would list the same machine and race to remove the same
            // dead sidecar containers.
            "dead-containers",
            // Two passes would each read the same due rules; the claim on each
            // rule's next firing is the second guard, not the only one.
            "deploy-automations",
            // Two passes would each purge the same expired rows and volumes.
            "deploy-recycle-bin",
            // Two passes would each read the same server over SSH or the host
            // daemon at once, and two findings would each start their own
            // emergency copy of Polaris's own data.
            "disk-health",
            // Two passes would each sweep the same low disk at once.
            "disk-watch",
            // Two passes would each redeploy the network filter's DNS server after a
            // daylight-saving change.
            "dns-blocker-clock",
            "dns-blocker-devices",
            // Two passes would each read the same days of log from the DNS server.
            "dns-blocker-history",
            // Two passes would each spend the lookup budget on the same names.
            "dns-blocker-reputation",
            // Two passes would each read the registry and write the same files.
            "dns-blocker-services",
            // A cutover's steps each claim their phase first, so a second pass does
            // nothing; it would only ask the public resolvers twice.
            "dns-cutovers",
            // One Polaris has no reason to dial the same deployment twice a
            // minute, and this is the pass the alarm above reads.
            "domain-health",
            // The security pass tells people about regressions and fixes dedicated
            // domains; two runners would tell them twice and write the same records.
            "domain-security",
            // Two passes would each stat the same files to measure them.
            "drive-sizes",
            // Two passes would each ask the storage to delete the same old
            // files from the same bin.
            "drive-trash",
            // Two passes would each write the same server's switch, and read
            // the token the other was about to write.
            "game-anticheat-default",
            // Two passes would each write the same server's flight setting and
            // its marker, and one could restore what the other just handed over.
            "game-anticheat-flight",
            // Two passes would each close the same challenge day and pay
            // everybody who finished something twice.
            "game-challenges",
            // Two passes would walk the same zone and delete the same records.
            "game-dns-sweep",
            // Two passes would each hand the same prize to the same player, and
            // could each start the event that had come due.
            "game-events",
            "game-health",
            // Two passes could each give the same newcomer their lucky blocks
            // before either had tagged them as served.
            "game-lucky-starters",
            // Two passes would each rewrite the same mod's config file at once.
            "game-mod-announcements",
            // Two passes would each read the same server's mod list and write
            // it back, and one would undo what the other had just added.
            "game-polaris-component",
            "game-schedules",
            // Two passes would each write the same server's radius and marker.
            "game-spawn-protection",
            // One pass reading the archive list while another renames a new
            // upload in could remove the archive being written.
            "game-uploaded-archives",
            // Two runners would each archive the same world with `tar`, inside
            // the same container, onto the same disk - and the copy that is worth
            // having is the one the server was not busy competing with.
            "game-world-backups",
            // Two passes would each run the same server's ownership repair; harmless,
            // but one throwaway container per stopped server is the whole point.
            "game-world-owners",
            // Two runners would rewrite the same region files at once, which is
            // the one thing the optimizer cannot defend against: it is safe
            // against being interrupted, not against a second copy of itself.
            "game-world-trim",
            // Two passes would each ask every watched account for its devices
            // and walk the same automation clock twice.
            "home-automations",
            "home-availability",
            "home-device-availability",
            "home-readings",
            "home-recording",
            "home-retention",
            // Two passes would each tell a relay to hold the same camera, and a
            // relay told twice drops the camera and dials it again.
            "home-warm",
            "host-space",
            // Two passes would each redeploy the DNS server on the new address
            // and each announce that this machine moved.
            "lan-address-follow",
            // Two passes would each remove the same volume, and the one that lost
            // would fail on a volume the other already took.
            "leftover-volumes",
            "log-drains",
            // Two passes over one mailbox is two IMAP sessions per account,
            // which is how a client gets rate limited by the large services -
            // and sending a queued message twice is the one thing the outgoing
            // queue must never do. Two passes over the backfill would decide the
            // same batch of messages twice.
            // A message that did not arrive is said once: two passes reading
            // the same report would each tell the person who sent it.
            "mail-bounces",
            "mail-categories",
            "mail-send",
            // Two passes would read the same DMARC report mailbox at once.
            // Two passes would both ask a mail server that is slow to answer.
            "mail-server",
            "mail-sync",
            // Two passes would both walk the same trash and both delete what is
            // old enough, and the one that lost would fail on messages the other
            // had already destroyed.
            "mail-trash",
            // Two passes would fetch the same three public catalogs and write
            // the same rows over each other.
            "model-marketplace",
            // Two passes would read the same batch of repositories from the Hub
            // and write the same facts over each other.
            "model-marketplace-enrich",
            // Two passes would run the same monitors twice and count each run
            // twice in the day's uptime.
            "monitors",
            "monitors-prune",
            "object-replication",
            // Two passes would list the same machine and race to remove the same
            // superseded release containers.
            "orphan-releases",
            // Two passes would race for the same due rows; each row is claimed on
            // its own, so this saves the time, not a duplicate.
            "outbound-webhooks",
            // Two passes would each tell the same event, and race to start the
            // same container on a server.
            "overload-guard",
            // Two passes racing to set up the first NAS plan would each create
            // their own destination and plan for the same administrator.
            "own-data-protection",
            // Two passes would run two browsers for the same page.
            "page-previews",
            // Two runners would probe the same stored keys twice, and race each
            // other's writes of what the provider said.
            "polar-key-budgets",
            "polar-key-probe",
            // Two dashboards during an update would each send the heartbeat and
            // could each order the same Polaris Cloud certificate.
            "polaris-cloud",
            // Two passes would start the same ends of a path twice.
            "private-paths",
            // Two passes would each repoint the same records to the new address
            // and each announce that it moved.
            "public-ip-follow",
            // Two passes would each tell that a sign-in stopped working.
            "registry-logins",
            // Two dashboards during an update would uninstall the same app twice.
            "retired-apps",
            // Two runners would announce the same drop twice.
            "router-alerts",
            // Two passes would rewrite the same router, each inside the other's undo window.
            "router-device-policies",
            // Two passes would send the same recommendation twice.
            "router-recommendations",
            // Two passes would each create the same missing Wi-Fi network.
            "router-saved-wifi",
            // Two runners would announce the same dish outage twice.
            "router-starlink",
            // A capture stores the lines after the newest one it has; two at once
            // would both read the same newest line and store what follows twice.
            "runtime-logs",
            // Two passes would each restart the services a changed value reaches.
            "secret-sources",
            // Two passes would each take the same release one step further.
            "server-copies",
            // Two passes would each start a service moving off the same server.
            "server-emptying",
            // Two passes would write the same file on a server at once.
            "server-reserve",
            // Two passes would each count the same silence.
            "server-standby",
            // Two passes would run the same fix on the same server at once.
            "server-templates",
            // Two passes would collect the same runs from the same server.
            "server-timetables",
            "server-watchdog",
            // Two passes would both see the same streak and both add a copy.
            "service-autoscale",
            // Two passes would each tell the same crash.
            "service-crashes",
            // Two passes would both stop the same container, and the one that
            // lost would fail on a container the other had already halted.
            "service-desired-state",
            // Two passes would each count the same silence.
            "service-servers",
            // Two passes would both stop, or both start, the same container.
            "service-sleep",
            "task-reminders",
            "task-trackers",
            // Two passes would work out every limit twice.
            "telemetry-metrics",
            // Two passes would fold the same hours into their day twice.
            "telemetry-performance",
            // Two passes would count the same traffic twice, and each would rewrite
            // a node's peer list under the other.
            "vpn-nodes",
            // Two passes would each send the week's summary.
            "weekly-summary"
        ]);
    });

    it("holds a lease for longer than the pass that takes it could run", () => {
        for (const job of SCHEDULED_JOBS) {
            if (job.leaseMs === null) continue;
            expect(job.leaseMs).toBeGreaterThan(job.everyMs);
        }
    });
});

describe("the router policy pass", () => {
    it("runs every minute under a lease, so a moved device is back in its policy within one", () => {
        const job = SCHEDULED_JOBS.find((one) => one.key === "router-device-policies");
        expect(job?.everyMs).toBe(60_000);
        expect(job?.leaseMs).toBeGreaterThan(60_000);
    });
});
