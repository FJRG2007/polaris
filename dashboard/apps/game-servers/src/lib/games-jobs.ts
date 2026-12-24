/**
 * The scheduled work Game servers runs.
 *
 * Most passes here reach into running servers, so they are marked heavy - the
 * scheduler runs only a few of those at once - and walk their servers through
 * `perServer`, so one that answers nothing cannot hold up the rest.
 *
 * Registered through the app extension registry, so it only runs while Game
 * servers is installed and core's job table never names it.
 */

import { prisma } from "@polaris/db";
import { host } from "@polaris/app-host";
import type { AppHostTypes } from "@polaris/app-host";
import { withTimeout } from "@polaris/core";
import { inBackground } from "./minecraft/rcon-turn";

const { isGameServerApp } = host.appsCatalog;
const { ownersWithApps } = host.cronOwners;
type AppJob = AppHostTypes["AppJob"];

/** What a pass is told about itself: core's `JobContext`. */
interface JobContext {
    readonly signal: AbortSignal;
    step(label: string): void;
}

/** For a dashboard older than passes: never aborted, and names nothing. */
const NO_PASS: JobContext = { signal: new AbortController().signal, step: () => undefined };

/** The pass this job is running as. */
async function pass(): Promise<JobContext> {
    try {
        return (await host.cronPass.passContext()) ?? NO_PASS;
    } catch {
        return NO_PASS;
    }
}

// The services behind each job are loaded when the job runs, not when the job
// table is read: the table is read by core's scheduler at startup.
const games = () => import("./games-service");
const worlds = () => import("./minecraft/world-service");
const schedules = () => import("./minecraft/schedule-service");
const consoleSchedules = () => import("./console-run-service");

const MINUTE = 60 * 1000;

/** How long one owner or server may hold a read-only pass before the pass moves
 *  on to the next. Every command inside is bounded on its own; this is what
 *  keeps one server that answers none of them from holding up all the others. */
const PER_SERVER_MS = 2 * MINUTE;

/** The same for a step that walks all of one owner's servers at once. */
const PER_OWNER_MS = 5 * MINUTE;

/**
 * One owner's or one server's share of a pass: named, so a pass that overruns
 * says where it was, refused once the pass is aborted, and given up on - null,
 * like the failure each caller already treats it as - after `ms`.
 *
 * Only for work that is safe to leave running: giving up lets the pass go on,
 * it does not stop what was started. Work that stops a server or writes a copy
 * of a world is never given up on halfway, and checks the signal between
 * servers instead.
 */
async function perServer<T>(
    context: JobContext,
    label: string,
    work: () => Promise<T>,
    ms: number = PER_SERVER_MS
): Promise<T | null> {
    context.signal.throwIfAborted();
    context.step(label);
    return withTimeout(work(), ms, `${label} took longer than ${ms / 1000}s`).catch(() => null);
}

/** How long one activity pass may spend starting owners. Half the lease, so the
 *  owner still being walked when it runs out has as long again to finish inside
 *  it. */
const GAME_ACTIVITY_BUDGET_MS = 10 * MINUTE;

async function runFirewall(context: JobContext): Promise<{
    servers: number;
    banned: number;
    kicked: number;
    allowed: number;
}> {
    let servers = 0;
    let banned = 0;
    let kicked = 0;
    let allowed = 0;
    for (const ownerId of await ownersWithApps()) {
        const { syncFirewallBans } = await games();
        // An owner's whole fleet in one step, so more than one server's share.
        const result = await perServer(
            context,
            `firewall for owner ${ownerId}`,
            () => syncFirewallBans(ownerId),
            PER_OWNER_MS
        );
        if (!result) continue;
        servers += result.servers;
        banned += result.banned;
        kicked += result.kicked;
        allowed += result.allowed;
    }
    // The routing tables, rebuilt from what exists right now, once for every owner: they
    // are per machine, not per owner. A server that was removed or repointed leaves a
    // route behind otherwise, and a route to a port nothing holds is a name that fails
    // for a player with nothing anywhere saying why.
    const { syncMinecraftRoutes } = await import("./minecraft/router-service");
    await perServer(context, "routing tables", () => syncMinecraftRoutes());
    return { servers, banned, kicked, allowed };
}

