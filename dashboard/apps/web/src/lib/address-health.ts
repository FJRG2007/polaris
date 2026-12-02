/**
 * Whether the addresses this deployment lists are actually answering.
 *
 * Settings lists every way in - the install URL, the configured domains, a tunnel -
 * and until now nothing ever checked one again after it was added. A domain whose
 * DNS moved, or a quick tunnel whose sidecar died, stayed on the list as a working
 * link forever. The tunnel is the worse of the two: its URL is cached in a setting
 * and `sharingBaseUrl()` prefers it, so a dead one is not just a stale row on a
 * page - it is what every share link handed out afterwards points at.
 *
 * So each address is probed on a loop, the result is kept per host, and a change is
 * announced once. What happens to a dead address depends on what it is:
 *
 * - A domain an operator configured is never removed here. It is theirs, the outage
 *   is usually somewhere else (DNS, the ISP, the edge), and deleting it would take
 *   the routing with it. It is marked unreachable and reported.
 * - A quick tunnel URL is disposable by definition - it is minted per cloudflared
 *   process and can never come back - so when the sidecar behind it is gone the URL
 *   is forgotten, which also takes it off the sharing path.
 *
 * Only addresses on a public hostname are probed. The LAN names (`polaris.local`,
 * an IP) resolve on the operator's machine and not inside this container, so
 * probing them would report the deployment's main address as down while it works.
 */

import { prisma } from "@polaris/db";
import { DEFAULT_LOCALE, type Permission } from "@polaris/core";
import { translatorFor } from "@/lib/i18n/translate";
import type { NamespaceTranslator } from "@/lib/i18n/types";
import { publicHostname, syncDashboardRoute } from "@/lib/domain-edge";
import { checkDomain } from "@/lib/domain-health-probe";
import { removeDashboardDomain } from "@/lib/domain-service";
import { notifyOperators } from "@/lib/notifications/operators";
import { usersWithPermission } from "@polaris/auth";
import { notify } from "@/lib/notifications/dispatch";
import { wordsFor } from "@/lib/notifications/notice-words";
import { resolveCondition } from "@/lib/notification-service";
import { raiseGroup, settleGroup, type GroupText } from "@/lib/notifications/condition-groups";
import { reachableAddresses, type DeploymentAddress } from "@/lib/deployment-addresses";
import { getPolarisTunnelStatus, stopPolarisTunnel } from "@/lib/polaris-tunnel-service";
import { hasInternet } from "@/lib/internet-reach";
import { recordPass, type PassOutcome } from "@/lib/connectivity/outage-tracker";
import { CLOSE_WATCH_MS, WATCH_INTERVAL_MS } from "@/lib/connectivity/cadence";
import { formatSpan, observe, type ProbeResult } from "@/lib/connectivity/outages";

/** An operator alert in one reader's words, and the same in the default language
 *  for when theirs cannot be worked out. */
function inWords(say: (t: NamespaceTranslator<"notices">) => { title: string; body: string }) {
    return { ...say(translatorFor(DEFAULT_LOCALE, "notices")), say };
}
import { settleShareTunnel } from "@/lib/public-reach";

/** The open "stopped answering" notices, one per pass that found addresses down. */
const DOWN_CONDITION = "network.address:";
/** The open "this box cannot reach the internet" notice. */
const OFFLINE_CONDITION = "network.address-offline";

/** What one pass found changed, told once at the end of it. */
interface PassNews {
    readonly down: Array<{ host: string; url: string; detail: string | null }>;
    readonly back: Array<{ host: string; url: string; downFor: number | null }>;
}

/** Who hears about an address going down - the people who can fix one. */
const ADDRESS_PERMISSION: Permission = "system.manage";

/** One row per host, so a change of state is a conditional write only one container
 *  can win, exactly like the update watcher's claims. */
const KEY_PREFIX = "address.health.";

/** When each host last changed state, so a recovery can say how long it was
 *  down. Its own prefix, so the health rows' sweep never mistakes one for a host. */
const SINCE_PREFIX = "address.since.";

/** Where the history of outages is read. */
const CONNECTIVITY_HREF = "/watch/connectivity";
/** Let the deployment finish coming up before deciding it is unreachable. */
const FIRST_PASS_MS = 60_000;
/** A second opinion before calling an address down, since one alert is worth more
 *  than two and a single timeout is not an outage. */
const RETRY_MS = 3000;
/** The longest a pass may take before the watcher stops waiting on it. Well past a
 *  pass full of timeouts, so only a pass that hangs ever reaches it. */
const PASS_LIMIT_MS = 5 * 60_000;

