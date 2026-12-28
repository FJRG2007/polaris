/**
 * What every route of the REST API (`/api/hospitality/v1/...`) does before
 * and after its own work, so no route can forget it:
 *
 * - The caller is a Polaris API key (`Authorization: Bearer plk_...`),
 *   resolved by the dashboard with the same checks `/api/v1` runs: the
 *   owner's network rules, the key's own locks, and its scopes cut to what
 *   the owner holds now. A key reaches what its owner reaches on the
 *   screens, venue by venue, and nothing a screen would not show them.
 * - The scope a route needs is the permission the matching screen asks
 *   (`hospitality.menu.read`, `hospitality.stock.write`, ...); a key without
 *   it, or the coarse `hospitality.use`/`hospitality.manage` stored before
 *   the split that already grants it, is 403.
 * - Each key is rate-limited per minute: reads, writes and reports apart.
 * - Input is parsed with zod before anything is read; a bad field is 400.
 * - A refusal from the business rules answers in the owner's language with
 *   its own status; anything else is logged here and answered as a generic
 *   500, since those messages name internals.
 * - Never cached: `cache-control: no-store` on every answer.
 *
 * Writes go through the same lib functions the screens call, acting as the
 * key's owner, so they leave the same audit entries and live events.
 *
 * Server-only.
 */

import { asCatalogOwner } from "./catalog-owner";
import { stampOrg, shelfForUser } from "./shelf";
import { ZodError, type z } from "zod";
import { prisma } from "@polaris/db";
import { host } from "@polaris/app-host";
import { HospitalityRefusal } from "./outcome";
import { hospitalityT, hospitalityTFor, type HospitalityTranslator } from "./i18n";
import { API_ERRORS, queryOf, refusalCode, type ApiErrorCode } from "../model/api";
import type { Actor } from "./audit";
import type { HospitalityKey } from "../../messages";
import { granting, own, type FloorPermission, type VenuePermission } from "./own-permission";

export type ApiScope = FloorPermission | VenuePermission;
/** Which per-minute budget a call spends. */
export type ApiWeight = "read" | "write" | "report";

/** Calls one key may make in a minute, per kind: generous for a sync, a ceiling for a loop. */
export const API_LIMITS: Readonly<Record<ApiWeight, number>> = { read: 240, write: 30, report: 20 };
const WINDOW_MS = 60_000;
/** The largest JSON body a write takes. */
export const MAX_BODY_BYTES = 64 * 1024;

const NO_STORE = { "cache-control": "no-store" } as const;

/** Who is calling: the key, its owner as the actor the lib functions take, and their words. */
export interface ApiCaller {
    readonly keyId: string;
    readonly userId: string;
    readonly scopes: readonly string[];
    readonly actor: Actor;
    readonly t: HospitalityTranslator;
}

/** A refusal this layer makes itself, with its code and the message's key. */
export class ApiProblem extends Error {
    constructor(
        readonly code: ApiErrorCode,
        readonly key: HospitalityKey,
        readonly values?: Record<string, string | number>,
        readonly headers?: Record<string, string>
    ) {
        super(code);
    }
}

export interface ApiCall {
    readonly caller: ApiCaller;
    readonly request: Request;
    readonly url: URL;
    readonly params: Readonly<Record<string, string>>;
    /** The query string, one value per name. */
    readonly query: Record<string, string>;
}

/** What a handler answers: a body for 200, or a status with one. */
export type ApiAnswer = { readonly status?: number; readonly body: unknown };

type Segment = { params: Promise<Record<string, string>> };

function problem(code: ApiErrorCode, message: string, headers?: Record<string, string>): Response {
    return Response.json({ error: { code, message } }, { status: API_ERRORS[code], headers: { ...NO_STORE, ...headers } });
}

/** A key with `scope`, or 403. Handlers whose scope depends on the input call it. */
export function need(caller: Pick<ApiCaller, "scopes">, scope: ApiScope): void {
    if (!granting(scope).some((one) => caller.scopes.includes(own(one)))) throw new ApiProblem("forbidden", "api.forbidden", { scope });
}

