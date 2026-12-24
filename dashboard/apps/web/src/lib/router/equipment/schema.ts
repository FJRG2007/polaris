/**
 * The network equipment the Router app manages besides a Linux machine: a
 * RouterOS router and the UniFi controller behind the access points. What the
 * form sends and what is kept, normalized and validated with one schema on both
 * sides. Pure.
 */

import { z } from "zod";
import { isPrivateIp } from "@polaris/core";
import { providerOf } from "./providers";

export const EQUIPMENT_KINDS = ["routeros", "unifi"] as const;
export type EquipmentKind = (typeof EQUIPMENT_KINDS)[number];

export const SCHEMES = ["https", "http"] as const;
export type Scheme = (typeof SCHEMES)[number];

/** Bound on one stored list, sized for a campus of routers, switches and controllers; memory is the real limit. */
export const MAX_EQUIPMENT = 4096;

/** A DNS name or an IP literal, nothing that could carry a path or a port. */
const HOSTNAME =
    /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/;
/** A colon-separated SHA-256, the shape Node reports as `fingerprint256`. */
const FINGERPRINT = /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/;
const NO_CONTROL = /^[^\p{Cc}]*$/u;
/** A UniFi site's short name: `default` on a fresh controller. */
const SITE = /^[A-Za-z0-9_-]{1,64}$/;

/** What every text field goes through before it is checked. */
export function normalizeHost(value: string): string {
    return value
        .trim()
        .toLowerCase()
        .replace(/^https?:\/\//, "")
        .replace(/\/.*$/, "")
        .replace(/^\[(.*)\]$/, "$1");
}

export function normalizeFingerprint(value: string): string {
    const hex = value.replace(/[^0-9a-fA-F]/g, "").toUpperCase();
    return hex.match(/.{1,2}/g)?.join(":") ?? "";
}

const IPV4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;

/** 4, 6 or 0, as `node:net`'s `isIP`, without Node: the form runs this too. */
export function ipVersion(value: string): 0 | 4 | 6 {
    if (IPV4.test(value)) return 4;
    if (!value.includes(":") || !/^[0-9a-f:.]+$/i.test(value)) return 0;
    try {
        new URL(`http://[${value}]/`);
        return 6;
    } catch {
        return 0;
    }
}

function isHost(value: string): boolean {
    return ipVersion(value) !== 0 || HOSTNAME.test(value);
}

/** Plain HTTP only reaches a router on a private address: Basic auth travels in it. */
export function plainAllowed(host: string): boolean {
    return ipVersion(host) !== 0 && isPrivateIp(host);
}

/** The port each kind answers on when none is given (its row in `providers.ts`). */
export function defaultPort(kind: EquipmentKind, scheme: Scheme): number {
    return providerOf(kind).ports[scheme];
}

const host = z
    .string()
    .transform(normalizeHost)
    .refine((value) => value !== "", "required")
    .refine(isHost, "badHost");
const secretText = z.string().max(256, "tooLong").regex(NO_CONTROL, "badText");

export const equipmentInputSchema = z
    .object({
        kind: z.enum(EQUIPMENT_KINDS),
        name: z.string().trim().min(1, "required").max(64, "tooLong").regex(NO_CONTROL, "badText"),
        host,
        port: z.number().int("badPort").min(1, "badPort").max(65535, "badPort").nullable(),
        scheme: z.enum(SCHEMES),
        username: z
            .string()
            .trim()
            .min(1, "required")
            .max(64, "tooLong")
            .regex(NO_CONTROL, "badText"),
        password: secretText,
        site: z
            .string()
            .trim()
            .transform((value) => value || "default")
            .refine((value) => SITE.test(value), "badSite"),
        /** The certificate the operator saw and accepted, for HTTPS. */
        fingerprint: z
            .string()
            .transform(normalizeFingerprint)
            .refine((value) => value === "" || FINGERPRINT.test(value), "badFingerprint")
            .nullable()
    })
    .refine((value) => value.scheme === "https" || plainAllowed(value.host), {
        message: "plainPublic",
        path: ["scheme"]
    })
    // RouterOS ships its admin account with no password; a controller always has one.
    .refine((value) => value.kind === "routeros" || value.password !== "", {
        message: "required",
        path: ["password"]
    });
export type EquipmentInput = z.input<typeof equipmentInputSchema>;

/** A piece of equipment as kept. The password is sealed; never sent to a browser. */
export const storedEquipmentSchema = z.object({
    id: z.string().uuid(),
    kind: z.enum(EQUIPMENT_KINDS),
    name: z.string(),
    host: z.string().refine(isHost),
    port: z.number().int().min(1).max(65535),
    scheme: z.enum(SCHEMES),
    username: z.string(),
    sealedPassword: z.string(),
    site: z.string().regex(SITE),
    fingerprint: z.string().regex(FINGERPRINT).nullable(),
    /** For a UniFi controller: a console that runs UniFi OS rather than the bare application. */
    unifiOs: z.boolean().default(false),
    /** For a UniFi controller: the one Polaris runs in a container of its own. */
    managed: z.boolean().default(false),
    addedAt: z.string()
});
export type StoredEquipment = z.infer<typeof storedEquipmentSchema>;

/** What the screen is given about a piece of equipment: everything but the password. */
export type EquipmentSummary = Omit<StoredEquipment, "sealedPassword">;

export function summaryOf(stored: StoredEquipment): EquipmentSummary {
    const { sealedPassword: _sealed, ...rest } = stored;
    return rest;
}

/** The address every request starts from. IPv6 literals are bracketed. */
export function baseUrl(target: { scheme: Scheme; host: string; port: number }): string {
    const host = ipVersion(target.host) === 6 ? `[${target.host}]` : target.host;
    return `${target.scheme}://${host}:${target.port}`;
}
