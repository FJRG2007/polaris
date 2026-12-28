/**
 * The captive portal of a network: its setting, and every input the portal page
 * and the staff screen send, validated by one set of schemas on the client and on
 * the server. Normalizers run first, so what is checked is what is stored.
 *
 * Pure, and free of the network model so the model can embed the setting.
 */

import { opaqueMessage } from "@/lib/chat/e2ee/schemas";
import { z } from "zod";

export const PORTAL_MODES = ["register", "voucher", "both"] as const;
export type PortalMode = (typeof PORTAL_MODES)[number];

/** Who may get in through the portal: anyone who fills the form, only accounts of this
 *  Polaris, or only the accounts somebody invited. */
export const PORTAL_ACCESS = ["anyone", "accounts", "invited"] as const;
export type PortalAccess = (typeof PORTAL_ACCESS)[number];

/**
 * The longest time the router can count: its time values are 32-bit seconds. A
 * longer wish is "no limit", not a number this large.
 */
export const MAX_ROUTER_MINUTES = 71_582_788;
export const SESSION_MINUTES = { min: 5, max: MAX_ROUTER_MINUTES, default: 1440 } as const;
export const RETENTION_DAYS = { min: 1, max: 365, default: 30 } as const;
export const MAX_TERMS = 4000;
export const MAX_VOUCHERS_PER_BATCH = 200;
/** Devices one code may have online at once: far past any one event, short of nonsense. */
export const MAX_VOUCHER_DEVICES = 10_000;
/** Newlines and tabs are text; every other control character is not. */
const TEXT = /^[^\p{Cc}]*$/u;
const TERMS_LINE = /^[^\p{Cc}]*$/u;

export const portalSchema = z.object({
    mode: z.enum(PORTAL_MODES),
    /** Who the registration form lets in. Old settings have none and keep letting anyone in. */
    access: z.enum(PORTAL_ACCESS).default("anyone"),
    /** Shown above the accept box; empty asks only for the name and contact. */
    terms: z
        .string()
        .trim()
        .max(MAX_TERMS, "tooLong")
        .refine((value) => value.split(/\r?\n/).every((line) => TERMS_LINE.test(line)), "badText")
        .default(""),
    /** Online time a registered guest gets; null is no limit, until removed by hand. */
    sessionMinutes: z
        .number()
        .int("badSession")
        .min(SESSION_MINUTES.min, "badSession")
        .max(SESSION_MINUTES.max, "badSession")
        .nullable()
        .default(SESSION_MINUTES.default),
    /** How long a registered guest's name and contact are kept. */
    retentionDays: z
        .number()
        .int("badRetention")
        .min(RETENTION_DAYS.min, "badRetention")
        .max(RETENTION_DAYS.max, "badRetention")
        .default(RETENTION_DAYS.default)
});
export type PortalConfig = z.infer<typeof portalSchema>;

export const DEFAULT_PORTAL: PortalConfig = {
    mode: "both",
    access: "anyone",
    terms: "",
    sessionMinutes: SESSION_MINUTES.default,
    retentionDays: RETENTION_DAYS.default
};

/** Whether getting in by registering takes an account. */
export const takesAccounts = (config: Pick<PortalConfig, "access">) => config.access !== "anyone";
export const takesVouchers = (config: Pick<PortalConfig, "mode">) => config.mode !== "register";
export const takesRegistration = (config: Pick<PortalConfig, "mode">) => config.mode !== "voucher";

/* ------------------------------------------------------------------ codes */

/** No 0, 1, I or O: a code read off a printed card is typed without guessing. */
export const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export const CODE_LENGTH = 10;
const CODE = new RegExp(`^[${CODE_ALPHABET}]{${CODE_LENGTH}}$`);

/** What a person typed, as the code it names: case, spaces and dashes do not matter. */
export function normalizeCode(value: string): string {
    return value.toUpperCase().replace(/[\s-]/g, "");
}

/** A code as printed: two groups of five. */
export function formatCode(code: string): string {
    return `${code.slice(0, 5)}-${code.slice(5)}`;
}

export const codeSchema = z
    .string()
    .transform(normalizeCode)
    .refine((value) => CODE.test(value), "badCode");

/* ---------------------------------------------------------------- guests */

