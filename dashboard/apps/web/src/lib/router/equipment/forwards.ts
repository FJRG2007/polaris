/**
 * Ports open from the internet on a RouterOS router: one dst-nat rule per forward
 * and line, and the hairpin pair that lets devices inside reach the same service
 * through the router's public address. The forward itself is the Linux router's
 * (`forwardSchema`, one dialog for both); a RouterOS one adds a port range and the
 * line it listens on. Pure.
 */

import { z } from "zod";
import { forwardSchema } from "../plan";
import type { OwnedRecord } from "./reconcile";
import { PRIVATE_RANGES } from "./clients/shapes";

export const MAX_ROS_FORWARDS = 64;

const ID = z.string().regex(/^[a-z0-9]{1,12}$/);
const PORT = z.number().int().min(1).max(65535);

export const rosForwardSchema = forwardSchema
    .extend({
        id: ID,
        /** The line it listens on: null is every line. */
        wan: ID.nullable().default(null),
        /** The last port of a range that starts at `port`; null is the one port. */
        portEnd: PORT.nullable().default(null)
    })
    .superRefine((forward, context) => {
        if (forward.portEnd === null) return;
        if (forward.portEnd <= forward.port)
            context.addIssue({ code: "custom", message: "badRange", path: ["portEnd"] });
        else if (forward.toPort + (forward.portEnd - forward.port) > 65535)
            context.addIssue({ code: "custom", message: "badRange", path: ["toPort"] });
    });
export type RosForward = z.infer<typeof rosForwardSchema>;

/** The shape of a forward still being typed: every field there, none of it judged. */
export const rosForwardDraftSchema = z.object({
    id: z.string(),
    wan: z.string().nullable().default(null),
    protocol: z.enum(["tcp", "udp"]),
    port: z.number(),
    portEnd: z.number().nullable().default(null),
    address: z.string(),
    toPort: z.number()
});

/** The external ports as a rule writes them: `443` or `8000-8010`. */
export function externalPorts(forward: Pick<RosForward, "port" | "portEnd">): string {
    return forward.portEnd === null ? String(forward.port) : `${forward.port}-${forward.portEnd}`;
}

/** The internal ports, as many as the external ones. */
export function internalPorts(forward: Pick<RosForward, "port" | "portEnd" | "toPort">): string {
    return forward.portEnd === null
        ? String(forward.toPort)
        : `${forward.toPort}-${forward.toPort + (forward.portEnd - forward.port)}`;
}

function spanOf(forward: Pick<RosForward, "port" | "portEnd">): [number, number] {
    return [forward.port, forward.portEnd ?? forward.port];
}

/** Whether two forwards claim the same external port on the same line. */
export function forwardsClash(a: RosForward, b: RosForward): boolean {
    if (a.protocol !== b.protocol) return false;
    if (a.wan !== null && b.wan !== null && a.wan !== b.wan) return false;
    const [aFirst, aLast] = spanOf(a);
    const [bFirst, bLast] = spanOf(b);
    return aFirst <= bLast && bFirst <= aLast;
}

/** The private ranges whose traffic to a forwarded service is masqueraded (hairpin). */
const HAIRPIN_LIST = "polaris-hairpin";

/** The line a forward listens on, as the records name it. */
interface ForwardLine {
    readonly id: string;
    /** The interface a packet from the internet arrives on. */
    readonly device: string;
}

/**
 * The records for `forwards`. With `hairpin`, devices inside reach a service through any
 * public address the router holds at the time, so a line whose address changes keeps it.
 */
export function forwardRecords(
    forwards: readonly RosForward[],
    lines: readonly ForwardLine[],
    hairpin: boolean
): OwnedRecord[] {
    const owned: OwnedRecord[] = [];
    const nat = "/ip/firewall/nat";
    for (const forward of forwards) {
        const sources =
            forward.wan === null ? lines : lines.filter((one) => one.id === forward.wan);
        const match = {
            chain: "dstnat",
            action: "dst-nat",
            protocol: forward.protocol,
            "dst-port": externalPorts(forward),
            "to-addresses": forward.address,
            "to-ports": internalPorts(forward)
        };
        for (const line of sources) {
            owned.push({
                menu: nat,
                key: `fwd:${forward.id}:${line.id}`,
                fields: { ...match, "in-interface": line.device }
            });
        }
        if (hairpin && sources.length > 0)
            owned.push(
                {
                    menu: nat,
                    key: `fwd:${forward.id}:hairpin`,
                    fields: {
                        ...match,
                        "src-address-list": HAIRPIN_LIST,
                        "dst-address-type": "local",
                        "dst-address-list": `!${HAIRPIN_LIST}`
                    }
                },
                {
                    menu: nat,
                    key: `fwd:${forward.id}:hairpin-src`,
                    fields: {
                        chain: "srcnat",
                        action: "masquerade",
                        protocol: forward.protocol,
                        "src-address-list": HAIRPIN_LIST,
                        "connection-nat-state": "dstnat",
                        "dst-address": forward.address,
                        "dst-port": internalPorts(forward)
                    }
                }
            );
    }
    if (hairpin && forwards.length > 0)
        for (const range of PRIVATE_RANGES)
            owned.push({
                menu: "/ip/firewall/address-list",
                key: `wan:hairpin:${range}`,
                fields: { list: HAIRPIN_LIST, address: range }
            });
    return owned;
}
