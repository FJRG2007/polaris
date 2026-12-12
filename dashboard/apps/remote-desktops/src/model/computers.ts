/**
 * What a computer is, as the form, the server actions and the tests read it:
 * one normalizer and one schema, shared by the browser and the server.
 * Client-safe: no import beyond zod.
 */

import { z } from "zod";
import type { ReachState, SessionReason } from "./reach";
import { ALL_GROUPS, groupFilterSchema } from "./groups";

export const PROTOCOLS = ["rdp", "vnc", "ssh"] as const;
export type Protocol = (typeof PROTOCOLS)[number];

/** What each protocol listens on when nobody changed it. */
export const DEFAULT_PORTS: Readonly<Record<Protocol, number>> = { rdp: 3389, vnc: 5900, ssh: 22 };

/** The grant subject a computer is shared as, and what a grant on it hands over. */
export const COMPUTER_SUBJECT = "remote-desktops.computer";
export const CONNECT_CAPABILITY = "connect";

const HOSTNAME =
    /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;
const IPV4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
const IPV6 = /^[0-9a-f:]{2,39}(%[a-z0-9]{1,16})?$/;

/**
 * Why an address can never be a computer, or null when it may be: this Polaris
 * itself (loopback, `localhost`), an unspecified or link-local address (cloud
 * metadata), multicast. The gateway checks the resolved address again, since a
 * name can point anywhere. Private ranges are fine: they are the office.
 */
export function localAddress(host: string): boolean {
    const value = host.toLowerCase();
    if (value === "localhost" || value.endsWith(".localhost")) return true;
    if (IPV4.test(value)) {
        const [a, b] = value.split(".").map(Number);
        return a === 127 || a === 0 || (a === 169 && b === 254) || a! >= 224;
    }
    if (value.includes(":")) {
        return (
            value === "::1" ||
            value === "::" ||
            /^fe[89ab]/.test(value) ||
            value.startsWith("ff") ||
            /^::ffff:127\./.test(value)
        );
    }
    return false;
}

export type HostProblem = "hostRequired" | "hostInvalid" | "hostLocal";

/** The address problem to show under the field, or null. */
export function hostProblem(host: string): HostProblem | null {
    if (host.length === 0) return "hostRequired";
    const bare = host.replace(/^\[|\]$/g, "");
    if (!HOSTNAME.test(bare) && !IPV4.test(bare) && !(bare.includes(":") && IPV6.test(bare)))
        return "hostInvalid";
    if (localAddress(bare)) return "hostLocal";
    return null;
}

export interface ComputerDraft {
    id?: string | null;
    name: string;
    protocol: Protocol;
    host: string;
    port: number | string;
    domain: string;
    username: string;
    /** Empty keeps the saved one when editing. */
    password: string;
    forgetPassword: boolean;
    serverId: string | null;
    description: string;
    /** The network path everybody reaches it through; null or absent is Direct. */
    pathId?: string | null;
}

/**
 * The one normalizer, before every check on both sides: strings trimmed, the
 * address lowercased and stripped of a pasted scheme or trailing slash, the
 * port a number (the protocol's own when empty). The password is never trimmed.
 */