/**
 * Ask every game server who is on it, write that down, and then apply the schedules
 * with the answer already in hand.
 *
 * One pass rather than two, because asking is the expensive half - a command inside
 * a container, per server - and the schedule sweep already takes a map of counts
 * somebody else has paid for. Two jobs on the same minute would ask every server
 * twice for the same number.
 */
async function runGameActivity(context: JobContext): Promise<{
    started: number;
    stopped: number;
    arrived: number;
    left: number;
    skipped: number;
}> {
    const owners = await ownersWithApps();
    const { sweepGameActivity } = await import("./games-activity-service");
    const { runGameRoutines, sweepGameSchedules } = await schedules();
    // Bounded like the backup sweep, and now for the same reason: a scheduled
    // stop writes the world out and takes a copy of it first, which is `tar` over
    // a whole world inside the container and is allowed ninety seconds per server
    // before it gives up. Four servers going quiet on the same night is six
    // minutes in one pass, and a pass that outlives its lease releases it - which
    // starts a second runner that re-reads who is playing and opens a second visit
    // for everybody already on, the exact duplicate this job's lease exists to
    // prevent. An owner this pass did not reach is reached on the next tick, a
    // minute later, from the same state on disk.
    const until = Date.now() + GAME_ACTIVITY_BUDGET_MS;
    let started = 0;
    let stopped = 0;
    let arrived = 0;
    let left = 0;
    let skipped = 0;
    for (const [index, ownerId] of owners.entries()) {
        // Before the owner rather than during them: a budget may decide what not
        // to begin, and must never leave a server stopped without the copy that
        // was the reason for stopping it slowly.
        if (Date.now() >= until) {
            skipped = owners.length - index;
            break;
        }
        context.signal.throwIfAborted();
        context.step(`activity and schedules for owner ${ownerId}`);
        const now = new Date();
        const activity = await sweepGameActivity(ownerId, now).catch(() => null);
        const swept = await sweepGameSchedules(ownerId, now, {
            ...(activity ? { known: activity.known } : {})
        }).catch(() => null);
        // After the windows, not before: a routine that restarts a server should
        // not race the sweep that was about to stop it for being empty.
        for (const installedAppId of activity?.known.keys() ?? []) {
            await runGameRoutines(ownerId, installedAppId, now).catch(() => 0);
        }
        // The console's scheduled commands, with whether each server answered: one
        // that did not has its moment skipped and shown, never saved for later.
        if (activity) {
            const { runConsoleSchedules } = await consoleSchedules();
            for (const [installedAppId, online] of activity.known) {
                await runConsoleSchedules(ownerId, installedAppId, online !== null, now).catch(
                    () => 0
                );
            }
        }
        if (activity) {
            arrived += activity.arrived;
            left += activity.left;
        }
        if (swept) {
            started += swept.started;
            stopped += swept.stopped;
        }
    }
    return { started, stopped, arrived, left, skipped };
}

/**
 * Take the world copies that are due, across every owner.
 *
 * Its own job rather than a line in `backups`: that one is driven by
 * `nextDueAt` on a protected resource, and a game world is not one - the
 * schedule lives in the install's own config and the only thing that says when
 * the last copy was taken is the archive sitting next to the world. Without
 * this the schedule on the Backups card is a date nothing ever acts on, which is
 * worse than no schedule at all.
 */
/** How long one pass may spend starting copies. Half the lease, so the copy that
 *  was in flight when the budget ran out still has room to finish inside it. */
const WORLD_BACKUP_BUDGET_MS = 10 * MINUTE;

