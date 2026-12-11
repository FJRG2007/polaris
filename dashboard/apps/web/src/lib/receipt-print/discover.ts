/**
 * Finding the network receipt printers on the venue's local network, so
 * nobody has to print a self-test page to read an address off it.
 *
 * A raw-print port that accepts a connection is a printer, or a print server
 * in front of one: that is how Odoo's IoT box and most POS setup screens find
 * them (a sweep of the local /24 on 9100), since cheap printers announce
 * nothing over mDNS. The sweep covers the host's LAN addresses and the
 * server's own networks, at most a few /24s, and only ever local
 * addresses (`isPrinterAddress`), so it cannot be pointed anywhere else. Each
 * printer found is asked its model (`GS I 67`) so the list can say "TM-T20II"
 * rather than an address alone.
 *
 * Server-only.
 */

import { connect } from "node:net";
import { networkInterfaces } from "node:os";
import { readPrinterModel } from "./raw-socket";
import { getHostLanIps } from "@/lib/host-address";
import * as print from "@polaris/core/receipt-print";

export const PROBE_TIMEOUT_MS = 700;
export const PROBE_CONCURRENCY = 64;
export const MAX_SUBNETS = 4;
const MAX_FOUND = 32;

export interface FoundPrinter {
    readonly address: string;
    readonly port: number;
    readonly model: string | null;
}

/** The /24 prefix ("192.168.1") of a local printer-reachable address, or null. */
export function subnetOf(address: string): string | null {
    if (!print.isPrinterAddress(address)) return null;
    return address.split(".").slice(0, 3).join(".");
}

/** The /24s to sweep: the host's LAN addresses first, then the server's own networks, then the printers already saved; deduplicated and capped. */
export function subnetsToScan(sources: readonly (string | null | undefined)[]): string[] {
    const out: string[] = [];
    for (const source of sources) {
        const subnet = source ? subnetOf(source.trim()) : null;
        if (subnet && !out.includes(subnet)) out.push(subnet);
        if (out.length === MAX_SUBNETS) break;
    }
    return out;
}

function serverAddresses(): string[] {
    return Object.values(networkInterfaces())
        .flat()
        .filter((entry): entry is NonNullable<typeof entry> => Boolean(entry) && entry!.family === "IPv4" && !entry!.internal)
        .map((entry) => entry.address);
}

/** Whether something accepts a connection on the port, within the timeout. */
export function probe(address: string, port: number, timeoutMs = PROBE_TIMEOUT_MS): Promise<boolean> {
    if (!print.isPrinterAddress(address) || !print.isPrinterPort(port)) return Promise.resolve(false);
    return new Promise((resolve) => {
        const socket = connect({ host: address, port });
        const finish = (open: boolean) => {
            clearTimeout(timer);
            socket.destroy();
            resolve(open);
        };
        const timer = setTimeout(() => finish(false), timeoutMs);
        socket.once("connect", () => finish(true));
        socket.once("error", () => finish(false));
    });
}

/** Runs `task` over `items`, at most `limit` at once. */
async function pool<T, R>(items: readonly T[], limit: number, task: (item: T) => Promise<R>): Promise<R[]> {
    const results: R[] = new Array(items.length);
    let next = 0;
    const worker = async () => {
        while (next < items.length) {
            const index = next++;
            results[index] = await task(items[index]!);
        }
    };
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
    return results;
}

export interface DiscoverDeps {
    readonly probe: (address: string, port: number) => Promise<boolean>;
    readonly model: (address: string, port: number) => Promise<string | null>;
}

/** Sweeps the given /24s on port 9100 and names what answered. */
export async function sweep(subnets: readonly string[], deps: DiscoverDeps = { probe, model: readPrinterModel }): Promise<FoundPrinter[]> {
    const port = print.DEFAULT_RAW_PORT;
    const candidates = subnets.flatMap((subnet) => Array.from({ length: 254 }, (_, index) => `${subnet}.${index + 1}`));
    const open = await pool(candidates, PROBE_CONCURRENCY, (address) => deps.probe(address, port));
    const found = candidates.filter((_, index) => open[index]).slice(0, MAX_FOUND);
    const models = await pool(found, 8, (address) => deps.model(address, port).catch(() => null));
    return found.map((address, index) => ({ address, port, model: models[index] ?? null }));
}

/** Network printers on the venue's local network, with their model when they say it. */
export async function discoverPrinters(known: readonly string[] = []): Promise<FoundPrinter[]> {
    const lan = await getHostLanIps().catch(() => [] as string[]);
    return sweep(subnetsToScan([...lan, ...serverAddresses(), ...known]));
}
