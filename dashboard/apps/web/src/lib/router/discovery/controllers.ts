/**
 * Telling a UniFi controller from anything else that answers HTTPS, from what
 * it says before anyone signs in: the Network Application's `/status`
 * (`{"meta":{"rc":"ok","server_version":"..."}}`) on 8443, and a UniFi OS
 * console's `/api/system` (`hardware.shortname`, `name`) on 443. Pure.
 *
 * A console is not always a controller: a UNAS or a UNVR answers `/api/system`
 * like a Cloud Gateway does, but runs no Network application and cannot adopt
 * an access point. Whether it runs one is read from the same `/status`,
 * through the console's `/proxy/network/`; a console without it answers its
 * own web page there instead.
 */

import { z } from "zod";

export const APPLICATION_PORT = 8443;
export const CONSOLE_PORT = 443;

export type ControllerKind = "console" | "application";

export interface FoundController {
    readonly address: string;
    readonly port: number;
    readonly kind: ControllerKind;
    /** What it calls itself, when it said: a console's name, else its hardware. */
    readonly name: string | null;
    readonly version: string | null;
    /** Whether it runs the Network application, the part that adopts access points. */
    readonly network: boolean;
}

const SAFE = /^[\p{L}\p{N} ._()+-]{1,64}$/u;
const clean = (value: string | undefined): string | null =>
    value !== undefined && SAFE.test(value.trim()) ? value.trim() : null;

const statusSchema = z.object({
    meta: z.object({ rc: z.literal("ok"), server_version: z.string().min(1).max(64) })
});

/** The Network Application's version from its `/status`, or null if this is not one. */
export function readApplicationStatus(text: string): { version: string | null } | null {
    try {
        const parsed = statusSchema.safeParse(JSON.parse(text));
        return parsed.success ? { version: clean(parsed.data.meta.server_version) } : null;
    } catch {
        return null;
    }
}

const metaSchema = z.object({ meta: z.object({ rc: z.string().min(1).max(64) }) });

/** Whether this is the Network Application answering at all, version or not. */
export function answersAsApplication(text: string): boolean {
    try {
        return metaSchema.safeParse(JSON.parse(text)).success;
    } catch {
        return false;
    }
}

const systemSchema = z.object({
    name: z.string().max(128).optional(),
    hardware: z.object({ shortname: z.string().max(64).optional() }).passthrough()
});

/** A console's name and hardware from its `/api/system`, or null if this is not one. */
export function readConsoleSystem(text: string): { name: string | null } | null {
    try {
        const parsed = systemSchema.safeParse(JSON.parse(text));
        if (!parsed.success) return null;
        const name = clean(parsed.data.name) ?? clean(parsed.data.hardware.shortname);
        return { name };
    } catch {
        return null;
    }
}