export function normalizeComputer(raw: ComputerDraft): ComputerDraft {
    const protocol = (PROTOCOLS as readonly string[]).includes(raw.protocol) ? raw.protocol : "rdp";
    const host = String(raw.host ?? "")
        .trim()
        .toLowerCase()
        .replace(/^[a-z]+:\/\//, "")
        .replace(/\/+$/, "");
    const portText = String(raw.port ?? "").trim();
    return {
        id: raw.id ?? null,
        name: String(raw.name ?? "")
            .trim()
            .replace(/\s+/g, " "),
        protocol,
        host: protocol === "ssh" ? "" : host,
        port: protocol === "ssh" ? 0 : portText === "" ? DEFAULT_PORTS[protocol] : Number(portText),
        domain: protocol === "rdp" ? String(raw.domain ?? "").trim() : "",
        username: protocol === "ssh" ? "" : String(raw.username ?? "").trim(),
        password: protocol === "ssh" ? "" : String(raw.password ?? ""),
        forgetPassword: Boolean(raw.forgetPassword),
        serverId: protocol === "ssh" ? (raw.serverId ?? null) : null,
        description: String(raw.description ?? "").trim(),
        // An SSH computer is a Polaris server's own terminal: no path of its own.
        pathId: protocol === "ssh" ? null : (raw.pathId ?? null)
    };
}

/** The schema both sides check a normalized draft against. */
export const computerSchema = z
    .object({
        id: z.string().uuid().nullable().optional(),
        name: z.string().min(1, "nameRequired").max(80),
        protocol: z.enum(PROTOCOLS),
        host: z.string().max(253),
        port: z.number().int(),
        domain: z.string().max(80),
        username: z.string().max(120),
        password: z.string().max(256),
        forgetPassword: z.boolean(),
        serverId: z.string().uuid().nullable(),
        description: z.string().max(300),
        pathId: z.string().uuid().nullable().default(null)
    })
    .superRefine((value, ctx) => {
        if (value.protocol === "ssh") {
            if (!value.serverId)
                ctx.addIssue({
                    code: z.ZodIssueCode.custom,
                    path: ["serverId"],
                    message: "serverRequired"
                });
            return;
        }
        const problem = hostProblem(value.host);
        if (problem)
            ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["host"], message: problem });
        if (value.port < 1 || value.port > 65535)
            ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["port"], message: "portInvalid" });
    });

export type ComputerInput = z.infer<typeof computerSchema>;

/** The message key of each field's first problem, for the form. */
export function computerProblems(
    draft: ComputerDraft
): Partial<Record<keyof ComputerDraft, string>> {
    const parsed = computerSchema.safeParse(normalizeComputer(draft));
    if (parsed.success) return {};
    const problems: Partial<Record<keyof ComputerDraft, string>> = {};
    for (const issue of parsed.error.issues) {
        const field = issue.path[0] as keyof ComputerDraft;
        if (!problems[field])
            problems[field] = issue.message === "Required" ? "checkInput" : issue.message;
    }
    return problems;
}

/** A computer as the list shows it. */
export interface ComputerCard {
    readonly id: string;
    readonly name: string;
    readonly protocol: Protocol;
    readonly description: string;
    /** It has a saved sign-in; otherwise the person types their own. */
    readonly storedSignIn: boolean;
    /** Whether this reader may open it: false when their role sees every
     *  computer on the shelf without one that opens them. Absent is true. */
    readonly connectable?: boolean;
    /** Handed to this reader by an organization they are not on: managed
     *  there, so this list offers no administrator's actions on it. */
    readonly guest?: boolean;
    readonly lastUsedAt: string | null;
    /** Where it is reached, `host` or `host:port` off the protocol's own port.
     *  Only an administrator's list carries it; empty for an SSH terminal. */
    readonly address?: string;
    /** The network path this reader's sessions travel, or null for Direct. */
    readonly via: { readonly id: string; readonly name: string; readonly own: boolean } | null;
    /**
     * The last check of that way in: reachable, or why not (model/reach.ts), and
     * when. A table or a card may show it; null before anything was checked.
     */
    readonly reach: ReachState | null;
    readonly reachCheckedAt: string | null;
    /** The group it is filed under, or null for none. */
    readonly groupId: string | null;
}

/** What an administrator edits, besides the card. Never the password. */
export interface ComputerSettings extends ComputerCard {
    readonly host: string;
    readonly port: number;
    readonly domain: string;
    readonly username: string;
    readonly hasPassword: boolean;
    readonly serverId: string | null;
    /** The computer's own network path (everybody's), or null for Direct. */
    readonly pathId: string | null;
    /** The network this editor set for themselves alone, or null for the computer's own way. */
    readonly ownPathId: string | null;
}