async function runWorldBackups(context: JobContext): Promise<{
    taken: number;
    pruned: number;
    failed: number;
    left: number;
}> {
    const owners = await ownersWithApps();
    const { sweepWorldBackups } = await worlds();
    // Bounded like the sibling sweep, and for the reason its lease exists: `tar`
    // over a world takes as long as the world is big, a pass walks every owner,
    // and a pass that outlives the scheduler's own stuck-after mark releases the
    // lease and the guard together - which starts a second runner archiving the
    // same world the first one is still archiving. The budget is what keeps the
    // pass inside its lease; an owner it did not reach is reached ten minutes
    // later, because the schedule is re-read from what is on disk every time.
    const until = Date.now() + WORLD_BACKUP_BUDGET_MS;
    let taken = 0;
    let pruned = 0;
    let failed = 0;
    let left = 0;
    for (const [index, ownerId] of owners.entries()) {
        // Before the work rather than after it: a budget can decide what not to
        // start, and must never cut a copy already being written in half.
        if (Date.now() >= until) {
            left = owners.length - index;
            break;
        }
        context.signal.throwIfAborted();
        context.step(`world copies for owner ${ownerId}`);
        const swept = await sweepWorldBackups(ownerId).catch(() => []);
        for (const server of swept) {
            if (server.name) taken += 1;
            if (server.error) failed += 1;
            pruned += server.pruned.length;
        }
    }
    return { taken, pruned, failed, left };
}

async function runGameHealth(context: JobContext): Promise<{
    checked: number;
    stopped: number;
    resumed: number;
    memoryRaised: number;
    loadersPinned: number;
}> {
    const { sweepCrashLoops } = await import("./games-health");
    // Beside it rather than inside it: one answers "is this server failing to
    // start", the other "has this server outgrown what it was given", and a
    // server can be perfectly healthy and still be out of memory.
    const { sweepMemoryPlans } = await import("./games-memory");
    // And "will this server's next start depend on a repository answering": a
    // mod loader left on "latest" asks for it on every start.
    const { sweepLoaderPins } = await import("./minecraft/loader-pin-service");
    let checked = 0;
    let stopped = 0;
    let resumed = 0;
    let memoryRaised = 0;
    let loadersPinned = 0;
    const { sweepGameAlerts } = await import("./games-alerts");
    for (const ownerId of await ownersWithApps()) {
        context.signal.throwIfAborted();
        context.step(`health for owner ${ownerId}`);
        const swept = await sweepCrashLoops(ownerId).catch(() => null);
        if (swept) {
            checked += swept.checked;
            stopped += swept.stopped;
            resumed += swept.resumed;
        }
        const memory = await sweepMemoryPlans(ownerId).catch(() => null);
        if (memory) memoryRaised += memory.raised;
        const pins = await sweepLoaderPins(ownerId).catch(() => null);
        if (pins) loadersPinned += pins.pinned;
        await sweepGameAlerts(ownerId).catch(() => undefined);
    }
    return { checked, stopped, resumed, memoryRaised, loadersPinned };
}

async function runInventories(
    context: JobContext
): Promise<{ servers: number; snapshots: number; applied: number }> {
    const installs = await prisma.installedApp.findMany({
        where: { status: { not: "removed" } },
        select: { id: true, ownerId: true, catalogId: true }
    });

    const { getServerPlayers } = await import("./minecraft/service");
    const { drainQueue } = await import("./minecraft/queue-service");
    const { sweepInventorySnapshots } = await import("./minecraft/inventory-service");
    let servers = 0;
    let snapshots = 0;
    let applied = 0;
    for (const install of installs) {
        if (!isGameServerApp(install.catalogId)) continue;
        // Who is on, asked once and used twice. A server that is not answering has
        // nobody on it as far as this is concerned, and neither pass has anything
        // to do - which is the common case and costs one refused connection.
        const online =
            (await perServer(context, `players on ${install.id}`, () =>
                getServerPlayers(install.ownerId, install.id).then((status) =>
                    status.answering ? status.players.players : []
                )
            )) ?? [];
        if (online.length === 0) continue;
        context.step(`inventories on ${install.id}`);
        servers += 1;
        const report = await drainQueue(install.ownerId, install.id, online).catch(() => null);
        applied += report?.applied ?? 0;
        snapshots += await sweepInventorySnapshots(install.ownerId, install.id, online).catch(
            () => 0
        );
    }
    return { servers, snapshots, applied };
}

/** The jobs, with the keys their leases were always taken under. */
/**
 * Optimize the worlds of servers that are already stopped.
 *
 * Never stops one to do it - see `trimDue`. So this is a sweep that usually finds
 * nothing, which is the intended shape: the moment worth using is a server that
 * is off for its own reasons, and a background job does not get to create that
 * moment by turning somebody off.
 */
