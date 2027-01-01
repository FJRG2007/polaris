/**
 * The firewall's background loop. Runs the jails over the edge's access log, keeps
 * the Tor exit list fresh, prunes ban history, and republishes the snapshot the edge
 * guard enforces.
 *
 * In-process on a timer, like the metrics collector, because none of this can be
 * done lazily: a jail is a statement about a window of time, and a window nobody
 * looked at is a ban nobody issued. The tick is deliberately not fast - the guard
 * enforces from memory, so the only thing the interval controls is how long a fresh
 * offender goes unbanned, and paying for a log scan every second to shave that would
 * be a poor trade.
 */

import { pruneReputation } from "@/lib/reputation";
import { trimEdgeLog } from "@/lib/edge-access-log";
import { runWafJails } from "@/lib/waf-ban-service";
import { runSshJails } from "@/lib/waf-ssh-service";
import { armLaterPacks, armPolarisPresets } from "@/lib/waf-service";
import { collectPageLoads } from "@/lib/page-loads";
import { publishWafPlaces } from "@/lib/waf-places";
import { syncDashboardRoute } from "@/lib/domain-edge";
import { runFloodWatch } from "@/lib/deploy/flood-watch";
import { runWafAnomalies } from "@/lib/waf-anomaly-service";
import { pruneAddressReputation } from "@/lib/address-reputation";
import { publishWafIntel, pruneWafBans, refreshWafFeeds } from "@/lib/waf-intel-service";

/** How often the log is scanned. Fast enough that a scanner is stopped mid-sweep,
 *  slow enough to be invisible. */
const TICK_MS = 30_000;

/** Ticks between the housekeeping pass (feed refresh, history pruning), which is
 *  hourly work and does not belong on every scan. */
const MAINTENANCE_EVERY_TICKS = 60;

/** Ticks between SSH auth sweeps. Rarer than the HTTP scan because each one opens a
 *  session to every enrolled server: the edge log is already local, a server is not.
 *  Two minutes still stops a credential sweep long before it works through a list. */
const SSH_EVERY_TICKS = 4;

let started = false;

export function startWafSentinel(): void {
    if (started) return;
    started = true;
    let ticks = 0;

    // Publish once at startup so a guard that came up against an empty volume - a
    // fresh install, a recreated container - is enforcing the current bans without
    // waiting out the first tick.
    void publishWafIntel();

    // An instance older than the current pack defaults has the dashboard's own scope
    // brought up to them here, once. The route is only rewritten if that changed
    // something, so an already-armed instance pays nothing for this.
    void armPolarisPresets()
        .then((changed) => (changed ? syncDashboardRoute() : undefined))
        .catch((error: unknown) =>
            console.error("polaris: arming the dashboard's firewall scope failed:", error)
        );

    void armLaterPacks()
        .then(async (changed) => {
            if (!changed) return;
            await syncDashboardRoute();
            const { syncAppRoutes } = await import("@/lib/deploy-service");
            await syncAppRoutes();
        })
        .catch((error: unknown) =>
            console.error("polaris: switching on a new firewall pack failed:", error)
        );

    const tick = async () => {
        try {
            await runWafJails();
            // Same log, a different question: not who was refused, but who is using a
            // route in a way the rest of its traffic does not.
            await runWafAnomalies();
            // And a third: is a whole service being flooded, so the ones set to
            // challenge automatically should start asking their visitors to prove
            // they are browsers. Its own try, so a failure here never costs the bans.
            await runFloodWatch().catch((error: unknown) =>
                console.error("polaris: the flood check failed:", error)
            );
            if (ticks % SSH_EVERY_TICKS === 0) await runSshJails();
            if (ticks % MAINTENANCE_EVERY_TICKS === 0) {
                await refreshWafFeeds();
                await pruneWafBans();
                // Nothing else bounds the edge's log. Traefik does not rotate
                // its own, and a machine whose disk it fills cannot pull an
                // image or start a container - which is how this was found. A
                // no-op where the log is mounted read-only, which is every
                // installation that has not been updated since.
                const freed = await trimEdgeLog();
                if (freed > 0) {
                    console.info(
                        `polaris: trimmed the edge access log, ${Math.round(freed / (1024 * 1024))} MB reclaimed`
                    );
                }
                await pruneAddressReputation();
                // The platform-wide answer cache is swept here too. It is not the
                // firewall's, but this is the only hourly pass in the process, and
                // a retention nobody enforces is a table that only grows.
                await pruneReputation();
            }
            // Republish every tick, not only when a ban is written. The snapshot also
            // carries the accounts Polaris has re-decided - a membership change, a ban,
            // a revoked session - and those happen on a screen that knows nothing about
            // the edge. Publishing on the ban path alone meant a group change might not
            // reach a guard until something unrelated banned an address.
            await publishWafIntel();
            await publishWafPlaces();
            await collectPageLoads();
        } catch (error) {
            console.error("polaris: the firewall sentinel tick failed:", error);
        } finally {
            ticks += 1;
        }
    };

    const timer = setInterval(() => void tick(), TICK_MS);
    // Never hold the process open for this: it is maintenance, not work anyone is
    // waiting on.
    timer.unref?.();
    void tick();
}