/** How much of a failure reason is kept. It goes in a settings value, one line. */
const DETAIL_LIMIT = 120;

let started = false;
/** The pending tick, so a pass run by hand can bring the next one forward. */
let timer: ReturnType<typeof setTimeout> | null = null;
/** The pass in progress, shared by the timer and "check now" so they never overlap. */
let inFlight: Promise<PassOutcome | null> | null = null;
/** When the slower housekeeping a pass carries last ran. A pass every half-minute
 *  while something is down must not also rewrite a route or re-raise a tunnel
 *  every half-minute; they keep the usual pace. */
let lastSettledAt = Number.NEGATIVE_INFINITY;
let lastRepublishAt = Number.NEGATIVE_INFINITY;

export type AddressState = "up" | "down" | "unknown";

export interface AddressHealth {
    readonly state: AddressState;
    /** When it was last probed, or null while it never has been. */
    readonly checkedAt: string | null;
    /** Why it is down, in the words the probe used. */
    readonly detail: string | null;
}

export interface CheckedAddress extends DeploymentAddress {
    readonly health: AddressHealth;
}

const UNKNOWN: AddressHealth = { state: "unknown", checkedAt: null, detail: null };

function keyFor(host: string): string {
    return `${KEY_PREFIX}${host}`;
}

function sinceKeyFor(host: string): string {
    return `${SINCE_PREFIX}${host}`;
}

/** Forget everything kept about one host. */
async function forgetHost(host: string): Promise<void> {
    await prisma.setting.deleteMany({ where: { key: { in: [keyFor(host), sinceKeyFor(host)] } } });
}

/**
 * Note that a host changed state now, and say when it last did - which, for a host
 * coming back, is when it went down. Null for a host that predates this being
 * kept, whose recovery is then announced without a duration rather than a wrong one.
 */
async function markChange(host: string, now: number): Promise<number | null> {
    const key = sinceKeyFor(host);
    const previous = await prisma.setting.findUnique({ where: { key }, select: { value: true } });
    await prisma.setting.upsert({
        where: { key },
        create: { key, value: String(now), scope: "global" },
        update: { value: String(now) }
    });
    const at = Number(previous?.value);
    return previous && Number.isFinite(at) ? at : null;
}

/** An address this container can meaningfully dial: a public name, not a LAN one. */
function checkable(address: DeploymentAddress): boolean {
    return publicHostname(address.host) !== null;
}

/** One line, short enough to store beside the state and read in an alert. */
function tidy(detail: string | null): string | null {
    if (!detail) return null;
    const line = detail.replace(/\s+/g, " ").trim();
    return line ? line.slice(0, DETAIL_LIMIT) : null;
}

/** `state ISO detail...`, the shape the conditional claim matches on its prefix. */
function encode(state: AddressState, detail: string | null): string {
    return `${state} ${new Date().toISOString()}${detail ? ` ${detail}` : ""}`;
}

function decode(value: string | null | undefined): AddressHealth {
    if (!value) return UNKNOWN;
    const [state, checkedAt, ...rest] = value.split(" ");
    return {
        state: state === "up" || state === "down" ? state : "unknown",
        checkedAt: checkedAt ?? null,
        detail: rest.join(" ") || null
    };
}

/** The stored health of every address that has been probed, by host. */
async function storedHealth(): Promise<Map<string, AddressHealth>> {
    const rows = await prisma.setting.findMany({
        where: { key: { startsWith: KEY_PREFIX } },
        select: { key: true, value: true }
    });
    return new Map(rows.map((row) => [row.key.slice(KEY_PREFIX.length), decode(row.value)]));
}

/**
 * The addresses with what is known about each. Reads the last sweep's result rather
 * than probing: this is on the settings page, and a page load must not wait on a
 * name that is down precisely because it takes the full timeout to find out.
 */
export async function checkedAddresses(): Promise<CheckedAddress[]> {
    const [addresses, health] = await Promise.all([
        reachableAddresses(),
        storedHealth().catch(() => new Map<string, AddressHealth>())
    ]);
    return addresses.map((address) => ({
        ...address,
        health: health.get(address.host) ?? UNKNOWN
    }));
}

/** Why an address could not be taken off the list, when it could not. */
export type AddressRemoval = "removed" | "unknown" | "built-in" | "managed";

/**
 * Take an address off this deployment's list, on the operator's word rather than a
 * probe's. The list is assembled from four places and says nothing about which, so
 * the lookup happens here:
 *
 * - a tunnel is torn down, which is what makes the URL stop being handed out (a
 *   quick tunnel's URL is minted per run, so there is nothing to keep anyway);
 * - a configured domain is cleared from whichever setting holds it;
 * - the install URL and the LAN name come from the deployment itself, and the zone
 *   host from the guided setup, so neither is a list entry to delete.
 */
