/**
 * The checks behind the Router app's recommendations. Pure: what a router
 * answered goes in, what to suggest comes out. A read the router would not
 * answer is null or empty, and no check concludes anything from it.
 */

import type { UnifiStatus } from "../equipment/unifi";
import { filteredNetworks } from "../equipment/ros-dns";
import { readUpdate, isBackupName } from "../equipment/system";
import type { RosRecord, RosStatus } from "../equipment/routeros";
import { inputVerdict, interfaceLists, type Probe } from "./firewall";
import { bySeverity, type Recommendation, type RecommendationCode } from "./types";

/** Everything a scan reads of one RouterOS router. */
export interface RouterFacts {
    readonly status: RosStatus;
    /** The account Polaris signs in with, and whether it has no password. */
    readonly own: { readonly name: string; readonly emptyPassword: boolean };
    readonly resource: RosRecord;
    readonly update: RosRecord | null;
    readonly board: RosRecord | null;
    readonly users: readonly RosRecord[];
    readonly services: readonly RosRecord[];
    /** Null when the firewall could not be read, which is not an empty firewall. */
    readonly filter: readonly RosRecord[] | null;
    readonly members: readonly RosRecord[];
    readonly nat: readonly RosRecord[];
    readonly dns: RosRecord | null;
    readonly upnp: RosRecord | null;
    readonly proxy: RosRecord | null;
    readonly socks: RosRecord | null;
    readonly ntp: RosRecord | null;
    readonly clock: RosRecord | null;
    readonly files: readonly RosRecord[] | null;
    readonly wifi: readonly RosRecord[];
    readonly wifiSecurity: readonly RosRecord[];
    readonly wireless: readonly RosRecord[];
    readonly wirelessProfiles: readonly RosRecord[];
    /** When the replies arrived, to judge the router's clock. */
    readonly readAt: number;
}

const on = (value: string | undefined) => value === "true" || value === "yes";

/** Services that let somebody manage the router, with their usual ports. */
const MANAGEMENT_SERVICES: Readonly<Record<string, number>> = {
    winbox: 8291,
    ssh: 22,
    telnet: 23,
    ftp: 21,
    www: 80,
    "www-ssl": 443,
    api: 8728,
    "api-ssl": 8729
};
const CLEARTEXT = ["telnet", "ftp"];

const LOW_SPACE = 0.1;
const CLOCK_SKEW_MS = 5 * 60_000;

/** The interfaces an internet line arrives on. */
export function wanInterfaces(facts: RouterFacts): string[] {
    const names = [
        ...facts.status.wanPorts,
        ...facts.status.wans.map((wan) => wan.interface).filter(Boolean)
    ];
    return [...new Set(names)];
}

/** Whether the internet side gets an answer on a port; false when it cannot be told. */
function reachable(facts: RouterFacts, protocol: Probe["protocol"], port: number): boolean {
    const rules = facts.filter;
    if (rules === null) return false;
    const lists = interfaceLists(facts.members);
    return wanInterfaces(facts).some(
        (wan) => inputVerdict(rules, { protocol, port, wan }, lists) === "open"
    );
}

/** The enabled management services, each with the port it listens on. */
function services(facts: RouterFacts): { name: string; port: number; address: string }[] {
    return facts.services
        .filter((one) => one.dynamic !== "true" && !on(one.disabled))
        .filter((one) => Object.hasOwn(MANAGEMENT_SERVICES, one.name ?? ""))
        .map((one) => ({
            name: one.name!,
            port: Number(one.port) || MANAGEMENT_SERVICES[one.name!]!,
            address: one.address ?? ""
        }));
}

/** Whether a service's own address limit leaves the internet out. */
function limited(address: string): boolean {
    if (address.trim() === "") return false;
    return !address.split(",").some((one) => ["0.0.0.0/0", "::/0"].includes(one.trim()));
}

export function exposedServices(facts: RouterFacts): { name: string; port: number }[] {
    return services(facts).filter(
        (one) => !limited(one.address) && reachable(facts, "tcp", one.port)
    );
}

export function dnsExposed(facts: RouterFacts): boolean {
    return (
        on(facts.dns?.["allow-remote-requests"]) &&
        (reachable(facts, "udp", 53) || reachable(facts, "tcp", 53))
    );
}