/** What the session screen needs to open one. */
export type SessionStart =
    | {
          readonly kind: "desktop";
          readonly protocol: "rdp" | "vnc";
          readonly name: string;
          /** `host:port`, which the RDP client names the computer by. */
          readonly destination: string;
          /** The gateway's address on this origin and the ticket it admits. */
          readonly path: string;
          readonly token: string;
          readonly username: string;
          readonly password: string;
          readonly domain: string;
          /** No saved sign-in: ask the person for theirs. */
          readonly askSignIn: boolean;
          /**
           * The user name of this person's own saved sign-in for the computer,
           * when it has one and no shared sign-in takes its place; null otherwise.
           */
          readonly savedLogin: string | null;
      }
    | { readonly kind: "terminal"; readonly name: string; readonly href: string };

export const OUTCOMES = [
    "requested",
    "connected",
    "ended",
    "unreachable",
    "failed",
    "loginSaved",
    "loginForgotten"
] as const;
export type Outcome = (typeof OUTCOMES)[number];

export interface SessionRow {
    readonly id: string;
    readonly computerName: string;
    readonly removed: boolean;
    readonly protocol: Protocol;
    readonly userName: string;
    readonly requestedAt: string;
    readonly connectedAt: string | null;
    readonly endedAt: string | null;
    readonly outcome: Outcome;
    /** Why it ended without a desktop, or was lost; null when it went as it should. */
    readonly reason: SessionReason | null;
    /** The network path it traveled; empty for Direct. */
    readonly pathName: string;
    /** The session signed in with the person's own saved sign-in. */
    readonly savedLogin: boolean;
}

/** How long a session may wait for the gateway before the log calls it abandoned. */
export const STARTED_STALE_MS = 3 * 60_000;
/** How long a live session may go unreported before the log ends it as lost (three missed reports). */
export const ALIVE_STALE_MS = 3 * 60_000;

/**
 * A person's own sign-in, kept for one computer ("Remember for this
 * computer"). Normalized like the form: the user name trimmed, the
 * password never.
 */
export const savedLoginSchema = z.object({
    id: z.string().uuid(),
    username: z.string().trim().max(120),
    password: z.string().min(1).max(256)
});

export type SavedLoginInput = z.infer<typeof savedLoginSchema>;

export const COMPUTER_SORTS = ["name", "protocol", "address", "lastUsed"] as const;
export type ComputerSort = (typeof COMPUTER_SORTS)[number];
export const USE_FILTERS = ["all", "used", "never"] as const;
export const SIGN_IN_FILTERS = ["all", "saved", "own"] as const;
/** An administrator sees every computer: theirs, or the ones shared with them. */
export const ACCESS_FILTERS = ["all", "mine", "shared"] as const;
export const ALL_PROTOCOLS = "all";

/** One page of the list: what to look for, in which order, from where. */
export const computerQuerySchema = z.object({
    search: z.string().trim().max(120).default(""),
    protocol: z.enum([ALL_PROTOCOLS, ...PROTOCOLS]).default(ALL_PROTOCOLS),
    used: z.enum(USE_FILTERS).default("all"),
    signIn: z.enum(SIGN_IN_FILTERS).default("all"),
    access: z.enum(ACCESS_FILTERS).default("all"),
    group: groupFilterSchema.default(ALL_GROUPS),
    sort: z.enum(COMPUTER_SORTS).default("name"),
    direction: z.enum(["asc", "desc"]).default("asc"),
    cursor: z.string().max(1024).nullable().default(null)
});
export type ComputerQuery = z.infer<typeof computerQuerySchema>;
export type ComputerFilters = Omit<ComputerQuery, "sort" | "direction" | "cursor">;

export const DEFAULT_FILTERS: ComputerFilters = {
    search: "",
    protocol: ALL_PROTOCOLS,
    used: "all",
    signIn: "all",
    access: "all",
    group: ALL_GROUPS
};

/** Whether anything narrows the list, so an empty answer means "no match" rather than "none yet". */
export function filtersActive(filters: ComputerFilters): boolean {
    return (
        filters.search.trim().length > 0 ||
        filters.protocol !== ALL_PROTOCOLS ||
        filters.used !== "all" ||
        filters.signIn !== "all" ||
        filters.access !== "all" ||
        filters.group !== ALL_GROUPS
    );
}

/** A page of the list and where the next one starts, null at the end. */
export interface ComputerPage {
    readonly computers: ComputerCard[];
    readonly manager: boolean;
    readonly next: string | null;
}