export async function removeAddress(host: string): Promise<AddressRemoval> {
    const address = (await reachableAddresses()).find(
        (entry) => entry.host === host.trim().toLowerCase()
    );
    if (!address) return "unknown";
    if (address.kind === "app" || address.kind === "local") return "built-in";
    if (address.kind === "tunnel") {
        await stopPolarisTunnel();
        await forgetHost(address.host);
        return "removed";
    }
    if (!(await removeDashboardDomain(address.host))) return "managed";
    await forgetHost(address.host);
    return "removed";
}

/**
 * Probe one address, twice before giving up on it. A redirect or an auth challenge
 * counts as answering - what is being asked is whether anything is listening on that
 * name, not whether it hands this container a page.
 */
async function probe(address: DeploymentAddress): Promise<{
    state: "up" | "down";
    detail: string | null;
    code: string | null;
    notRouted: boolean;
}> {
    const target = { hostname: address.host, https: address.url.startsWith("https:") };
    const first = await checkDomain(target);
    if (first.status === "up") return { state: "up", detail: null, code: null, notRouted: false };
    await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
    const second = await checkDomain(target);
    if (second.status === "up") return { state: "up", detail: null, code: null, notRouted: false };
    return {
        state: "down",
        detail: tidy(second.detail),
        code: second.errorCode ?? null,
        notRouted: second.notRouted === true
    };
}

/** What a sweep found for one address, relative to what was already known. */
type Claim = "first" | "changed" | "same";

/**
 * Record this pass's result and say whether it is news.
 *
 * Two web containers serve at once during a rollover and both sweep, so the state
 * lives in the row rather than in a process: the conditional write is a decision
 * only one of them can win, and the loser just refreshes the timestamp. Without it
 * every outage is reported twice.
 */
async function record(host: string, state: AddressState, value: string): Promise<Claim> {
    const key = keyFor(host);
    try {
        await prisma.setting.create({ data: { key, value, scope: "global" } });
        return "first";
    } catch {
        const taken = await prisma.setting.updateMany({
            where: { key, NOT: { value: { startsWith: `${state} ` } } },
            data: { value }
        });
        if (taken.count === 1) return "changed";
        await prisma.setting.updateMany({ where: { key }, data: { value } });
        return "same";
    }
}

/** Forget what was known about hosts that are no longer listed, so a removed domain
 *  does not leave a row that outlives it. */
async function forgetMissing(hosts: readonly string[]): Promise<void> {
    await prisma.setting.deleteMany({
        where: {
            key: { startsWith: KEY_PREFIX },
            ...(hosts.length > 0 ? { NOT: { key: { in: hosts.map(keyFor) } } } : {})
        }
    });
    await prisma.setting.deleteMany({
        where: {
            key: { startsWith: SINCE_PREFIX },
            ...(hosts.length > 0 ? { NOT: { key: { in: hosts.map(sinceKeyFor) } } } : {})
        }
    });
}

/**
 * Drop a tunnel URL whose tunnel is gone.
 *
 * Only when the sidecar itself is not running: a URL that stops answering while
 * cloudflared is up is an outage somewhere in between, and tearing the tunnel down
 * over it would turn a blip into the thing it was reporting. Returns whether the
 * address was actually dropped.
 */
async function dropDeadTunnel(host: string): Promise<boolean> {
    const status = await getPolarisTunnelStatus().catch(() => ({ running: true, url: null }));
    if (status.running) return false;
    await stopPolarisTunnel();
    await forgetHost(host);
    return true;
}

/** A length of time in the notices catalog's words. */
function spanIn(t: NamespaceTranslator<"notices">, ms: number): string {
    return formatSpan(ms, (form, values) => t(`span.${form}`, values));
}

/**
 * Probe one address and say what changed, once, whichever container gets there
 * first. Answers what the probe found, for the pass's verdict on the connection -
 * or null for a tunnel that was dropped, which is no longer an address at all.
 */