/** Each word capitalized, spacing collapsed: how a name is stored. */
export function normalizeName(value: string): string {
    return value
        .trim()
        .replace(/\s+/g, " ")
        .toLowerCase()
        .replace(
            /(^|[\s'-])(\p{L})/gu,
            (_, lead: string, letter: string) => lead + letter.toUpperCase()
        );
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export interface Contact {
    readonly kind: "email" | "phone";
    readonly value: string;
}

/** An email lowercased, or a phone reduced to digits with a leading plus. */
export function normalizeContact(value: string): Contact {
    const text = value.trim();
    if (text.includes("@")) return { kind: "email", value: text.toLowerCase() };
    const digits = text.replace(/\D/g, "");
    return { kind: "phone", value: `${text.startsWith("+") ? "+" : ""}${digits}` };
}

export function validContact(contact: Contact): boolean {
    if (contact.kind === "email") return contact.value.length <= 254 && EMAIL.test(contact.value);
    const digits = contact.value.replace(/\D/g, "");
    return digits.length >= 7 && digits.length <= 15;
}

export const nameSchema = z
    .string()
    .transform(normalizeName)
    .refine((value) => value.length >= 2, "required")
    .refine((value) => value.length <= 80, "tooLong")
    .refine((value) => TEXT.test(value), "badText");

export const contactSchema = z
    .string()
    .transform(normalizeContact)
    .refine((contact) => validContact(contact), "badContact");

/** A colon-separated MAC as the router writes it, or "". */
export function normalizeMac(value: string): string {
    const hex = value.replace(/[^0-9a-fA-F]/g, "").toUpperCase();
    return hex.length === 12 ? hex.match(/.{2}/g)!.join(":") : "";
}

/** Where to send a guest once online: an http(s) address, or nothing. */
export function normalizeDestination(value: string): string {
    const text = value.trim();
    if (text.length > 2000 || !/^https?:\/\/\S+$/i.test(text)) return "";
    try {
        return new URL(text).toString();
    } catch {
        return "";
    }
}

/** Which network a portal request is for: the router and the network on it. */
export const refSchema = z.object({
    r: z.string().uuid(),
    n: z.string().regex(/^[a-z0-9]{1,12}$/)
});
export type PortalRef = z.infer<typeof refSchema>;

const extras = {
    mac: z.string().default("").transform(normalizeMac),
    dst: z.string().default("").transform(normalizeDestination)
};

/** What the portal page posts. A checkbox arrives as "on", or not at all. */
export const portalSubmitSchema = z.discriminatedUnion("action", [
    refSchema.extend({ action: z.literal("voucher"), code: codeSchema, ...extras }),
    refSchema.extend({
        action: z.literal("register"),
        name: nameSchema,
        contact: contactSchema,
        accept: z.string().optional(),
        ...extras
    })
]);
export type PortalSubmit = z.infer<typeof portalSubmitSchema>;

/**
 * What the HTTPS sign-in page posts. The network and the device come from its
 * signed ticket, never from the form.
 */
/** The signed-in account confirming, and accepting the terms where there are any. */
const signInTicket = z.string().min(1).max(3000);
const sealedStep = z.string().min(1).max(3000);
export const accountSubmitSchema = z.discriminatedUnion("action", [
    // The account this browser is already signed in to confirms.
    z.object({ action: z.literal("session"), ticket: signInTicket, accept: z.string().optional() }),
    z.object({
        action: z.literal("password"),
        ticket: signInTicket,
        identifier: z.string().trim().min(1).max(254),
        password: z.string().min(1).max(1024),
        accept: z.string().optional()
    }),
    z.object({
        action: z.literal("code"),
        ticket: signInTicket,
        step: sealedStep,
        code: z.string().trim().min(6).max(24)
    }),
    // Ask a signed-in device to approve.
    z.object({ action: z.literal("approve"), ticket: signInTicket, step: sealedStep })
]);
export type AccountSubmit = z.infer<typeof accountSubmitSchema>;

/** The two OPAQUE steps of the portal's password screen. */
export const portalProofSchema = z.discriminatedUnion("op", [
    z.object({
        op: z.literal("start"),
        ticket: signInTicket,
        identifier: z.string().trim().min(1).max(254),
        startLoginRequest: opaqueMessage
    }),
    z.object({
        op: z.literal("finish"),
        ticket: signInTicket,
        loginId: z.string().uuid(),
        finishLoginRequest: opaqueMessage,
        accept: z.boolean()
    })
]);

/* -------------------------------------------------------------- vouchers */

/** Days a code stays valid at most: the span of a date, not a choice. */
export const MAX_VALID_DAYS = 36_500;

export const voucherBatchSchema = refSchema.extend({
    count: z.number().int().min(1, "badCount").max(MAX_VOUCHERS_PER_BATCH, "badCount"),
    /** Online time the code allows, in minutes; null is no limit. */
    limitMinutes: z
        .number()
        .int("badLimit")
        .min(1, "badLimit")
        .max(MAX_ROUTER_MINUTES, "badLimit")
        .nullable(),
    /** Data the code allows, in megabytes; null is no limit. */
    limitMegabytes: z
        .number()
        .int("badLimit")
        .min(1, "badLimit")
        .max(1048576, "badLimit")
        .nullable(),
    /** Devices that may be online with one code at the same time. */
    devices: z
        .number()
        .int("badDevices")
        .min(1, "badDevices")
        .max(MAX_VOUCHER_DEVICES, "badDevices")
        .default(1),
    /**
     * When the codes start working, as an instant; null is at once. The days below then
     * count from this start. A start in the past is the same as at once.
     */
    startsAt: z.string().datetime("badStart").nullable().default(null),
    /** Days the code can still be used for, counted from its start (now when it has none). */
    validDays: z
        .number()
        .int("badValidity")
        .min(1, "badValidity")
        .max(MAX_VALID_DAYS, "badValidity"),
    label: z
        .string()
        .trim()
        .max(40, "tooLong")
        .refine((value) => TEXT.test(value), "badText")
        .default(""),
    assignedName: z
        .string()
        .transform(normalizeName)
        .refine((value) => value.length <= 80, "tooLong")
        .refine((value) => TEXT.test(value), "badText")
        .default(""),
    /** An email or a phone, or nothing. */
    assignedContact: z
        .string()
        .trim()
        .max(254, "tooLong")
        .refine((value) => value === "" || validContact(normalizeContact(value)), "badContact")
        .transform((value) => (value === "" ? "" : normalizeContact(value).value))
        .default("")
});
export type VoucherBatch = z.infer<typeof voucherBatchSchema>;

/* ------------------------------------------------------- managing codes */

export const VOUCHER_STATUSES = [
    "scheduled",
    "unused",
    "used",
    "spent",
    "expired",
    "revoked"
] as const;

export const VOUCHER_SORTS = [
    "code",
    "assignedName",
    "label",
    "devices",
    "usedSeconds",
    "usedBytes",
    "expiresAt",
    "createdAt"
] as const;
export type VoucherSort = (typeof VOUCHER_SORTS)[number];

/** How the list of codes is narrowed and ordered. */
export const voucherCutSchema = z.object({
    status: z.enum(["all", ...VOUCHER_STATUSES]).default("all"),
    sort: z.enum(VOUCHER_SORTS).default("createdAt"),
    direction: z.enum(["asc", "desc"]).default("desc")
});
export type VoucherCut = z.infer<typeof voucherCutSchema>;

export const VOUCHER_PAGE = { default: 50, max: 200 } as const;

export const voucherListSchema = refSchema.extend({
    query: z.string().trim().max(120).default(""),
    filter: voucherCutSchema.default({}),
    cursor: z.string().max(1000).nullable().default(null),
    limit: z.number().int().min(1).max(VOUCHER_PAGE.max).default(VOUCHER_PAGE.default)
});

/** Codes one action may touch at once. */
export const MAX_BULK_VOUCHERS = 500;

const bulk = refSchema.extend({
    ids: z.array(z.string().uuid()).min(1, "badCount").max(MAX_BULK_VOUCHERS, "badCount")
});
const { label: noteField, assignedName, assignedContact } = voucherBatchSchema.shape;

export const voucherBulkSchema = z.discriminatedUnion("op", [
    bulk.extend({ op: z.literal("revoke") }),
    bulk.extend({ op: z.literal("delete") }),
    bulk.extend({
        op: z.literal("extend"),
        days: z.number().int().min(1, "badValidity").max(MAX_VALID_DAYS, "badValidity")
    }),
    bulk.extend({ op: z.literal("note"), label: noteField }),
    bulk.extend({ op: z.literal("assign"), assignedName, assignedContact }),
    bulk.extend({ op: z.literal("edit"), label: noteField, assignedName, assignedContact })
]);
export type VoucherBulk = z.infer<typeof voucherBulkSchema>;

/* --------------------------------------------------------------- invites */

/** People invited by one action: each gets a message of their own. */
export const MAX_INVITES = 50;

const moment = z.string().datetime({ offset: true }).nullable();

/** Who is invited, and the window their access has; no start is now, no end is until revoked. */
export const inviteSchema = refSchema
    .extend({
        who: z.discriminatedUnion("kind", [
            z.object({ kind: z.literal("people"), userIds: z.array(z.string().uuid()).min(1, "nobody").max(MAX_INVITES, "tooMany") }),
            z.object({ kind: z.literal("group"), groupId: z.string().uuid() })
        ]),
        startsAt: moment,
        endsAt: moment
    })
    .superRefine((value, ctx) => {
        if (value.endsAt === null) return;
        const end = Date.parse(value.endsAt);
        if (end <= Date.now() || (value.startsAt !== null && end <= Date.parse(value.startsAt)))
            ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["endsAt"], message: "badWindow" });
    });
export type InviteInput = z.infer<typeof inviteSchema>;

export const inviteListSchema = refSchema.extend({
    cursor: z.string().max(200).nullable().default(null),
    limit: z.number().int().min(1).max(100).default(50)
});
