/**
 * The engine's configuration file, rendered from the operator's settings.
 *
 * Pure, so every shape it can produce is asserted in a test: a configuration the
 * engine refuses is a resolver that does not start, and every device on the
 * network loses names at once.
 *
 * Written as JSON, which is a subset of the YAML the engine reads. That keeps
 * quoting out of hand-written string building: a rule or a list address cannot
 * break the file whatever characters it holds.
 */

import { networkKeys } from "./devices";
import { engineRule } from "./rules";
import { DOT_PORT, type EngineTls } from "./dot";
import { QUERY_LOG_DIR } from "./query-log";
import { engineSchedules, neverBlocking } from "./schedules";
import { safeSearchAliases } from "./safe-search";
import { reputationList, reputationListPath } from "./reputation";
import {
    DNS_CATEGORIES,
    DNS_CHECK_NAME,
    DNS_LIST_SOURCES,
    DNS_UPSTREAM_PRESETS,
    dnsReputationOn,
    dnsServiceCategoriesInUse,
    dnsServiceCategoryList,
    dnsServiceList,
    dnsServicesInUse,
    type DnsCategory,
    type DnsSchedule,
    type DnsSettings
} from "./settings";

/** The port the engine answers its HTTP API on, inside the container. */
export const DNS_ENGINE_HTTP_PORT = 4000;

/** Where the operator's own rules are written on the engine's volume. */
export const RULES_ALLOW_PATH = `${QUERY_LOG_DIR}/rules-allow.txt`;
export const RULES_DENY_PATH = `${QUERY_LOG_DIR}/rules-deny.txt`;

/**
 * The operator's rules as the two files the configuration names, one rule per
 * line in the syntax the engine reads in a list (a `name.*` rule written as the
 * pattern it stands for). A comment line keeps an empty file a list that loads.
 */
export function ruleFiles(settings: Pick<DnsSettings, "allow" | "deny">): Map<string, string> {
    const file = (rules: readonly string[]) =>
        inline(["# Polaris: your rules", ...rules.map(engineRule)]);
    return new Map([
        [RULES_ALLOW_PATH, file(settings.allow)],
        [RULES_DENY_PATH, file(settings.deny)]
    ]);
}

/** The blocked services' names that travel as files: every group blocked whole,
 *  and each service when together they are too large for the configuration. */
export function serviceFiles(settings: DnsSettings): Map<string, string> {
    const files = new Map<string, string>();
    const names = (list: readonly string[]) => inline(["# Polaris: blocked services", ...list]);
    for (const category of dnsServiceCategoriesInUse(settings))
        files.set(categoryPath(category), names(settings.serviceCategoryDomains[category] ?? []));
    if (servicesInFiles(settings))
        for (const id of dnsServicesInUse(settings))
            files.set(servicePath(id), names(settings.serviceDomains[id] ?? []));
    return files;
}

/** How much of the configuration's one environment value the services' names
 *  may take before they are written as files on the engine's volume instead. */
const INLINE_SERVICES_MAX = 24_000;

const categoryPath = (category: string) => `${QUERY_LOG_DIR}/services-${category}.txt`;
const servicePath = (id: string) => `${QUERY_LOG_DIR}/service-${id}.txt`;

/** Whether the services' names are too many to travel inside the configuration,
 *  counting the copies device groups with hours of their own need. */
function servicesInFiles(settings: DnsSettings): boolean {
    let size = 0;
    for (const id of dnsServicesInUse(settings)) {
        const list = dnsServiceList(id);
        const copies = settings.clientGroups.filter((group) =>
            group.schedules?.some((item) => item.lists.includes(list))
        ).length;
        size += (settings.serviceDomains[id]?.join("\n").length ?? 0) * (1 + copies);
    }
    return size > INLINE_SERVICES_MAX;
}

/** The group holding the operator's own blocked names. */
const OWN_GROUP = "polaris";

/** Resolvers used when the operator typed their own and those need finding. */
const FALLBACK_BOOTSTRAP = ["1.1.1.1", "9.9.9.9"];

