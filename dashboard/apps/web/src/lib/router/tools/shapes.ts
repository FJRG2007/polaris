/**
 * What an operator may ask a router's tools to do, and the bounds each ask
 * lives in. Zod only, nothing server-side, so the Tools screen checks what it
 * sends with the schema the server checks it against. The router ends any
 * request at 60 seconds and Polaris' transport at 15, so every run is bounded
 * here to finish well inside that.
 */

import { z } from "zod";

/** Probes one ping sends. At the router's default of one a second, ten is under twelve seconds. */
export const PING_COUNT = { min: 1, max: 10, fallback: 4 } as const;
export const TRACE_COUNT = { min: 1, max: 3, fallback: 1 } as const;
export const TRACE_HOPS = { min: 1, max: 30, fallback: 12 } as const;
/** Milliseconds a traceroute waits for one probe. */
export const TRACE_TIMEOUT_MS = { min: 200, max: 1000, fallback: 1000 } as const;
/** The most time a traceroute may take in the worst case, hops x probes x timeout. */
export const TRACE_BUDGET_MS = 14_000;
/** The most hops a traceroute with these probes and this wait can ask for inside the budget. */
export function traceHopsLimit(count: number, timeoutMs: number): number {
    const fits = Math.floor(TRACE_BUDGET_MS / (count * timeoutMs));
    return Math.max(TRACE_HOPS.min, Math.min(TRACE_HOPS.max, fits));
}
export const TORCH_SECONDS = { min: 1, max: 10, fallback: 5 } as const;

const HOST_LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/i;
const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const IPV6 = /^(?=.*:.*:)[0-9a-f:]{2,39}$/i;

export function isAddress(value: string): boolean {
    const found = IPV4.exec(value);
    if (found) return found.slice(1).every((octet) => Number(octet) <= 255);
    return IPV6.test(value);
}

/** An IPv4 or IPv6 address, or a host name: what a router can be asked to reach. */
export function isTarget(value: string): boolean {
    if (value.length < 1 || value.length > 253) return false;
    if (isAddress(value)) return true;
    // A dotted run of digits that is not a valid address is a typo, not a name.
    if (/^[\d.]+$/.test(value)) return false;
    const labels = value.replace(/\.$/, "").split(".");
    return labels.every((label) => HOST_LABEL.test(label));
}

const target = z.string().trim().refine(isTarget, "badTarget");

/** A router interface name as RouterOS allows one: no quotes, slashes or control characters. */
const INTERFACE_NAME = /^[\w.:@+ -]{1,32}$/;
export const interfaceName = z.string().trim().regex(INTERFACE_NAME, "badInterface");

/** Where a probe leaves from: the router's own choice, one of its interfaces, or one of its addresses. */
const source = z
    .discriminatedUnion("kind", [
        z.object({ kind: z.literal("auto") }),
        z.object({ kind: z.literal("interface"), name: interfaceName }),
        z.object({
            kind: z.literal("address"),
            address: z
                .string()
                .trim()
                .refine((one) => isAddress(one), "badSource")
        })
    ])
    .default({ kind: "auto" });
export type ProbeSource = z.infer<typeof source>;

const routerId = z.string().uuid();

export const pingSchema = z.object({
    routerId,
    target,
    count: z.number().int().min(PING_COUNT.min, "badCount").max(PING_COUNT.max, "badCount"),
    source
});
export type PingRequest = z.infer<typeof pingSchema>;

export const tracerouteSchema = z
    .object({
        routerId,
        target,
        count: z
            .number()
            .int()
            .min(TRACE_COUNT.min, "badCount")
            .max(TRACE_COUNT.max, "badCount"),
        maxHops: z
            .number()
            .int()
            .min(TRACE_HOPS.min, "badHops")
            .max(TRACE_HOPS.max, "badHops"),
        timeoutMs: z
            .number()
            .int()
            .min(TRACE_TIMEOUT_MS.min, "badTimeout")
            .max(TRACE_TIMEOUT_MS.max, "badTimeout"),
        source
    })
    .refine((one) => one.count * one.maxHops * one.timeoutMs <= TRACE_BUDGET_MS, "tooLong");
export type TracerouteRequest = z.infer<typeof tracerouteSchema>;

export const torchSchema = z.object({
    routerId,
    interface: interfaceName,
    seconds: z.number().int().min(TORCH_SECONDS.min).max(TORCH_SECONDS.max, "badSeconds")
});
export type TorchRequest = z.infer<typeof torchSchema>;

export const trafficSchema = z.object({
    routerId,
    interfaces: z.array(interfaceName).min(1).max(16)
});
export type TrafficRequest = z.infer<typeof trafficSchema>;

/** A MAC address in any common case or separator, held as `AA:BB:CC:DD:EE:FF`. */
export function normalizeMac(value: string): string | null {
    const digits = value.trim().replace(/[:\-.]/g, "").toUpperCase();
    if (!/^[0-9A-F]{12}$/.test(digits)) return null;
    return digits.match(/../g)!.join(":");
}

export const wakeSchema = z.object({
    routerId,
    mac: z
        .string()
        .transform((one) => normalizeMac(one) ?? "")
        .refine((one) => one !== "", "badMac"),
    interface: interfaceName
});
export type WakeRequest = z.infer<typeof wakeSchema>;

export const routerSchema = z.object({ routerId });
