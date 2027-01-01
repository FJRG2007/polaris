/**
 * What a running app is answered about its feature flags.
 *
 * Spoken in the OpenFeature Remote Evaluation Protocol, so the client already
 * exists in every language: an app is handed an address and a key, and asks.
 *
 * Asked once per request an app serves, so an answer costs no query: the key
 * proves itself (it is signed, and says which environment it is for), and an
 * environment's flags are held for a moment. A change is live within that
 * moment, and while the database cannot be read what was held keeps answering.
 */

import { prisma } from "@polaris/db";
import { loadEnv } from "@polaris/config";
import type * as core from "@polaris/core";
import { definitionOf } from "./app-flags";
import { flagStateIn } from "@polaris/core";
import { evaluateFlag } from "./app-flag-evaluate";
import { createHash, createHmac, timingSafeEqual } from "node:crypto";

/** `server` reads every flag; `client` ships inside a page, and reads only the
 *  flags marked for it. */
export type FlagKeyKind = "server" | "client";

const PREFIX: Record<FlagKeyKind, string> = { server: "pfs", client: "pfc" };
/** How long a replaced key still answers, so nothing running loses its flags
 *  before it is deployed again. */
export const OLD_KEY_MS = 24 * 60 * 60_000;

const FRESH_MS = 2_000;
const MAX_HELD = 500;
/** `lastReadAt` is for finding flags nobody asks for: minutes are plenty. */
const NOTE_EVERY_MS = 10 * 60_000;

function signature(kind: FlagKeyKind, environmentId: string, version: number): string {
    return createHmac("sha256", loadEnv().POLARIS_MASTER_KEY)
        .update(`app-flags:${kind}:${environmentId}:${version}`)
        .digest("base64url")
        .slice(0, 32);
}

/** The key an environment's apps ask with. Nothing in it needs escaping in a
 *  header, an address or a list of `name=value`. */
export function flagKeyOf(kind: FlagKeyKind, environmentId: string, version: number): string {
    const id = Buffer.from(environmentId.replaceAll("-", ""), "hex").toString("base64url");
    return `${PREFIX[kind]}_${id}_${version}_${signature(kind, environmentId, version)}`;
}

const same = (a: string, b: string) =>
    a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** What a key says, once its signature proves Polaris made it: a made-up one is
 *  turned away without asking the database anything. */
function readKey(
    key: string
): { kind: FlagKeyKind; environmentId: string; version: number } | null {
    const match = /^(pfs|pfc)_([\w-]{22})_(\d{1,9})_([\w-]{32})$/.exec(key);
    if (!match) return null;
    const hex = Buffer.from(match[2]!, "base64url").toString("hex");
    if (hex.length !== 32) return null;
    const kind = match[1] === PREFIX.server ? "server" : "client";
    const environmentId = hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
    const version = Number(match[3]);
    if (!same(match[4]!, signature(kind, environmentId, version))) return null;
    return { kind, environmentId, version };
}

interface HeldFlag {
    readonly id: string;
    readonly key: string;
    readonly salt: string;
    readonly clientVisible: boolean;
    readonly definition: core.FlagDefinition;
    readonly state: core.FlagState;
}

interface FlagSet {
    readonly environmentId: string;
    readonly version: number;
    readonly rotatedAt: number | null;
    readonly flags: ReadonlyMap<string, HeldFlag>;
}

interface Held {
    set: FlagSet | null;
    readAt: number;
    reading: Promise<void> | null;
}

const held = new Map<string, Held>();

async function read(environmentId: string): Promise<FlagSet | null> {
    const environment = await prisma.environment.findUnique({
        where: { id: environmentId },
        select: {
            flagKeyVersion: true,
            flagKeyRotatedAt: true,
            project: {
                select: {
                    appFlags: {
                        select: {
                            id: true,
                            key: true,
                            salt: true,
                            clientVisible: true,
                            definition: true
                        }
                    }
                }
            }
        }
    });
    if (!environment) return null;
    const flags = environment.project.appFlags.flatMap((row) => {
        const definition = definitionOf(row.definition);
        return definition
            ? [{ ...row, definition, state: flagStateIn(definition, environmentId) }]
            : [];
    });
    return {
        environmentId,
        version: environment.flagKeyVersion,
        rotatedAt: environment.flagKeyRotatedAt?.getTime() ?? null,
        flags: new Map(flags.map((flag) => [flag.key, flag]))
    };
}

/** An environment's flags, asked of the database at most once a moment however
 *  many apps ask at the same time. */
