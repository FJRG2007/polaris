/**
 * One call to a Git server other than GitHub: who it is asked as, where its API
 * is, and what a failure looks like. `client` holds what is asked.
 *
 * Every answer goes through a schema, and an address on a private network is
 * reached only for a connection an administrator made (`allowPrivate`).
 *
 * Server-only.
 */

import { z } from "zod";
import type { ForgeAddress, ForgeKind } from "./address";
import { configuredRequest, readCapped } from "@/lib/safe-fetch";

/** A server, and who it is being asked as. */
export interface Forge extends ForgeAddress {
    /** Null reads what anybody can. */
    readonly token: string | null;
    readonly allowPrivate: boolean;
}

export interface ForgeAccount {
    readonly id: string;
    readonly login: string;
    readonly avatarUrl: string | null;
}

export interface ForgeRepo {
    /** `group/app`, as the server writes it. */
    readonly fullName: string;
    readonly defaultBranch: string;
    readonly private: boolean;
    readonly url: string;
    readonly host: ForgeKind;
}

export class ForgeError extends Error {
    public constructor(
        message: string,
        /** The HTTP status, or null when nothing answered. */
        public readonly status: number | null,
        /** The address is on a private network this connection may not reach. */
        public readonly refusedAddress = false
    ) {
        super(message);
        this.name = "ForgeError";
    }
}

const TIMEOUT_MS = 15_000;
const JSON_MOST = 8 * 1024 * 1024;

const hostOf = (forge: Forge) => forge.base.replace(/^https?:\/\//, "");

/** Where a server answers its API. Bitbucket's is on a host of its own. */
export function apiBase(forge: ForgeAddress): string {
    if (forge.kind === "bitbucket") return "https://api.bitbucket.org/2.0";
    return `${forge.base}${forge.kind === "gitlab" ? "/api/v4" : "/api/v1"}`;
}

export const unreadable = (forge: Forge, status: number) =>
    new ForgeError(`${hostOf(forge)} sent an answer that could not be read.`, status);

function headersOf(forge: Forge): Record<string, string> {
    if (!forge.token) return {};
    if (forge.kind === "gitlab") return { "PRIVATE-TOKEN": forge.token };
    const scheme = forge.kind === "bitbucket" ? "Bearer" : "token";
    return { Authorization: `${scheme} ${forge.token}` };
}

/** One call, refused by anything but an answer. */
export async function call(
    forge: Forge,
    path: string,
    sent?: unknown,
    /** For a change the host takes by another method than POST. */
    method: "POST" | "PATCH" | "PUT" = "POST"
): Promise<Response> {
    let address = `${apiBase(forge)}${path}`;
    // A renamed project answers with a redirect to its new place. Followed on
    // the same server only: the token goes with it.
    for (let hop = 0; hop < 3; hop += 1) {
        let response: Response;
        try {
            response = await configuredRequest(
                address,
                {
                    ...(sent === undefined ? {} : { method, body: JSON.stringify(sent) }),
                    headers: {
                        Accept: "application/json",
                        ...(sent === undefined ? {} : { "Content-Type": "application/json" }),
                        ...headersOf(forge)
                    },
                    timeoutMs: TIMEOUT_MS
                },
                { allowPrivate: forge.allowPrivate }
            );
        } catch (error) {
            const refused = error instanceof Error && error.name === "RefusedAddressError";
            throw new ForgeError(`${hostOf(forge)} could not be reached.`, null, refused);
        }
        const location =
            sent === undefined && response.status >= 300 && response.status < 400
                ? response.headers.get("location")
                : null;
        if (!location && response.ok) return response;
        await response.body?.cancel().catch(() => undefined);
        if (!location)
            throw new ForgeError(`${hostOf(forge)} answered ${response.status}.`, response.status);
        const next = new URL(location, address);
        if (next.origin !== new URL(apiBase(forge)).origin) break;
        address = next.href;
    }
    throw new ForgeError(`${hostOf(forge)} sent the request somewhere else.`, null);
}

export async function read<S extends z.ZodType>(
    forge: Forge,
    path: string,
    schema: S,
    sent?: unknown,
    method?: "POST" | "PATCH" | "PUT"
): Promise<{ data: z.output<S>; headers: Headers }> {
    const response = await call(forge, path, sent, method);
    const bytes = await readCapped(response as never, JSON_MOST);
    let body: unknown;
    try {
        body = bytes ? JSON.parse(new TextDecoder().decode(bytes)) : undefined;
    } catch {
        body = undefined;
    }
    const parsed = schema.safeParse(body);
    if (!parsed.success) throw unreadable(forge, response.status);
    return { data: parsed.data, headers: response.headers };
}

/** An avatar only when a page served over HTTPS can show it. */
export const secureUrl = (url: string | null | undefined) => (url?.startsWith("https://") ? url : null);