/** One inline list: the engine reads a value with a line break as the list
 *  itself rather than a path, so even a single entry ends with one. */
function inline(entries: readonly string[]): string {
    return `${entries.join("\n")}\n`;
}

function upstreamsOf(settings: DnsSettings): { servers: string[]; bootstrap: string[] } {
    if (settings.upstream === "custom" && settings.customUpstreams.length > 0) {
        const encrypted = settings.customUpstreams.some((server) => !/^[\d.:]+$/.test(server));
        return {
            servers: [...settings.customUpstreams],
            bootstrap: encrypted ? FALLBACK_BOOTSTRAP : []
        };
    }
    const preset =
        DNS_UPSTREAM_PRESETS.find((item) => item.id === settings.upstream) ??
        DNS_UPSTREAM_PRESETS[0]!;
    return { servers: [...preset.servers], bootstrap: [...preset.bootstrap] };
}

/** The configuration as an object, before it is written out. Exported for tests.
 *  `now` places the schedules: they are written in UTC with the zone's offset then.
 *  `tls` is encrypted DNS, served only when the settings ask for it and there is a
 *  certificate on the engine's volume to serve it with. */
export function blockyConfig(
    settings: DnsSettings,
    now: Date = new Date(),
    tls: EngineTls | null = null
): Record<string, unknown> {
    const dot = settings.encryptedDns ? tls : null;
    const enabled = new Set(settings.sources);
    const denylists: Record<string, string[]> = {};
    const add = (category: DnsCategory, entry: string) => {
        (denylists[category] ??= []).push(entry);
    };
    for (const source of DNS_LIST_SOURCES)
        if (enabled.has(source.id)) add(source.category, source.url);
    for (const list of settings.customLists) add(list.category, list.url);
    // One list per service some device blocks, so a group or a schedule can
    // name it; a service whose names were never downloaded has none.
    const inFiles = servicesInFiles(settings);
    for (const id of dnsServicesInUse(settings)) {
        const names = settings.serviceDomains[id] ?? [];
        if (names.length > 0)
            denylists[dnsServiceList(id)] = [inFiles ? servicePath(id) : inline(names)];
    }
    // A whole registry group is a file, so a service it gains later is blocked
    // by writing the file again and never by deploying the server again.
    for (const category of dnsServiceCategoriesInUse(settings))
        denylists[dnsServiceCategoryList(category)] = [categoryPath(category)];
    const servicesOf = (ids: readonly string[], categories: readonly string[] = []) =>
        [...ids.map(dnsServiceList), ...categories.map(dnsServiceCategoryList)].filter(
            (list) => denylists[list]
        );
    // The check name stays inline, so the status check answers even before
    // the rules' file is written; the rules themselves are a file Polaris
    // writes, so editing one is a reload rather than a redeploy.
    denylists[OWN_GROUP] = [inline([DNS_CHECK_NAME]), RULES_DENY_PATH];
    // The domains Dymo flagged, one file per category on the engine's own
    // volume, written by Polaris and loaded again when it changes. They block
    // for every device, like the operator's own names.
    const reputation = dnsReputationOn(settings.reputation).map((category) => {
        denylists[reputationList(category)] = [reputationListPath(category)];
        return reputationList(category);
    });

    // Allowed hours that cover the whole week leave a list blocking nobody.
    const never = neverBlocking(settings.schedules);
    const groups = [
        ...DNS_CATEGORIES.filter((category) => denylists[category]),
        ...servicesOf(settings.services, settings.serviceCategories),
        ...reputation,
        OWN_GROUP
    ].filter((list) => !never.has(list));
    const clientGroupsBlock: Record<string, string[]> = { default: groups };
    const hours: DnsSchedule[] = [...settings.schedules];
    // A device in a group blocks that group's categories (of the ones that
    // have a list) and the operator's own names, which hold the check name.
    // A device named by two groups takes the first.
    const networkRules: [readonly string[], string[]][] = [];
    settings.clientGroups.forEach((group, index) => {
        const own = new Set((group.schedules ?? []).flatMap((item) => item.lists));
        const open = neverBlocking(group.schedules ?? []);
        // The engine's hours belong to a list, so a list with hours of this
        // group's own is a copy of it, under the group's number.
        const copy = (list: string) => `${list}--${index + 1}`;
        const blocks = [
            ...DNS_CATEGORIES.filter(
                (category) => denylists[category] && group.categories.includes(category)
            ),
            ...servicesOf(group.services ?? [], group.serviceCategories),
            ...reputation,
            OWN_GROUP
        ].flatMap((list) => {
            if (list === OWN_GROUP || reputation.includes(list)) return [list];
            if (!own.has(list)) return never.has(list) ? [] : [list];
            if (open.has(list)) return [];
            denylists[copy(list)] = denylists[list]!;
            return [copy(list)];
        });
        for (const item of group.schedules ?? [])
            hours.push({ ...item, lists: item.lists.map(copy) });
        for (const client of group.clients) clientGroupsBlock[client] ??= blocks;
        if (group.networks) networkRules.push([group.networks, blocks]);
    });
    // After every device entry, so a range typed into a device group is kept.
    for (const [networks, blocks] of networkRules)
        for (const network of networks)
            for (const key of networkKeys(network, settings)) clientGroupsBlock[key] ??= blocks;
    // The engine checks a name against the allow lists of every group a client
    // blocks with before any deny list, so one copy, in the group that always
    // has a deny list, covers them all.
    // Always named, even with no rule in it, so the first allowed name is a
    // file written and not a configuration changed.
    const allowlists = { [OWN_GROUP]: [RULES_ALLOW_PATH] };

    // Never the operator's own group: it holds the name the status check asks for.
    const scheduled = engineSchedules(
        hours,
        settings.timeZone,
        new Set(
            Object.keys(denylists).filter(
                (group) => group !== OWN_GROUP && !reputation.includes(group)
            )
        ),
        now
    );

    const { servers, bootstrap } = upstreamsOf(settings);
    const aliased = new Set(settings.aliases.map((alias) => alias.name));
    const recorded = new Set(settings.records.map((record) => record.name));
    // A name the operator answers themselves keeps their answer.
    const safe = safeSearchAliases(settings).filter(
        (alias) => !aliased.has(alias.name) && !recorded.has(alias.name)
    );
    const zoned = [...settings.aliases, ...safe];
    const mapping = new Map<string, string[]>();
    for (const record of settings.records) {
        // The engine lets a zone entry replace a mapped one of the same name,
        // so a name that is an alias is written only as the alias.
        if (aliased.has(record.name)) continue;
        const addresses = mapping.get(record.name) ?? [];
        if (!addresses.includes(record.address)) addresses.push(record.address);
        mapping.set(record.name, addresses);
    }
    // The encrypted DNS name answers with this server, for the devices that ask
    // it: a device in strict mode looks the name up before it connects.
    if (dot && !aliased.has(dot.hostname)) mapping.set(dot.hostname, [dot.address]);

    return {
        upstreams: {
            groups: { default: servers },
            strategy: "parallel_best",
            timeout: "2s",
            // Answer at once and reach the resolvers in the background, so a
            // resolver that is slow to come up does not keep the network nameless.
            init: { strategy: "fast" }
        },
        ...(bootstrap.length > 0 ? { bootstrapDns: bootstrap.map((ip) => `tcp+udp:${ip}`) } : {}),
        blocking: {
            denylists,
            allowlists,
            clientGroupsBlock,
            ...(scheduled ?? {}),
            blockType: settings.engine.blockReply,
            blockTTL: "1m",
            loading: {
                refreshPeriod: `${settings.refreshHours}h`,
                // Serve names while the lists download, rather than holding
                // every device's lookups until the slowest list arrives.
                strategy: "fast",
                downloads: { timeout: "60s", attempts: 3, cooldown: "2s" },
                maxErrorsPerSource: -1
            }
        },
        ...(mapping.size > 0 || zoned.length > 0
            ? {
                  customDNS: {
                      customTTL: "5m",
                      ...(mapping.size > 0
                          ? {
                                mapping: Object.fromEntries(
                                    [...mapping].map(([name, addresses]) => [
                                        name,
                                        addresses.join(",")
                                    ])
                                )
                            }
                          : {}),
                      // Aliases (CNAME) can only be written as a zone file; every
                      // name is absolute, so no origin is needed.
                      ...(zoned.length > 0 ? { zone: zoneOf(zoned) } : {})
                  }
              }
            : {}),
        ...(settings.forwards.length > 0 ? { conditional: { mapping: forwardsOf(settings) } } : {}),
        ...(settings.namesFrom || settings.devices.length > 0
            ? { clientLookup: clientLookupOf(settings) }
            : {}),
        // Read on the container's loopback only (the HTTP port is never
        // published): how many names each category's lists hold, and when they
        // were last loaded.
        prometheus: { enable: true, path: "/metrics" },
        caching: {
            prefetching: settings.engine.prefetch,
            ...(settings.engine.cacheMinMinutes > 0
                ? { minTime: `${settings.engine.cacheMinMinutes}m` }
                : {}),
            ...(settings.engine.cacheMaxMinutes > 0
                ? { maxTime: `${settings.engine.cacheMaxMinutes}m` }
                : {})
        },
        ...(settings.engine.dropTypes.length > 0
            ? { filtering: { queryTypes: [...settings.engine.dropTypes] } }
            : {}),
        ...(settings.engine.fqdnOnly ? { fqdnOnly: { enable: true } } : {}),
        ...(settings.engine.dnssec ? { dnssec: { validate: true } } : {}),
        ports: { dns: 53, http: DNS_ENGINE_HTTP_PORT, ...(dot ? { tls: DOT_PORT } : {}) },
        ...(dot ? { certFile: dot.certFile, keyFile: dot.keyFile } : {}),
        // One file a day on the engine's own volume, read back by the screen;
        // a day more than asked, so the oldest day is still whole.
        queryLog: { type: "csv", target: QUERY_LOG_DIR, logRetentionDays: settings.logDays + 1 },
        log: { level: "info", format: "text", timestamp: true, privacy: false }
    };
}

