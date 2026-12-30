/**
 * Who may read a page, and how it looks. Pure, and shared by the forms and the
 * server.
 */

import { z } from "zod";

export const ACCESS_MODES = ["public", "password", "allowlist", "signin"] as const;
export type AccessMode = (typeof ACCESS_MODES)[number];

/** An IPv4 address as a number, or null. */
function ipv4(value: string): number | null {
    const parts = value.split(".");
    if (parts.length !== 4) return null;
    let out = 0;
    for (const part of parts) {
        if (!/^\d{1,3}$/.test(part) || Number(part) > 255) return null;
        out = out * 256 + Number(part);
    }
    return out;
}

/** An allow-list line: an address, `@domain`, an IP, or an IPv4 range. */
export function isAllowEntry(entry: string): boolean {
    if (entry.startsWith("@")) return /^@[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(entry);
    if (entry.includes("@")) return z.string().email().safeParse(entry).success;
    const [address, bits] = entry.split("/");
    if (bits !== undefined) {
        return ipv4(address!) !== null && /^\d{1,2}$/.test(bits) && Number(bits) <= 32;
    }
    return ipv4(entry) !== null || (/^[0-9a-f:]+$/.test(entry) && entry.includes(":"));
}

/** Lines, commas or spaces as typed, one entry each. */
export function normalizeAllowList(value: string): string[] {
    return [...new Set(value.toLowerCase().split(/[\s,;]+/))].filter(Boolean);
}

export function emailAllowed(list: readonly string[], email: string): boolean {
    const address = email.trim().toLowerCase();
    const domain = address.slice(address.lastIndexOf("@"));
    return list.some((entry) => entry === address || entry === domain);
}

export function ipAllowed(list: readonly string[], ip: string): boolean {
    const address = ip.toLowerCase().replace(/^::ffff:/, "");
    const number = ipv4(address);
    return list.some((entry) => {
        const [base, bits] = entry.split("/");
        if (bits === undefined) return entry === address;
        const from = ipv4(base!);
        if (from === null || number === null) return false;
        const size = 2 ** (32 - Number(bits));
        return Math.floor(number / size) === Math.floor(from / size);
    });
}

export const accessInput = z
    .object({
        id: z.string().uuid(),
        access: z.enum(ACCESS_MODES),
        // Empty keeps the one already set.
        password: z.string().max(200).default(""),
        allowList: z.array(z.string().max(254).refine(isAllowEntry)).max(200).default([])
    })
    .refine((value) => value.password === "" || value.password.length >= 8, {
        path: ["password"],
        message: "short"
    })
    .refine((value) => value.access !== "allowlist" || value.allowList.length > 0, {
        path: ["allowList"],
        message: "empty"
    });

export const THEMES = ["", "light", "dark"] as const;
export const PAGE_LOCALES = ["", "en-US", "es-ES"] as const;

/** A logo kept with the page, so it is served with no other host involved. */
export const LOGO_PATTERN = /^data:image\/(png|jpeg|webp|x-icon);base64,[a-z0-9+/=]+$/i;
export const LOGO_MAX = 280_000;

function isTimeZone(value: string): boolean {
    try {
        new Intl.DateTimeFormat("en-US", { timeZone: value });
        return true;
    } catch {
        return false;
    }
}

const image = z
    .string()
    .max(LOGO_MAX)
    .refine((value) => value === "" || LOGO_PATTERN.test(value));

export const brandingInput = z.object({
    id: z.string().uuid(),
    logo: image.default(""),
    favicon: image.default(""),
    accentColor: z
        .string()
        .trim()
        .toLowerCase()
        .regex(/^(#[0-9a-f]{6})?$/)
        .default(""),
    theme: z.enum(THEMES).default(""),
    locale: z.enum(PAGE_LOCALES).default(""),
    timezone: z
        .string()
        .trim()
        .max(64)
        .refine((value) => value === "" || isTimeZone(value))
        .default(""),
    // `<` never occurs in a style sheet and is what would close its element.
    customCss: z
        .string()
        .max(20_000)
        .refine((value) => !value.includes("<"))
        .default(""),
    headerText: z.string().trim().max(2000).default(""),
    footerText: z.string().trim().max(2000).default("")
});
export type BrandingInput = z.infer<typeof brandingInput>;

/** `#rrggbb` as the `H S% L%` triplet the theme's tokens are written in. */
export function hslTriplet(hex: string): string | null {
    const match = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
    if (!match) return null;
    const [r, g, b] = match.slice(1).map((part) => parseInt(part, 16) / 255) as [
        number,
        number,
        number
    ];
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const light = (max + min) / 2;
    const range = max - min;
    const saturation = range === 0 ? 0 : range / (1 - Math.abs(2 * light - 1));
    let hue = 0;
    if (range !== 0) {
        if (max === r) hue = ((g - b) / range + 6) % 6;
        else if (max === g) hue = (b - r) / range + 2;
        else hue = (r - g) / range + 4;
    }
    return `${Math.round(hue * 60)} ${Math.round(saturation * 100)}% ${Math.round(light * 100)}%`;
}