/** The router's clock as a time, or null for a format this does not read. */
function routerTime(clock: RosRecord): number | null {
    const date = clock.date ?? "";
    const time = clock.time ?? "";
    const offset = clock["gmt-offset"] ?? "";
    if (!/^\d{4}-\d\d-\d\d$/.test(date) || !/^\d\d:\d\d:\d\d$/.test(time)) return null;
    if (!/^[+-]\d\d:\d\d$/.test(offset)) return null;
    const at = Date.parse(`${date}T${time}${offset}`);
    return Number.isNaN(at) ? null : at;
}

/** Wi-Fi of the router's own radios that is open, on WPA1 or TKIP, or has WPS on. */
function weakRouterWifi(facts: RouterFacts): string[] {
    const found = new Set<string>();
    const profiles = new Map(facts.wifiSecurity.map((one) => [one.name ?? "", one]));
    for (const radio of facts.wifi) {
        if (on(radio.disabled)) continue;
        const profile = profiles.get(radio.security ?? "");
        const types = radio["security.authentication-types"] ?? profile?.["authentication-types"];
        const wps = radio["security.wps"] ?? profile?.wps;
        const wpa1 = (types ?? "").split(",").some((one) => one === "wpa-psk" || one === "wpa-eap");
        if (wpa1 || (wps !== undefined && wps !== "" && wps !== "disable"))
            found.add(radio["configuration.ssid"] || radio.name || "");
    }
    const legacy = new Map(facts.wirelessProfiles.map((one) => [one.name ?? "", one]));
    for (const radio of facts.wireless) {
        if (on(radio.disabled)) continue;
        const profile = legacy.get(radio["security-profile"] ?? "default");
        const types = (profile?.["authentication-types"] ?? "").split(",");
        const ciphers = `${profile?.["unicast-ciphers"] ?? ""},${profile?.["group-ciphers"] ?? ""}`;
        const wps = radio["wps-mode"] !== undefined && radio["wps-mode"] !== "disabled";
        if (profile?.mode === "none" || wps || types.includes("wpa-psk") || ciphers.includes("tkip"))
            found.add(radio.ssid || radio.name || "");
    }
    return [...found].filter(Boolean);
}

const SEVERITY: Readonly<Record<RecommendationCode, Recommendation["severity"]>> = {
    noPassword: "high",
    wanManagement: "high",
    wanDns: "high",
    noInputFirewall: "high",
    defaultAdmin: "medium",
    openProxy: "medium",
    upnp: "medium",
    weakWifi: "medium",
    routerosUpdate: "medium",
    firmwareUpdate: "low",
    ntpOff: "medium",
    clockWrong: "medium",
    lineDown: "medium",
    filterPaused: "medium",
    diskFull: "medium",
    memoryFull: "low",
    cleartextServices: "low",
    noBackup: "low"
};

function make(code: RecommendationCode, found: Partial<Recommendation> = {}): Recommendation {
    return {
        id: code,
        code,
        severity: SEVERITY[code],
        names: [],
        values: {},
        fixable: false,
        place: null,
        ...found
    };
}

function share(free: string | undefined, total: string | undefined): number | null {
    const all = Number(total);
    const left = Number(free);
    return free !== undefined && all > 0 && Number.isFinite(left) ? left / all : null;
}

const percent = (value: number) => String(Math.round(value * 100));

function accountChecks(facts: RouterFacts): Recommendation[] {
    const out: Recommendation[] = [];
    if (facts.own.emptyPassword) out.push(make("noPassword", { names: [facts.own.name] }));
    const enabled = facts.users.filter((one) => !on(one.disabled));
    if (enabled.some((one) => one.name === "admin")) {
        // Disabled from here only when another full account is the one Polaris uses.
        const another =
            facts.own.name !== "admin" &&
            enabled.some((one) => one.name === facts.own.name && one.group === "full");
        out.push(make("defaultAdmin", { names: ["admin"], fixable: another, place: "system" }));
    }
    return out;
}