/** Each forwarded domain and the servers it goes to, in the order typed. */
function forwardsOf(settings: DnsSettings): Record<string, string> {
    const mapping = new Map<string, string[]>();
    for (const forward of settings.forwards) {
        const servers = mapping.get(forward.domain) ?? [];
        if (!servers.includes(forward.server)) servers.push(forward.server);
        mapping.set(forward.domain, servers);
    }
    return Object.fromEntries([...mapping].map(([domain, servers]) => [domain, servers.join(",")]));
}

/** Where device names come from: the ones typed here, then the router. */
function clientLookupOf(settings: DnsSettings): Record<string, unknown> {
    const clients = new Map<string, string[]>();
    for (const device of settings.devices) {
        const addresses = clients.get(device.name) ?? [];
        if (!addresses.includes(device.address)) addresses.push(device.address);
        clients.set(device.name, addresses);
    }
    return {
        ...(settings.namesFrom ? { upstream: settings.namesFrom, singleNameOrder: [1] } : {}),
        ...(clients.size > 0 ? { clients: Object.fromEntries(clients) } : {})
    };
}

/** The aliases as zone-file lines, one CNAME each. Exported for tests. */
export function aliasZone(settings: DnsSettings): string {
    return zoneOf(settings.aliases);
}

function zoneOf(aliases: readonly { name: string; target: string }[]): string {
    return inline(aliases.map((alias) => `${alias.name}. 300 IN CNAME ${alias.target}.`));
}

/** The configuration file's text. */
export function renderBlockyConfig(
    settings: DnsSettings,
    now?: Date,
    tls: EngineTls | null = null
): string {
    return `${JSON.stringify(blockyConfig(settings, now, tls), null, 1)}\n`;
}

/** The configuration as the one environment value the image reads. */
export function encodeBlockyConfig(
    settings: DnsSettings,
    now?: Date,
    tls: EngineTls | null = null
): string {
    return Buffer.from(renderBlockyConfig(settings, now, tls), "utf8").toString("base64");
}
