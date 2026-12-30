/**
 * The firewall as tools an assistant can call: what it turned away, what one address
 * did, and blocking or letting back in an address.
 *
 * Whoever holds `system.manage` reads and changes the firewall's screens, and nothing
 * less reaches it from here. Blocking is one address at a time, for a while unless
 * asked otherwise, and never one that would shut out this network, an address on the
 * trusted list, or the person asking: those are decisions to take on the screen.
 */

import { z } from "zod";
import { fenced } from "../fenced";
import * as core from "@polaris/core";
import * as intel from "@/lib/waf-intel-service";
import * as addresses from "@/lib/waf-address-service";
import { currentWafAnomalies } from "@/lib/waf-anomaly-service";
import { wafAddressActivity, wafTraffic } from "@/lib/waf-analytics-service";
import { McpRefusal, defineMcpTool, type McpCaller, type McpTool } from "../protocol";

function operator(caller: McpCaller): string {
    if (caller.projectId)
        throw new McpRefusal("This key is held to one deploy project; the firewall is the whole instance's.");
    return caller.userId;
}

const hoursField = z
    .number()
    .int()
    .min(1)
    .max(168)
    .default(24)
    .describe("How many hours back to look, up to a week.");

const addressField = z
    .string()
    .trim()
    .max(64)
    .refine(core.isIpAddress, "Give one IPv4 or IPv6 address")
    .describe("One IPv4 or IPv6 address.");

const top = (rows: readonly core.WafTopEntry[], count = 10) =>
    rows
        .slice(0, count)
        .map((row) => `  ${row.value}: ${row.count}`)
        .join("\n") || "  nothing";

const until = (date: Date | null) => (date ? `until ${date.toISOString()}` : "until lifted by hand");

const overviewInput = z.object({ hours: hoursField });

const overviewTool: McpTool<z.infer<typeof overviewInput>> = {
    name: "firewall_overview",
    // i18n-ignore shown by the calling client, which has no locale to ask for
    title: "Read what the firewall did",
    description:
        // i18n-ignore read by the calling model, not shown to a person
        "What reached this server's edge over the last hours and what the firewall turned away: how many requests, the busiest addresses and paths, the addresses blocked now and why, and anything unusual it noticed.",
    input: overviewInput,
    category: "account",
    scope: "system.manage",
    readOnly: true,
    textIsComplete: true,
    async run(input, caller) {
        operator(caller);
        const [traffic, bans, anomalies] = await Promise.all([
            wafTraffic(input.hours),
            intel.listWafBans(50),
            currentWafAnomalies()
        ]);
        const blocked = bans.map(
            (ban) => `  ${ban.ip}: ${ban.reason} (${ban.source}), ${until(ban.until)}${ban.note ? ` - ${ban.note}` : ""}`
        );
        const odd = anomalies
            .slice(0, 20)
            .map((one) => `  ${one.ip} on ${one.route}: ${one.detail} (${one.severity})`);
        return {
            text: [
                `Last ${input.hours} h: ${traffic.total} requests, ${traffic.blocked} turned away${traffic.blockedRate === null ? "" : ` (${traffic.blockedRate} %)`}.`,
                fenced(
                    [
                        `Busiest addresses:\n${top(traffic.topAddresses)}`,
                        `Busiest paths:\n${top(traffic.topPaths)}`,
                        `Blocked now, newest first:\n${blocked.join("\n") || "  nobody"}`,
                        `Unusual:\n${odd.join("\n") || "  nothing"}`
                    ].join("\n"),
                    "What visitors sent."
                )
            ].join("\n"),
            structured: {
                hours: input.hours,
                total: traffic.total,
                blocked: traffic.blocked,
                topAddresses: traffic.topAddresses.slice(0, 10),
                topPaths: traffic.topPaths.slice(0, 10),
                bans: bans.map((ban) => ({
                    ip: ban.ip,
                    reason: ban.reason,
                    source: ban.source,
                    until: ban.until?.toISOString() ?? null
                })),
                anomalies: anomalies.slice(0, 20)
            }
        };
    }
};

const addressInput = z.object({ address: addressField, hours: hoursField });