function exposureChecks(facts: RouterFacts): Recommendation[] {
    const out: Recommendation[] = [];
    const exposed = exposedServices(facts);
    if (exposed.length > 0) {
        const names = exposed.map((one) => one.name).sort();
        out.push(
            make("wanManagement", {
                id: `wanManagement:${names.join(",")}`,
                names,
                fixable: true
            })
        );
    }
    if (dnsExposed(facts)) out.push(make("wanDns", { fixable: true, place: "dns" }));
    // A port nothing listens on: only a firewall that drops by default refuses it.
    if (reachable(facts, "tcp", 1)) out.push(make("noInputFirewall"));

    const proxies = [
        ...(on(facts.proxy?.enabled) ? ["proxy"] : []),
        ...(on(facts.socks?.enabled) ? ["socks"] : [])
    ];
    if (proxies.length > 0) out.push(make("openProxy", { names: proxies, fixable: true }));
    if (on(facts.upnp?.enabled)) out.push(make("upnp", { fixable: true, place: "internet" }));

    const cleartext = services(facts)
        .map((one) => one.name)
        .filter((name) => CLEARTEXT.includes(name) && !exposed.some((one) => one.name === name));
    if (cleartext.length > 0)
        out.push(make("cleartextServices", { names: cleartext.sort(), fixable: true }));
    return out;
}

function softwareChecks(facts: RouterFacts): Recommendation[] {
    if (!facts.update) return [];
    const update = readUpdate(facts.update, facts.board ?? {});
    if (update.available)
        return [
            make("routerosUpdate", {
                values: { installed: update.installed, latest: update.latest },
                fixable: true,
                place: "system"
            })
        ];
    // The firmware follows a RouterOS update: one step at a time.
    if (!update.firmware.supported || !update.firmware.available) return [];
    return [
        make("firmwareUpdate", {
            values: { installed: update.firmware.current, latest: update.firmware.upgrade },
            fixable: true,
            place: "system"
        })
    ];
}

function healthChecks(facts: RouterFacts): Recommendation[] {
    const out: Recommendation[] = [];
    if (facts.ntp && !on(facts.ntp.enabled))
        out.push(make("ntpOff", { fixable: true, place: "system" }));
    else if (facts.clock) {
        const at = routerTime(facts.clock);
        if (at !== null && Math.abs(at - facts.readAt) > CLOCK_SKEW_MS)
            out.push(
                make("clockWrong", {
                    values: { minutes: String(Math.round(Math.abs(at - facts.readAt) / 60_000)) },
                    place: "system"
                })
            );
    }

    const lines = facts.status.wans;
    if (lines.length > 1) {
        const down = lines
            .filter(
                (wan) =>
                    wan.noInternet === true ||
                    wan.unreachable === true ||
                    !["bound", "static", "connected"].includes(wan.status.toLowerCase())
            )
            .map((wan) => wan.interface || wan.gateway || "")
            .filter(Boolean);
        if (down.length > 0) out.push(make("lineDown", { names: down, place: "connectivity" }));
    }

    if (filteredNetworks(facts.nat).paused) out.push(make("filterPaused", { place: "filter" }));

    const space = share(facts.resource["free-hdd-space"], facts.resource["total-hdd-space"]);
    if (space !== null && space < LOW_SPACE)
        out.push(make("diskFull", { values: { percent: percent(space) }, place: "system" }));
    const memory = share(facts.resource["free-memory"], facts.resource["total-memory"]);
    if (memory !== null && memory < LOW_SPACE)
        out.push(make("memoryFull", { values: { percent: percent(memory) }, place: "system" }));

    // Any copy Polaris made, by hand or before a change, counts.
    if (
        facts.files !== null &&
        !facts.files.some(
            (file) => isBackupName(file.name ?? "") || (file.name ?? "").includes("polaris-")
        )
    )
        out.push(make("noBackup", { fixable: true, place: "system" }));
    return out;
}

export function detectRouter(facts: RouterFacts): Recommendation[] {
    const wifi = weakRouterWifi(facts);
    return bySeverity(
        [
            ...accountChecks(facts),
            ...exposureChecks(facts),
            ...(wifi.length > 0 ? [make("weakWifi", { names: wifi })] : []),
            ...softwareChecks(facts),
            ...healthChecks(facts)
        ],
        (one) => one.severity
    );
}

/** A controller's Wi-Fi: open, WEP or WPA1 networks. */
export function detectController(status: UnifiStatus): Recommendation[] {
    const weak = status.wlans
        .filter(
            (one) =>
                one.enabled &&
                (one.security === "open" ||
                    one.security === "wep" ||
                    (one.security === "wpapsk" && ["wpa1", "auto"].includes(one.wpaMode)))
        )
        .map((one) => one.name);
    return weak.length > 0 ? [make("weakWifi", { names: weak })] : [];
}