async function sweepAddress(
    address: DeploymentAddress,
    news: PassNews
): Promise<ProbeResult | null> {
    const { state, detail, code, notRouted } = await probe(address);
    const result: ProbeResult = { host: address.host, up: state === "up", detail, code };
    const now = Date.now();
    const claim = await record(address.host, state, encode(state, detail));
    // The edge answered that it routes this name nowhere. For a dashboard address that
    // is a file this process writes, so write it again: no screen offers to, and an
    // operator reading the alert has no terminal to do it from. Best-effort, and the
    // next sweep is what says whether it worked - at the usual pace, even while an
    // outage has the watcher looking every half-minute.
    if (notRouted && now - lastRepublishAt >= WATCH_INTERVAL_MS / 2) {
        lastRepublishAt = now;
        await syncDashboardRoute().catch((error: unknown) =>
            console.error(
                "polaris: republishing the dashboard route after an unrouted address failed:",
                error
            )
        );
    }
    if (claim === "same") return result;
    const changedAt = await markChange(address.host, now).catch(() => null);

    if (state === "up") {
        // A first sighting that works is not news; a recovery is.
        if (claim === "changed") {
            news.back.push({
                host: address.host,
                url: address.url,
                downFor: changedAt === null ? null : now - changedAt
            });
        }
        return result;
    }

    if (address.kind === "tunnel" && (await dropDeadTunnel(address.host))) {
        await notifyOperators({
            permission: ADDRESS_PERMISSION,
            event: "network.address",
            ...inWords((t) => ({
                title: t("address.tunnelGoneTitle"),
                body: t("address.tunnelGoneBody", { url: address.url })
            })),
            href: "/network/domains"
        });
        return null;
    }

    // Which of the two this is. Polaris probes its own address from inside the
    // container, so a silence means either the address really is down or this box
    // has no way out and cannot see anything, its own domain included. Told apart
    // they are different jobs; confused, the second wears the first one's clothes
    // and somebody is sent to check DNS records on a morning when the router is
    // unplugged.
    if (!(await hasInternet())) {
        // One notice however many addresses the dead line takes with it.
        await notifyOperators({
            permission: ADDRESS_PERMISSION,
            event: "network.address",
            condition: OFFLINE_CONDITION,
            ...inWords((t) => ({
                title: t("address.offlineTitle"),
                body: t("address.offlineBody", { url: address.url, host: address.host })
            })),
            href: CONNECTIVITY_HREF,
            actionRequired: true
        });
        return result;
    }

    news.down.push({ host: address.host, url: address.url, detail });
    return result;
}

/** What is said about addresses that stopped answering, one or several. */
function downText(t: NamespaceTranslator<"notices">, down: PassNews["down"]): GroupText {
    const one = down.length === 1 ? down[0]! : null;
    if (one) {
        return {
            title: t("address.downTitle", { host: one.host }),
            body: one.detail
                ? t("address.downBodyDetail", { url: one.url, detail: one.detail })
                : t("address.downBody", { url: one.url })
        };
    }
    return {
        title: t("address.downManyTitle", { count: down.length }),
        body: t("address.downManyBody", { names: down.map((entry) => entry.host).join(", ") })
    };
}

/** What is said about addresses answering again, one or several. */
function backText(t: NamespaceTranslator<"notices">, back: PassNews["back"]): GroupText {
    const one = back.length === 1 ? back[0]! : null;
    if (one) {
        return {
            title: t("address.backTitle", { host: one.host }),
            body:
                one.downFor === null
                    ? t("address.backBody", { url: one.url })
                    : t("address.backBodyAfter", {
                          url: one.url,
                          duration: spanIn(t, one.downFor)
                      }),
            level: "success"
        };
    }
    return {
        title: t("address.backManyTitle", { count: back.length }),
        body: t("address.backManyBody", { names: back.map((entry) => entry.host).join(", ") }),
        level: "success"
    };
}

/** The address a group notice recorded for one of its hosts; the host alone when it recorded none. */
function urlIn(metadata: Record<string, unknown>, host: string): string {
    const urls = metadata.urls;
    const url =
        urls && typeof urls === "object" ? (urls as Record<string, unknown>)[host] : undefined;
    return typeof url === "string" ? url : host;
}

/**
 * Tell a pass's news once. Everything that stopped answering together is one
 * notice; everything that came back closes the notice that said it was down,
 * rewritten as the recovery, and only a recovery nothing announced is a new
 * notice - one for the whole pass, however many addresses it names.
 */
