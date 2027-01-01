/** What an app may ask of its store, as it travels. */

import { z } from "zod";

export const KEY_MOST = 512;
export const VALUE_MOST_BYTES = 1024 * 1024;
export const BATCH_MOST = 100;
export const PAGE_MOST = 1000;
/** A year. Longer than that is not a temporary value. */
const TTL_MOST = 366 * 24 * 60 * 60;
const LINK_MOST = 7 * 24 * 60 * 60;

/** Controls and halves of a character: neither can be stored nor typed back. */
const printable = (text: string) => !/[\p{Cc}\p{Cs}]/u.test(text);
const key = z.string().min(1).max(KEY_MOST).refine(printable, "Holds a character a key cannot.");
const ttlSeconds = z.number().int().min(1).max(TTL_MOST);
const page = {
    prefix: z.string().max(KEY_MOST).refine(printable, "Holds a character a name cannot.").default(""),
    /** The last name of the page before. */
    after: z.string().max(KEY_MOST).refine(printable, "Holds a character a name cannot.").optional()
};

export const operationSchema = z.discriminatedUnion("op", [
    z.object({ op: z.literal("get"), key }).strict(),
    z
        .object({
            op: z.literal("set"),
            key,
            /** Any JSON. */
            value: z.unknown(),
            /** How long to keep it. Left out, until it is deleted. */
            ttlSeconds: ttlSeconds.optional(),
            /** Write only if there is nothing there yet, or only if there is. */
            onlyIf: z.enum(["absent", "present"]).optional()
        })
        .strict(),
    z.object({ op: z.literal("delete"), keys: z.array(key).min(1).max(PAGE_MOST) }).strict(),
    z
        .object({
            op: z.literal("increment"),
            key,
            by: z.number().int().min(-1_000_000_000).max(1_000_000_000).default(1),
            /** Set when this makes the value, and left alone after: a counter for a window. */
            ttlSeconds: ttlSeconds.optional()
        })
        .strict(),
    z.object({ op: z.literal("expire"), key, ttlSeconds: ttlSeconds.nullable() }).strict(),
    z
        .object({ op: z.literal("list"), ...page, limit: z.number().int().min(1).max(PAGE_MOST).default(100) })
        .strict()
]);
export type StoreOperation = z.output<typeof operationSchema>;

export const operationsSchema = z.union([
    operationSchema,
    z.array(operationSchema).min(1).max(BATCH_MOST)
]);

const storedKey = z.object({ key: z.string(), size: z.number(), expiresAt: z.string().nullable() });
const operationResult = z.union([
    z.object({ found: z.boolean(), value: z.unknown(), expiresAt: z.string().nullable() }),
    z.object({ stored: z.boolean() }),
    z.object({ deleted: z.number().int() }),
    z.object({ value: z.number().int() }),
    z.object({ found: z.boolean() }),
    z.object({ keys: z.array(storedKey), next: z.string().nullable() })
]);
export const operationsAnswer = z.union([operationResult, z.array(operationResult)]);
export type OperationResult = z.infer<typeof operationResult>;

/** A name like a path: no empty step, none that climbs, nothing at either end. */
export const fileName = z
    .string()
    .min(1)
    .max(KEY_MOST)
    .refine(printable, "Holds a character a name cannot.")
    .refine(
        (name) => !name.includes("\\") && name.split("/").every((part) => part !== "" && part !== "." && part !== ".."),
        "Not a file name. Use names like reports/2029/june.pdf."
    );

export const fileQuery = z.object({ path: fileName }).strict();
export const fileListQuery = z
    .object({ ...page, limit: z.coerce.number().int().min(1).max(PAGE_MOST).default(100) })
    .strict();
export const fileWriteQuery = z
    .object({
        path: fileName,
        /** Whether anybody with its address may read it. Kept as it is when left out. */
        public: z.enum(["true", "false"]).optional()
    })
    .strict();

export const fileActionSchema = z.discriminatedUnion("action", [
    z.object({ action: z.literal("copy"), path: fileName, to: fileName }).strict(),
    z.object({ action: z.literal("visibility"), path: fileName, public: z.boolean() }).strict(),
    z
        .object({
            action: z.literal("link"),
            path: fileName,
            /** How long the address works for whoever has it. */
            expiresInSeconds: z.number().int().min(1).max(LINK_MOST).default(3600)
        })
        .strict()
]);

export const storedFile = z.object({
    path: z.string(),
    size: z.number(),
    contentType: z.string(),
    public: z.boolean(),
    /** Where anybody reads it, when it is public. */
    url: z.string().nullable(),
    uploadedAt: z.string()
});
export type StoredFile = z.infer<typeof storedFile>;
export const fileListAnswer = z.object({ files: z.array(storedFile), next: z.string().nullable() });
export const fileActionAnswer = z.union([
    storedFile,
    z.object({ url: z.string(), expiresAt: z.string() })
]);
export const fileRemoved = z.object({ removed: z.boolean() });
