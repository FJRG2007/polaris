import { loadEnv } from "@polaris/config";

/**
 * A case-insensitive "contains", spelled the way the engine underneath wants it.
 *
 * Postgres has to be told; SQLite's LIKE already ignores case for ASCII and
 * rejects being told, and the container-free local setup runs on SQLite. Typing
 * "ana" and being shown nothing because the account is called "Ana" is the whole
 * reason this is not just `{ contains }`.
 */
export function like(term: string) {
    return loadEnv().POLARIS_DB_PROVIDER === "sqlite"
        ? { contains: term }
        : { contains: term, mode: "insensitive" as const };
}

/**
 * A whole-value match that ignores case where the engine can be told to.
 * SQLite rejects the mode, so there it compares as written.
 */
export function sameText(term: string) {
    return loadEnv().POLARIS_DB_PROVIDER === "sqlite"
        ? { equals: term }
        : { equals: term, mode: "insensitive" as const };
}