async function runWorldTrims(context: JobContext): Promise<{ done: number; servers: number }> {
    const { sweepWorldTrim } = await import("./minecraft/world-trim-service");
    let done = 0;
    let servers = 0;
    for (const ownerId of await ownersWithApps()) {
        const installs = await prisma.installedApp.findMany({
            where: {
                ownerId,
                status: { not: "removed" },
                catalogId: "minecraft",
                applicationId: { not: null }
            },
            select: { id: true }
        });
        for (const install of installs) {
            context.signal.throwIfAborted();
            context.step(`world trim on ${install.id}`);
            servers += 1;
            if (await sweepWorldTrim(ownerId, install.id).catch(() => false)) done += 1;
        }
    }
    return { done, servers };
}

/** Remove the DNS records deleted servers left behind. See `game-dns`. */
async function runGameDnsSweep(): Promise<{
    released: number;
    failed: number;
    legacyRemoved: number;
}> {
    const { sweepGameDns } = await import("./game-dns");
    return sweepGameDns();
}

/**
 * Every pass runs at background priority on a server's RCON (`rcon-turn`), and
 * so does every loop it starts: a person opening a screen while a pass probes
 * dozens of places waits for the one command in flight, not the whole pass.
 */
export function gameJobTable(): readonly AppJob[] {
    return jobs().map((job) => ({ ...job, run: () => inBackground(job.run) }));
}