/** The query parsed against `schema`, or 400. */
export function parseQuery<S extends z.ZodTypeAny>(call: ApiCall, schema: S): z.infer<S> {
    return schema.parse(call.query);
}

/** The JSON body parsed against `schema`, or 400; read no further than `limit` bytes (`MAX_BODY_BYTES` unless a route takes more). */
export async function parseBody<S extends z.ZodTypeAny>(request: Request, schema: S, limit = MAX_BODY_BYTES): Promise<z.infer<S>> {
    const declared = Number(request.headers.get("content-length") ?? "0");
    if (declared > limit) throw new ApiProblem("invalid", "api.tooLarge");
    const text = await request.text();
    if (Buffer.byteLength(text, "utf8") > limit) throw new ApiProblem("invalid", "api.tooLarge");
    let raw: unknown;
    try {
        raw = text.trim() === "" ? {} : JSON.parse(text);
    } catch {
        throw new ApiProblem("invalid", "api.invalid", { field: "body" });
    }
    return schema.parse(raw);
}

/** Spend one call of the key's budget; the seconds to wait when it is spent. */
async function throttle(keyId: string, weight: ApiWeight): Promise<number | null> {
    const buckets: Array<[string, number]> = [[`hospitality.api.read:${keyId}`, API_LIMITS.read]];
    if (weight !== "read") buckets.push([`hospitality.api.${weight}:${keyId}`, API_LIMITS[weight]]);
    for (const [bucket, limit] of buckets) {
        const result = await host.rateLimitService.rateLimit(bucket, limit, WINDOW_MS);
        if (!result.ok) return Math.max(1, Math.ceil(result.retryAfterMs / 1000));
    }
    return null;
}

/** The key's owner, named as the venue's records name whoever acted. */
async function ownerActor(userId: string): Promise<Actor> {
    const person = await prisma.user.findUnique({ where: { id: userId }, select: { name: true } });
    return { id: userId, name: person?.name ?? "" };
}

/**
 * One route of the API: the key, its scope and budget, then `handler`, with
 * every failure turned into `{ error: { code, message } }`.
 */
export function apiRoute(spec: { readonly scope: ApiScope; readonly weight: ApiWeight }, handler: (call: ApiCall) => Promise<ApiAnswer>) {
    return async (request: Request, segment?: Segment): Promise<Response> => {
        const principal = await host.apiKeyAuth.authenticateApiKey(request);
        if (!principal) return problem("unauthorized", (await hospitalityT())("api.unauthorized"));
        const { t } = await hospitalityTFor(principal.userId);
        try {
            // The budget first: a key that keeps calling what it may not still spends it.
            const wait = await throttle(principal.keyId, spec.weight);
            if (wait !== null) throw new ApiProblem("rate_limited", "api.rateLimited", { seconds: wait }, { "retry-after": String(wait) });
            need({ scopes: principal.scopes }, spec.scope);
            const url = new URL(request.url);
            const caller: ApiCaller = { keyId: principal.keyId, userId: principal.userId, scopes: principal.scopes, actor: await ownerActor(principal.userId), t };
            const params = (await segment?.params) ?? {};
            // A key carries no open workspace: its owner's shelf, until the call names a venue.
            const owner = host.workspaceScope?.currentShelf !== undefined ? stampOrg(await shelfForUser(principal.userId)) : null;
            const answer = await asCatalogOwner(owner, () => handler({ caller, request, url, params, query: queryOf(url) }));
            return Response.json(answer.body, { status: answer.status ?? 200, headers: NO_STORE });
        } catch (caught) {
            if (caught instanceof ApiProblem) return problem(caught.code, t(caught.key, caught.values), caught.headers);
            if (caught instanceof ZodError) {
                const field = caught.issues[0]?.path.join(".") || "body";
                return problem("invalid", t("api.invalid", { field }));
            }
            if (caught instanceof HospitalityRefusal) return problem(refusalCode(caught.key), t(caught.key, caught.values));
            console.error("hospitality: an API call failed:", caught);
            return problem("failed", t("api.failed"));
        }
    };
}

/** 404 in the caller's words. */
export function notFound(): never {
    throw new ApiProblem("not_found", "api.notFound");
}