async function flagSet(environmentId: string): Promise<FlagSet | null> {
    let entry = held.get(environmentId);
    if (!entry) {
        entry = { set: null, readAt: 0, reading: null };
        held.set(environmentId, entry);
        // The one held the longest goes: it is read again if it is asked for.
        if (held.size > MAX_HELD) held.delete(held.keys().next().value!);
    }
    const current = entry;
    if (Date.now() - current.readAt < FRESH_MS) return current.set;
    current.reading ??= read(environmentId)
        .then((set) => {
            current.set = set;
            current.readAt = Date.now();
        })
        .finally(() => {
            current.reading = null;
        });
    try {
        await current.reading;
    } catch (caught) {
        if (!current.set) throw caught;
        // What was held still answers, and the database is not asked on every call.
        current.readAt = Date.now();
    }
    return current.set;
}

export interface FlagReader {
    readonly kind: FlagKeyKind;
    readonly set: FlagSet;
}

/** Who a key speaks for, or null when it is not one of ours. */
export async function flagReader(key: string): Promise<FlagReader | null> {
    const claim = readKey(key);
    if (!claim) return null;
    const set = await flagSet(claim.environmentId);
    if (!set) return null;
    const justReplaced =
        claim.version === set.version - 1 &&
        set.rotatedAt !== null &&
        Date.now() - set.rotatedAt < OLD_KEY_MS;
    if (claim.version !== set.version && !justReplaced) return null;
    return { kind: claim.kind, set };
}

export type FlagEvaluation =
    | { key: string; value: unknown; variant: string; reason: string }
    | { key: string; errorCode: "FLAG_NOT_FOUND" | "TARGETING_KEY_MISSING"; errorDetails: string };

const noted = new Map<string, number>();

/** Write down that somebody asks for these, now and then and never in the way. */
function note(flags: readonly HeldFlag[]): void {
    const now = Date.now();
    const due = flags.filter((flag) => now - (noted.get(flag.id) ?? 0) > NOTE_EVERY_MS);
    if (due.length === 0) return;
    if (noted.size > 50_000) noted.clear();
    for (const flag of due) noted.set(flag.id, now);
    void prisma.appFlag
        .updateMany({
            where: { id: { in: due.map((flag) => flag.id) } },
            data: { lastReadAt: new Date(now) }
        })
        .catch(() => undefined);
}

function evaluate(flag: HeldFlag, context: core.FlagContext): FlagEvaluation {
    const answer = evaluateFlag(flag.definition, flag.state, flag.salt, context);
    if ("error" in answer)
        return {
            key: flag.key,
            errorCode: answer.error,
            errorDetails: "This flag is split by percentage: say who is asking in targetingKey."
        };
    return { key: flag.key, ...answer };
}

const readable = (reader: FlagReader, flag: HeldFlag) =>
    reader.kind === "server" || flag.clientVisible;

export function evaluateOne(
    reader: FlagReader,
    key: string,
    context: core.FlagContext
): FlagEvaluation {
    const flag = reader.set.flags.get(key);
    // The same answer for one that is not marked for browsers: that it exists is
    // already more than a page should be told.
    if (!flag || !readable(reader, flag))
        return { key, errorCode: "FLAG_NOT_FOUND", errorDetails: "There is no flag with that key." };
    note([flag]);
    return evaluate(flag, context);
}

export function evaluateAll(
    reader: FlagReader,
    context: core.FlagContext
): { flags: FlagEvaluation[]; etag: string } {
    const own = [...reader.set.flags.values()].filter((flag) => readable(reader, flag));
    note(own);
    const flags = own.map((flag) => evaluate(flag, context));
    const hash = createHash("sha256").update(JSON.stringify(flags)).digest("base64url");
    return { flags, etag: `"${hash.slice(0, 27)}"` };
}

/** Where apps ask, under the address Polaris answers at. */
export const flagEndpoint = (baseUrl: string) => `${baseUrl}/api/flags`;

/**
 * What every service is handed at a deploy: the two variables an OpenFeature
 * client reads by itself, so an app needs no address and no key in its code.
 */
export function flagEnv(
    baseUrl: string,
    environmentId: string,
    version: number
): Record<string, string> {
    return {
        OFREP_ENDPOINT: flagEndpoint(baseUrl),
        OFREP_HEADERS: `X-API-Key=${flagKeyOf("server", environmentId, version)}`
    };
}

/** Our key never goes to somebody else's flag server: an app with an address of
 *  its own keeps only what was set for it. */
export function withoutOurFlagKey(
    env: Record<string, string>,
    ours: Record<string, string>
): Record<string, string> {
    if (!ours.OFREP_ENDPOINT || env.OFREP_HEADERS !== ours.OFREP_HEADERS) return env;
    if (env.OFREP_ENDPOINT === ours.OFREP_ENDPOINT) return env;
    const { OFREP_HEADERS: _ours, ...kept } = env;
    return kept;
}

/** For a test: forget what is held. */
export function forgetFlagSets(): void {
    held.clear();
    noted.clear();
}