const addressTool: McpTool<z.infer<typeof addressInput>> = {
    name: "firewall_address",
    // i18n-ignore shown by the calling client, which has no locale to ask for
    title: "Read what an address did",
    description:
        // i18n-ignore read by the calling model, not shown to a person
        "Everything one address asked this server for over the last hours, and whether and why it is blocked. Read it before blocking an address, or to explain to somebody why they cannot get in.",
    input: addressInput,
    category: "account",
    scope: "system.manage",
    readOnly: true,
    textIsComplete: true,
    async run(input, caller) {
        operator(caller);
        const [activity, ban] = await Promise.all([
            wafAddressActivity(input.address, input.hours),
            intel.wafBanFor(input.address)
        ]);
        const over = ban?.until && ban.until <= new Date();
        const held = ban
            ? `${over ? "It was blocked" : "Blocked"} ${until(ban.until)}: ${ban.reason} (${ban.source})${ban.note ? ` - ${ban.note}` : ""}. Times blocked: ${ban.offences}.`
            : "Not blocked.";
        const requests = activity.requests
            .slice(0, 40)
            .map(
                (one) =>
                    `  ${new Date(one.at).toISOString()} ${one.method} ${one.host ?? ""}${one.path.split("?", 1)[0]} -> ${one.status}`
            );
        return {
            text: [
                `${input.address}, last ${input.hours} h: ${activity.total} requests, ${activity.blocked} turned away.`,
                fenced(
                    [
                        held,
                        `Answers:\n${top(activity.statuses)}`,
                        `Programs:\n${top(activity.agents, 5)}`,
                        `Latest requests:\n${requests.join("\n") || "  none"}`
                    ].join("\n"),
                    "What the visitor sent."
                )
            ].join("\n"),
            structured: {
                address: input.address,
                total: activity.total,
                turnedAway: activity.blocked,
                blocked: Boolean(ban) && !over,
                until: ban?.until?.toISOString() ?? null
            }
        };
    }
};

const HAZARD: Record<Exclude<addresses.BlockHazard, null>, string> = {
    trusted: "That address is on the firewall's trusted list, which is never blocked.",
    "own-network":
        "That address belongs to this server's own network: blocking it would shut out everybody behind it. It can only be blocked from the Firewall app.",
    yours: "The person asking has signed in from that address: blocking it would shut them out. It can only be blocked from the Firewall app."
};

const blockInput = z.object({
    address: addressField,
    hours: z
        .number()
        .int()
        .min(1)
        .max(24 * 365)
        .nullable()
        .default(24)
        .describe("For how long. Null is until somebody lifts it."),
    reason: z.string().trim().min(1).max(200).describe("Why, for whoever looks at it later.")
});

const blockTool: McpTool<z.infer<typeof blockInput>> = {
    name: "firewall_block",
    // i18n-ignore shown by the calling client, which has no locale to ask for
    title: "Block an address",
    description:
        // i18n-ignore read by the calling model, not shown to a person
        "Stop one address from reaching anything this server publishes, for a day unless told otherwise. Many people can share one address, so read firewall_address first. Lift it with firewall_unblock.",
    input: blockInput,
    category: "account",
    scope: "system.manage",
    readOnly: false,
    idempotent: true,
    async run(input, caller) {
        const actor = operator(caller);
        const hazard = await addresses.blockHazard(actor, input.address);
        if (hazard) throw new McpRefusal(HAZARD[hazard]);
        const ends = input.hours === null ? null : new Date(Date.now() + input.hours * 3_600_000);
        await addresses.blockAddress(actor, { ip: input.address, until: ends, note: input.reason });
        return {
            text: `${input.address} is blocked ${until(ends)}.`,
            structured: { address: input.address, until: ends?.toISOString() ?? null }
        };
    }
};

const unblockInput = z.object({ address: addressField });

const unblockTool: McpTool<z.infer<typeof unblockInput>> = {
    name: "firewall_unblock",
    // i18n-ignore shown by the calling client, which has no locale to ask for
    title: "Let an address back in",
    description:
        // i18n-ignore read by the calling model, not shown to a person
        "Lift the block on one address, here and on every server it was blocked on. It is blocked again if it does the same thing again.",
    input: unblockInput,
    category: "account",
    scope: "system.manage",
    readOnly: false,
    idempotent: true,
    async run(input, caller) {
        const actor = operator(caller);
        if (!(await intel.wafBanFor(input.address)))
            throw new McpRefusal("That address is not blocked by the firewall.");
        await addresses.liftAddress(actor, input.address);
        return {
            text: `${input.address} is no longer blocked.`,
            structured: { address: input.address }
        };
    }
};

export const FIREWALL_TOOLS: readonly McpTool<never>[] = [
    defineMcpTool(overviewTool),
    defineMcpTool(addressTool),
    defineMcpTool(blockTool),
    defineMcpTool(unblockTool)
];