async function tellPass(news: PassNews, anyUp: boolean): Promise<void> {
    if (news.down.length === 0 && news.back.length === 0 && !anyUp) return;
    const recipients = await usersWithPermission(ADDRESS_PERMISSION);
    await Promise.allSettled(
        recipients.map(async (userId) => {
            const t = await wordsFor(userId, "notices");
            if (anyUp) await resolveCondition(OFFLINE_CONDITION, { userIds: [userId] });
            const base = {
                userId,
                event: "network.address",
                href: "/network/domains",
                audience: "admins" as const
            };
            if (news.down.length > 0) {
                await raiseGroup(
                    DOWN_CONDITION,
                    news.down.map((entry) => entry.host),
                    {
                        ...base,
                        ...downText(t, news.down),
                        actionRequired: true,
                        metadata: {
                            urls: Object.fromEntries(
                                news.down.map((entry) => [entry.host, entry.url])
                            )
                        }
                    }
                );
            }
            if (news.back.length === 0) return;
            const byHost = new Map(news.back.map((entry) => [entry.host, entry]));
            const left = await settleGroup(
                userId,
                DOWN_CONDITION,
                news.back.map((entry) => entry.host),
                (hosts) =>
                    backText(
                        t,
                        news.back.filter((entry) => hosts.includes(entry.host))
                    ),
                (hosts, metadata) =>
                    downText(
                        t,
                        hosts.map((host) => ({ host, url: urlIn(metadata, host), detail: null }))
                    )
            );
            const unannounced = left.map((host) => byHost.get(host)!).filter(Boolean);
            if (unannounced.length > 0) await notify({ ...base, ...backText(t, unannounced) });
        })
    );
}

/**
 * One pass over every address. Sequential on purpose: there are a handful of them,
 * a down one spends its timeouts, and nothing here is worth opening several
 * connections out of the box at once for.
 *
 * The pass ends with one verdict on the connection as a whole, handed to the
 * outage record: up when any address answered, and otherwise the same question
 * the offline alert asks - whether the public resolvers answer - to tell a dead
 * line from a dead address. With no public address listed at all, that question
 * is the whole pass. Answers what the record decided about the next pass's pace.
 */
export async function sweepAddresses(): Promise<PassOutcome | null> {
    const now = Date.now();
    if (now - lastSettledAt >= WATCH_INTERVAL_MS / 2) {
        lastSettledAt = now;
        await settleShareTunnel().catch((error) =>
            console.error("polaris: settling the public tunnel failed:", error)
        );
    }
    const addresses = (await reachableAddresses()).filter(checkable);
    await forgetMissing(addresses.map((address) => address.host));
    const results: ProbeResult[] = [];
    const news: PassNews = { down: [], back: [] };
    for (const address of addresses) {
        const result = await sweepAddress(address, news).catch((error) => {
            console.error(`polaris: checking ${address.host} failed:`, error);
            return null;
        });
        if (result) results.push(result);
    }
    await tellPass(
        news,
        results.some((result) => result.up)
    ).catch((error) => console.error("polaris: telling an address sweep's news failed:", error));
    const internet = results.some((result) => result.up)
        ? null
        : await hasInternet().catch(() => null);
    const observation = observe(results, internet, addresses.length);
    if (!observation) return null;
    return recordPass(observation).catch((error) => {
        console.error("polaris: recording the connection's state failed:", error);
        return null;
    });
}

/** Run a pass unless one is already running, in which case wait for that one. */
function runPass(): Promise<PassOutcome | null> {
    if (inFlight) return inFlight;
    let limit: ReturnType<typeof setTimeout> | undefined;
    const expired = new Promise<null>((resolve) => {
        limit = setTimeout(() => {
            console.error(
                `polaris: an address health sweep took over ${PASS_LIMIT_MS / 1000}s, moving on`
            );
            resolve(null);
        }, PASS_LIMIT_MS);
        limit.unref();
    });
    const pass = sweepAddresses().catch((error) => {
        console.error("polaris: address health sweep failed:", error);
        return null;
    });
    const current: Promise<PassOutcome | null> = Promise.race([pass, expired]).finally(() => {
        clearTimeout(limit);
        if (inFlight === current) inFlight = null;
    });
    inFlight = current;
    return current;
}

/** Set the next tick: soon while something is down or settling, at the usual pace otherwise. */
function schedule(delayMs: number): void {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
        void runPass().then((outcome) =>
            schedule(outcome?.closely ? CLOSE_WATCH_MS : WATCH_INTERVAL_MS)
        );
    }, delayMs);
    timer.unref();
}

/**
 * A pass now, from the Connectivity screen's "check again", rather than waiting
 * out the interval. Shares a pass already running instead of starting a second
 * one, and sets the watcher's next tick by what it found.
 */
export async function checkConnectivityNow(): Promise<void> {
    const outcome = await runPass();
    if (started) schedule(outcome?.closely ? CLOSE_WATCH_MS : WATCH_INTERVAL_MS);
}

export function startAddressWatcher(): void {
    if (started) return;
    started = true;
    schedule(FIRST_PASS_MS);
}
