/**
 * What the import form sends, checked by the form as it is typed and by the
 * server before anything is reached. Messages are keys of `importPlatform.field`.
 */

import { z } from "zod";
import { platformAddress } from "./address";
import { repositoryName } from "@/lib/forges/address";
import { parseExternalSource, type ManagedEngine } from "@polaris/core";

const ACCESS_FILE_MOST = 512 * 1024;
/** Things one import may bring at a time. */
export const ITEMS_MOST = 300;

const address = z
    .string()
    .trim()
    .max(512, "address")
    .refine((value) => platformAddress(value) !== null, "address");
const key = z.string().trim().min(1, "key").max(8192, "key");

export const accessSchema = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("coolify"), address, key }),
    z.object({ kind: z.literal("dokploy"), address, key }),
    z.object({ kind: z.literal("portainer"), address, key }),
    z.object({
        kind: z.literal("caprover"),
        address,
        // A password is taken as it is: a space at its end is part of it.
        key: z.string().min(1, "key").max(1024, "key"),
        code: z.string().trim().max(16).default("")
    }),
    z.object({
        kind: z.literal("kubernetes"),
        file: z.string().min(1, "file").max(ACCESS_FILE_MOST, "file")
    }),
    z.object({
        kind: z.literal("kamal"),
        repository: z
            .string()
            .trim()
            .max(500, "repository")
            .refine((value) => repositoryName(value) !== null, "repository"),
        branch: z.string().trim().min(1, "branch").max(255, "branch")
    }),
    // What already runs on a server of Polaris's: "local", or one of its servers.
    z.object({ kind: z.literal("containers"), serverId: z.string().min(1).max(64) })
]);
export type PlatformAccess = z.output<typeof accessSchema>;

const values = z
    .record(z.string().max(256), z.string().max(8192))
    .refine((given) => Object.keys(given).length <= 500)
    .default({});

export const readSchema = z.object({ access: accessSchema, values });

/** Engines whose dumps load into each other. */
const family = (engine: string) => (engine === "mariadb" ? "mysql" : engine);

/** Whether an address can be read as a database of this engine. */
export function copyAddress(value: string, engine: string): boolean {
    const read = parseExternalSource(value, engine as ManagedEngine);
    return read !== null && family(read.engine) === family(engine) && (read.engine === "redis" || Boolean(read.database));
}

const id = z.string().min(1).max(512);
export const importSchema = readSchema.extend({
    serverId: z.string().max(64).optional(),
    services: z.array(id).max(ITEMS_MOST),
    databases: z
        .array(z.object({ id, copyFrom: z.string().trim().max(2048).optional() }))
        .max(ITEMS_MOST),
    domains: z.boolean()
});
