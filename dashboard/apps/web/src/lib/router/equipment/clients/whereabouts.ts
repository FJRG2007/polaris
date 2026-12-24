/**
 * Where one machine is on the routers' networks, by hardware address first and
 * address second: what another screen links to. Read from the clients the router
 * list already holds, and a router that does not answer in time is left out.
 *
 * Server-only.
 */

import { z } from "zod";
import { storedEquipment } from "../service";
import { macOf, holdsAddress, type Client } from "./merge";
import { labelOf } from "./label";
import { readClients } from "./service";
import { withinWait } from "./table";

export const whereaboutsSchema = z
    .object({
        mac: z
            .string()
            .max(32)
            .transform((value) => macOf(value) ?? "")
            .default(""),
        ip: z.string().trim().max(64).default("")
    })
    .refine((one) => one.mac !== "" || one.ip !== "");

export interface Whereabouts {
    readonly name: string;
    readonly port: string | null;
    readonly vlan: number | null;
    readonly href: string;
}

export function whereaboutsOf(
    routerId: string,
    clients: readonly Client[],
    asked: { mac: string; ip: string }
): Whereabouts | null {
    const found =
        clients.find((one) => one.mac === asked.mac) ??
        // A hardware address that is known and elsewhere means the IP was handed on.
        (asked.mac === ""
            ? clients.find((one) => one.online && holdsAddress(one, asked.ip))
            : null);
    if (!found || found.line) return null;
    const path = found.path;
    return {
        name: found.customName || found.hostName || labelOf(found),
        port: path?.kind === "wired" ? path.port || null : path?.kind === "wifi" ? path.ssid : null,
        vlan: path?.kind === "wired" ? path.vlan : (found.network?.vlan ?? null),
        href: `/router/clients?router=${encodeURIComponent(routerId)}&client=${encodeURIComponent(found.mac)}`
    };
}

export async function findOnNetwork(input: unknown): Promise<Whereabouts | null> {
    const asked = whereaboutsSchema.parse(input);
    const routers = (await storedEquipment()).filter((one) => one.kind === "routeros");
    const found = await Promise.all(
        routers.map(async (router) => {
            const held = await withinWait(readClients(router.id));
            return held ? whereaboutsOf(router.id, held.clients, asked) : null;
        })
    );
    return found.find((one) => one !== null) ?? null;
}
