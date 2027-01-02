/**
 * Where a variable group's values can come from when they are kept somewhere else: a
 * secret manager. What each one asks for, checked the same way on the screen and on
 * the server. No I/O, so a client component can use it.
 */

import { z } from "zod";

export const SECRET_SOURCES = ["doppler", "infisical", "vault", "onepassword", "aws"] as const;
export type SecretSourceKind = (typeof SECRET_SOURCES)[number];

/** Every field any of them has. Never kept when the source it belongs to is not chosen. */
export const SOURCE_FIELDS = [
    "address",
    "clientId",
    "project",
    "environment",
    "path",
    "mount",
    "namespace",
    "vaultName",
    "item",
    "region",
    "secret"
] as const;
export type SourceField = (typeof SOURCE_FIELDS)[number];

/** What a source asks for, in the order it is asked. `secret` is the one that is sealed. */
export const FIELDS_OF: Record<
    SecretSourceKind,
    readonly { readonly field: SourceField; readonly optional?: true }[]
> = {
    doppler: [{ field: "secret" }],
    infisical: [
        { field: "address" },
        { field: "clientId" },
        { field: "secret" },
        { field: "project" },
        { field: "environment" },
        { field: "path", optional: true }
    ],
    vault: [
        { field: "address" },
        { field: "clientId", optional: true },
        { field: "secret" },
        { field: "mount" },
        { field: "path" },
        { field: "namespace", optional: true }
    ],
    onepassword: [{ field: "address" }, { field: "secret" }, { field: "vaultName" }, { field: "item" }],
    aws: [{ field: "region" }, { field: "clientId" }, { field: "secret" }, { field: "item" }]
};

/** What a field starts as, for the sources that have a usual answer. */
export const FIELD_START: Partial<Record<SecretSourceKind, Partial<Record<SourceField, string>>>> = {
    infisical: { address: "https://us.infisical.com" },
    vault: { mount: "secret" }
};

export type SourceValues = Partial<Record<SourceField, string>>;

const MOST = 500;
const SECRET_MOST = 4000;

/** A name between slashes, with nothing that could step out of the address it goes in. */
const inPath = z
    .string()
    .max(MOST)
    .refine((path) => path.split("/").every((part) => part !== "." && part !== ".."));

const CHECKS: Record<SourceField, z.ZodType<string>> = {
    address: z
        .string()
        .max(MOST)
        .refine((value) => {
            try {
                const url = new URL(value);
                return (
                    (url.protocol === "https:" || url.protocol === "http:") &&
                    !url.username &&
                    !url.password &&
                    !url.search &&
                    !url.hash
                );
            } catch {
                return false;
            }
        }),
    clientId: z.string().max(MOST).regex(/^\S+$/),
    project: z.string().max(MOST).regex(/^\S+$/),
    environment: z.string().max(MOST).regex(/^\S+$/),
    path: inPath,
    mount: inPath,
    namespace: z.string().max(MOST).regex(/^[\w./-]+$/),
    vaultName: z.string().max(MOST),
    item: z.string().max(MOST),
    region: z.string().regex(/^[a-z]{2}(-[a-z]+)+-\d$/),
    secret: z.string().max(SECRET_MOST).regex(/^\S+$/)
};

/** One stored form: no spaces around, no slash at the end of an address or a path. */
export function normalized(kind: SecretSourceKind, values: SourceValues): SourceValues {
    const out: SourceValues = {};
    for (const { field } of FIELDS_OF[kind]) {
        let value = (values[field] ?? "").trim();
        if (field === "address") value = value.replace(/\/+$/, "");
        if (field === "path" || field === "mount") value = value.replace(/^\/+|\/+$/g, "");
        if (field === "namespace") value = value.replace(/^\/+|\/+$/g, "");
        if (field === "region") value = value.toLowerCase();
        if (value) out[field] = value;
    }
    return out;
}

/** What is wrong with each field: missing, or not something it can be. `kept` is a
 *  secret already saved, which an empty field leaves as it is. */
export function sourceIssues(
    kind: SecretSourceKind,
    values: SourceValues,
    kept = false
): Partial<Record<SourceField, "missing" | "invalid">> {
    const clean = normalized(kind, values);
    const issues: Partial<Record<SourceField, "missing" | "invalid">> = {};
    for (const { field, optional } of FIELDS_OF[kind]) {
        const value = clean[field];
        if (value === undefined) {
            if (!optional && !(field === "secret" && kept)) issues[field] = "missing";
        } else if (!CHECKS[field].safeParse(value).success) issues[field] = "invalid";
    }
    return issues;
}

/** Whether a saved secret may open what these values name. Whoever entered it may move
 *  it within the same address; anybody else only while nothing it opens changes, or
 *  they could read with it what they were never given. */
export function keepsSecret(
    before: { readonly kind: SecretSourceKind; readonly values: SourceValues; readonly mine: boolean },
    kind: SecretSourceKind,
    values: SourceValues
): boolean {
    if (before.kind !== kind) return false;
    const now = normalized(kind, values);
    return SOURCE_FIELDS.every(
        (field) =>
            field === "secret" ||
            (before.mine && field !== "address") ||
            (before.values[field] ?? "") === (now[field] ?? "")
    );
}

export const sourceInputSchema = z.object({
    groupId: z.string().uuid(),
    kind: z.enum(SECRET_SOURCES),
    values: z.record(z.enum(SOURCE_FIELDS), z.string().max(SECRET_MOST + 100)),
    redeploy: z.boolean()
});
export type SourceInput = z.infer<typeof sourceInputSchema>;

/** Why the values could not be read. */
export const SOURCE_PROBLEMS = ["denied", "missing", "unreachable", "private", "empty", "again", "failed"] as const;
export type SourceProblem = (typeof SOURCE_PROBLEMS)[number];

export interface SecretSourceView {
    readonly kind: SecretSourceKind;
    /** Everything but the secret. */
    readonly values: SourceValues;
    readonly redeploy: boolean;
    /** Whether the reader is who connected it: only they may point its secret elsewhere. */
    readonly mine: boolean;
    /** Names this source keeps up to date. */
    readonly keys: readonly string[];
    /** Names left out: added by hand in the group, or with a value no variable can hold. */
    readonly byHand: readonly string[];
    readonly unusable: readonly string[];
    readonly syncedAt: string | null;
    readonly problem: SourceProblem | null;
}

const VALID = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** The variable a secret becomes. A name that is already one is left alone; anything
 *  else ("db-password", "API key") is written the way variables are. */
export function variableName(name: string): string {
    const trimmed = name.trim();
    if (VALID.test(trimmed)) return trimmed;
    const made = trimmed
        .replace(/[^A-Za-z0-9]+/g, "_")
        .replace(/^_+|_+$/g, "")
        .toUpperCase();
    return /^\d/.test(made) ? `_${made}` : made;
}
