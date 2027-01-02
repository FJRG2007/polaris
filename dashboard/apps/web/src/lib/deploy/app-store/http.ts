/**
 * What every `/api/v1/store` route shares: whose store it is, whether there is
 * room to write, and how a refusal is said.
 */

import { ZodError } from "zod";
import { StoreRefusal } from "./refusal";
import { environmentWithKey } from "./keys";
import { appBaseUrl } from "@/lib/domain-service";
import { localDisk } from "@/lib/deploy/local-disk";

const NO_STORE = { "cache-control": "no-store" };
/** Asked at once by one environment. Past this the next is told to wait, so one
 *  app in a loop cannot keep the rest of Polaris from its database. */
const AT_ONCE = 48;
/** Left free for Polaris itself on the disk it runs from. */
const KEEP_FREE_BYTES = 1024 ** 3;
const DISK_FRESH_MS = 15_000;

export interface StoreRouteContext {
    readonly environmentId: string;
    readonly request: Request;
    readonly query: Readonly<Record<string, string>>;
}

const busy = new Map<string, number>();
let disk: { free: number | null; readAt: number } | null = null;

export const answer = (data: unknown, status = 200) => Response.json(data, { status, headers: NO_STORE });

/** Refuse a write the machine has no room for, before it is taken. */
export async function requireRoom(bytes: number): Promise<void> {
    if (!disk || Date.now() - disk.readAt > DISK_FRESH_MS) {
        const now = await localDisk();
        disk = { free: now && now.total - now.used, readAt: Date.now() };
    }
    if (disk.free !== null && disk.free - bytes < KEEP_FREE_BYTES)
        throw new StoreRefusal(507, "The server is out of room. Free some space on it and try again.");
}

export async function storeBaseUrl(): Promise<string> {
    return (await appBaseUrl()).replace(/\/$/, "");
}

export function storeRoute(handler: (context: StoreRouteContext) => Promise<Response>) {
    return async (request: Request): Promise<Response> => {
        let holding: string | null = null;
        try {
            const key = /^bearer\s+(\S+)\s*$/i.exec(request.headers.get("authorization") ?? "")?.[1];
            const environmentId = key ? await environmentWithKey(key) : null;
            if (!environmentId)
                throw new StoreRefusal(401, "Send the key this environment's services are given, as a bearer token.");
            const now = busy.get(environmentId) ?? 0;
            if (now >= AT_ONCE)
                return Response.json(
                    { error: "Too many calls at the same time. Try again in a second." },
                    { status: 429, headers: { ...NO_STORE, "retry-after": "1" } }
                );
            busy.set(environmentId, now + 1);
            holding = environmentId;
            const query = Object.fromEntries(new URL(request.url).searchParams);
            return await handler({ environmentId, request, query });
        } catch (caught) {
            if (caught instanceof ZodError) {
                const first = caught.issues[0];
                const where = first?.path.join(".");
                return answer({ error: where ? `${where}: ${first?.message}` : (first?.message ?? "Bad request") }, 400);
            }
            if (caught instanceof StoreRefusal) return answer({ error: caught.message }, caught.status);
            console.error(`polaris: ${request.method} ${new URL(request.url).pathname} failed:`, caught);
            return answer({ error: "Polaris could not do that. Try again." }, 500);
        } finally {
            if (holding) {
                const left = (busy.get(holding) ?? 1) - 1;
                if (left > 0) busy.set(holding, left);
                else busy.delete(holding);
            }
        }
    };
}