function jobs(): readonly AppJob[] {
    return [
        {
            key: "game-dns-sweep",
            // Hourly: what it removes is a record nobody is using, so the only cost
            // of waiting is an untidy zone, and each pass is a bounded slice of it.
            everyMs: Number(process.env.POLARIS_GAME_DNS_SWEEP_MS) || 60 * MINUTE,
            // Leased so two runners do not walk the same zone and race each other's
            // deletes, and for longer than the gap so a slow pass is never overtaken.
            leaseMs: 90 * MINUTE,
            run: runGameDnsSweep
        },
        {
            key: "game-firewall",
            heavy: true,
            everyMs: Number(process.env.POLARIS_GAME_FIREWALL_MS) || 2 * MINUTE,
            leaseMs: null,
            run: async () => runFirewall(await pass())
        },
        {
            key: "game-schedules",
            heavy: true,
            everyMs: Number(process.env.POLARIS_GAME_SCHEDULE_MS) || MINUTE,
            // Leased now that the same pass records who was playing. A duplicate
            // schedule decision was harmless and a duplicate history is not: two
            // runners write two readings a millisecond apart and open a second visit
            // for everybody already on.
            //
            // Longer than the cadence by a wide margin, because a stop on this path
            // writes the world out and copies it before the container goes down, and
            // that is minutes rather than seconds on a world people have been playing.
            // The lease is only held while a pass is actually in flight, so a normal
            // one - which is over in seconds - still runs every minute; what this
            // buys is that a slow one is not overtaken by the next. Twice the pass's
            // own budget, and under the scheduler's stuck-after mark.
            leaseMs: 20 * MINUTE,
            run: async () => runGameActivity(await pass())
        },
        {
            key: "game-inventories",
            heavy: true,
            everyMs: Number(process.env.POLARIS_GAME_INVENTORY_MS) || 5 * MINUTE,
            leaseMs: null,
            run: async () => runInventories(await pass())
        },
        {
            key: "game-health",
            heavy: true,
            // Every minute, because what it catches costs a core and a disk for as
            // long as nobody catches it, and because the person waiting on that server
            // is watching it say "starting" the whole time.
            everyMs: Number(process.env.POLARIS_GAME_HEALTH_MS) || MINUTE,
            // Leased, unlike the other game sweeps: this one stops a container and
            // writes a notification about it, and two runners doing that is a server
            // stopped twice and somebody told twice.
            leaseMs: 5 * MINUTE,
            run: async () => runGameHealth(await pass())
        },
        {
            key: "game-world-backups",
            heavy: true,
            // Every ten minutes, and the schedule itself decides whether anything is
            // due - the shortest one on offer is hourly, so this is only ever asking a
            // question it usually answers no to, and it makes a daily copy land within
            // ten minutes of when the card said it would.
            everyMs: Number(process.env.POLARIS_GAME_BACKUP_SWEEP_MS) || 10 * MINUTE,
            // Leased, and for longer than the gap: this archives a world with `tar`
            // inside the container, and two runners doing that at once is two copies
            // of the same world competing for the same disk. Twice the pass's own
            // budget, and under the scheduler's stuck-after mark - a lease as long as
            // that mark expires both guards at once, which is the second runner this
            // is here to prevent.
            leaseMs: 20 * MINUTE,
            run: async () => runWorldBackups(await pass())
        },
        {
            key: "game-world-trim",
            heavy: true,
            // Hourly, because what it is looking for is a server that happens to be
            // stopped, and that is a state that lasts hours rather than seconds. A
            // pass over a running fleet is one query and no work at all.
            everyMs: Number(process.env.POLARIS_GAME_TRIM_SWEEP_MS) || 60 * MINUTE,
            // Leased for the same reason the backup sweep is, and for longer than
            // the gap between passes: this rewrites region files, two runners
            // rewriting the same world is the one thing the optimizer itself
            // cannot defend against, and a lease shorter than the interval is a
            // second runner starting while the first is still going.
            leaseMs: 90 * MINUTE,
            run: async () => runWorldTrims(await pass())
        },
        {
            key: "game-uploaded-archives",
            // Hourly: what it removes is a day old before it is removed at all.
            everyMs: Number(process.env.POLARIS_GAME_ARCHIVE_SWEEP_MS) || 60 * MINUTE,
            // Leased: two runners deleting the same file is harmless, but one of
            // them reading the list while the other renames a new archive in is
            // not worth having. Held past the next pass, so a slow one is not
            // joined by a second.
            leaseMs: 75 * MINUTE,
            run: async () => (await import("./minecraft/archives/store")).sweepArchives()
        },
        {
            key: "game-reach",
            heavy: true,
            // Two minutes, because it is only ever answering a question the operator
            // has already been told the answer arrives on its own: a port opened while
            // the server was still starting, or a forward made after the tab was
            // closed. Nothing is knocked on once it is proven.
            everyMs: Number(process.env.POLARIS_GAME_REACH_MS) || 2 * MINUTE,
            // Unleased like the other read-only sweeps: two runners knock on the same
            // port and write the same timestamp, which is the same outcome.
            leaseMs: null,
            run: async () => (await games()).sweepGameReach()
        },
        {
            key: "game-live-display",
            // Every minute, and all it does is start the loop that keeps a pinned
            // announcement and the side panel on screen for a server that has lost
            // it - after Polaris restarted or updated. The loop itself runs every
            // two seconds in this process and stops when there is nothing to keep.
            everyMs: Number(process.env.POLARIS_GAME_LIVE_DISPLAY_MS) || MINUTE,
            // Unleased: starting a loop that is already running does nothing.
            leaseMs: null,
            run: async () => (await import("./minecraft/live-display-service")).sweepLiveDisplays()
        },
        {
            key: "game-events",
            heavy: true,
            // Every minute: an event that lost its loop to a restart gets it back,
            // prizes owed to somebody who is on now are handed over, and a
            // scheduled or drawn event whose moment has come starts. The event
            // itself runs every two seconds in this process.
            everyMs: Number(process.env.POLARIS_GAME_EVENTS_MS) || MINUTE,
            // Leased: two passes would each hand the same prize to the same
            // player, and could each start the event that was due.
            leaseMs: 5 * MINUTE,
            run: async () => (await import("./minecraft/events/events-service")).sweepEvents()
        },
        {
            key: "game-lucky-starters",
            heavy: true,
            // Every minute: a newcomer on a Lucky blocks server is given their
            // first lucky blocks. The game remembers who has had them, so a pass
            // with nobody new changes nothing.
            everyMs: MINUTE,
            // Leased: two passes at once could each give the same newcomer theirs
            // before either tagged them.
            leaseMs: 5 * MINUTE,
            run: async () =>
                (await import("./minecraft/lucky-starter-service")).sweepLuckyStarters()
        },
        {
            key: "game-challenges",
            heavy: true,
            // Every minute: a server with challenges on gets its loop back after
            // a restart, and a day, week or month that came round gets its new
            // draw even between two of the loop's own looks. The loop reads
            // progress every twenty seconds in this process.
            everyMs: Number(process.env.POLARIS_GAME_CHALLENGES_MS) || MINUTE,
            // Leased: two passes would each close the same day and pay everybody
            // who finished something twice.
            leaseMs: 5 * MINUTE,
            run: async () =>
                (await import("./minecraft/challenges/challenges-service")).sweepChallenges()
        },
        {
            key: "game-xray",
            // Every minute, and all it does is start the loop that places and
            // watches the Anti X-Ray honeypots on a server that has lost it -
            // after Polaris restarted or updated. The loop runs every few seconds
            // in this process and stops once there is nothing left to watch or
            // put back.
            everyMs: Number(process.env.POLARIS_GAME_XRAY_MS) || MINUTE,
            // Unleased: starting a loop that is already running does nothing.
            leaseMs: null,
            run: async () => (await import("./minecraft/xray-service")).sweepXrayTraps()
        },
        {
            key: "game-anticheat-default",
            heavy: true,
            // Polaris's anti-cheat on every server it runs on that nobody decided
            // about - written for the next start, never forced into a running one.
            // Once a server has it written this does nothing more there.
            everyMs: Number(process.env.POLARIS_GAME_ANTICHEAT_DEFAULT_MS) || 10 * MINUTE,
            leaseMs: 15 * MINUTE,
            run: async () =>
                (await import("./minecraft/polaris-anticheat-service")).adoptAnticheatDefaults()
        },
        {
            key: "game-anticheat-flight",
            heavy: true,
            // The game's flight check off wherever Polaris's anti-cheat already
            // runs and catches flying itself - written for the next start, and
            // an owner's own value left alone.
            everyMs: 10 * MINUTE,
            leaseMs: 15 * MINUTE,
            run: async () =>
                (await import("./minecraft/polaris-anticheat-service")).adoptFlightHandover()
        },
        {
            key: "game-spawn-protection",
            heavy: true,
            // Spawn protection off on the servers made while Polaris wrote the
            // game's 16 - written for the next start, and an owner's own radius
            // left alone. Once a server has it written this does nothing more there.
            everyMs: 10 * MINUTE,
            leaseMs: 15 * MINUTE,
            run: async () => (await import("./minecraft/spawn-protection")).adoptSpawnProtectionOff()
        },
        {
            key: "game-world-owners",
            heavy: true,
            // Chunk files an earlier world optimizer left owned by root handed
            // back to the world's owner, so the server can save into them again
            // (BUG-0009). Once a server is found right it is never asked again.
            everyMs: 10 * MINUTE,
            leaseMs: 15 * MINUTE,
            run: async () => (await import("./minecraft/world-owner-repair")).repairWorldOwners()
        },
        {
            key: "game-polaris-component",
            heavy: true,
            // The Polaris mod on every server Polaris has a mod build for,
            // whatever its switches: the events run their heavy work through it.
            // Written for the next start; a server that has it is left alone.
            everyMs: 10 * MINUTE,
            leaseMs: 15 * MINUTE,
            run: async () =>
                (await import("./minecraft/polaris-anticheat-service")).adoptPolarisComponent()
        },
        {
            key: "game-seasons",
            heavy: true,
            // Every two minutes while a season is on: a server that restarted
            // has its decorations back within a pass. Out of season each server
            // is told to clear once, and a pass after that asks nothing.
            everyMs: Number(process.env.POLARIS_GAME_SEASONS_MS) || 2 * MINUTE,
            // Unleased: telling a server the same season twice changes nothing.
            leaseMs: null,
            run: async () => (await import("./minecraft/seasonal-service")).sweepSeasons()
        },
        {
            key: "game-mod-announcements",
            heavy: true,
            // The mods that greet every joining player with thanks, tips or
            // another server's address, quietened on every running modded
            // server: one listing of its mods folder, and a config file edited
            // only where the setting is not already what the operator wants.
            everyMs: Number(process.env.POLARIS_GAME_ANNOUNCEMENTS_MS) || 5 * MINUTE,
            leaseMs: 10 * MINUTE,
            run: async () =>
                (await import("./minecraft/mod-announcements-service")).sweepModAnnouncements()
        }
    ];
}
