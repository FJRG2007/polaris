/**
 * Asking another platform what it runs, with the key somebody typed for it.
 *
 * The key is held for the reading and never stored. An address on a private
 * network is reached only for an administrator, as everywhere else Polaris goes
 * where somebody tells it to.
 *
 * Server-only.
 */

import { z, type ZodTypeAny } from "zod";
import { createGate } from "@/lib/concurrency-gate";
import {
    configuredRequest,
    readCapped,
    RefusedAddressError,
    type ServerTls
} from "@/lib/safe-fetch";

export const REFUSALS = [
    "address",
    "privateAddress",
    "unreachable",
    "certificate",
    "unauthorized",
    "codeNeeded",
    "forbidden",
    "otherServer",
    "moved",
    "tooMuch",
    "clusterFile",
    "clusterProgram",
    "configFile",
    "configMissing",
    "repository",
    "serverOwner",
    "serverSilent",
    "empty"
] as const;
export type RefusalCode = (typeof REFUSALS)[number];

/** Why a platform could not be read, for the screen to word. */
export class PlatformRefusal extends Error {
    public constructor(public readonly code: RefusalCode) {
        super(code);
        this.name = "PlatformRefusal";
    }
}

const TIMEOUT_MS = 20_000;
const ANSWER_MOST = 32 * 1024 * 1024;
const AT_ONCE = 6;

/** Codes OpenSSL and Node give a certificate that does not check out. */
const CERTIFICATE = /CERT|SELF_SIGNED|UNABLE_TO_(VERIFY|GET)|ALTNAME|ERR_TLS/;

function reasonOf(error: unknown): RefusalCode {
    if (error instanceof RefusedAddressError) return "privateAddress";
    for (let at: unknown = error; at instanceof Error; at = at.cause) {
        if (/private address/.test(at.message)) return "privateAddress";
        if (CERTIFICATE.test(String((at as { code?: unknown }).code ?? ""))) return "certificate";
    }
    return "unreachable";
}

export interface PlatformClient {
    readonly base: string;
    get<S extends ZodTypeAny>(path: string, schema: S): Promise<z.output<S>>;
    post<S extends ZodTypeAny>(path: string, body: unknown, schema: S): Promise<z.output<S>>;
    /** Null where there is nothing there, or nothing this key may see. */
    maybe<S extends ZodTypeAny>(path: string, schema: S): Promise<z.output<S> | null>;
}

export interface ClientOptions {
    readonly headers: Readonly<Record<string, string>>;
    readonly allowPrivate: boolean;
    readonly tls?: ServerTls;
}

export function platformClient(base: string, options: ClientOptions): PlatformClient {
    const gate = createGate(AT_ONCE);
    const ask = async (path: string, schema: ZodTypeAny, body?: unknown): Promise<unknown> => {
        let response: Response;
        try {
            response = await gate.run(() =>
                configuredRequest(
                    `${base}${path}`,
                    {
                        ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }),
                        headers: {
                            Accept: "application/json",
                            ...(body === undefined ? {} : { "Content-Type": "application/json" }),
                            ...options.headers
                        },
                        timeoutMs: TIMEOUT_MS
                    },
                    { allowPrivate: options.allowPrivate, ...(options.tls ? { tls: options.tls } : {}) }
                )
            );
        } catch (error) {
            throw new PlatformRefusal(reasonOf(error));
        }
        if (!response.ok) {
            await response.body?.cancel().catch(() => undefined);
            if (response.status === 401) throw new PlatformRefusal("unauthorized");
            if (response.status === 403) throw new PlatformRefusal("forbidden");
            if (response.status >= 300 && response.status < 400) throw new PlatformRefusal("moved");
            throw new PlatformRefusal(response.status >= 500 ? "unreachable" : "otherServer");
        }
        const bytes = await readCapped(
            response as unknown as Parameters<typeof readCapped>[0],
            ANSWER_MOST
        ).catch(() => {
            throw new PlatformRefusal("unreachable");
        });
        if (!bytes) throw new PlatformRefusal("tooMuch");
        let parsed: unknown;
        try {
            parsed = JSON.parse(new TextDecoder().decode(bytes));
        } catch {
            throw new PlatformRefusal("otherServer");
        }
        const read = schema.safeParse(parsed);
        if (!read.success) throw new PlatformRefusal("otherServer");
        return read.data;
    };
    return {
        base,
        get: (path, schema) => ask(path, schema),
        post: (path, body, schema) => ask(path, schema, body),
        maybe: async (path, schema) => {
            try {
                return await ask(path, schema);
            } catch (error) {
                if (
                    error instanceof PlatformRefusal &&
                    (error.code === "forbidden" || error.code === "otherServer")
                )
                    return null;
                throw error;
            }
        }
    };
}

/** Fields these platforms leave null, absent or as a number, as text or null. */
export const text = z
    .union([z.string(), z.number(), z.boolean()])
    .nullish()
    .transform((value) => (value === null || value === undefined ? null : String(value)))
    .catch(null);
export const count = z
    .union([z.number(), z.string()])
    .nullish()
    .transform((value) => {
        const number = Number(value);
        const given = value !== null && value !== undefined && value !== "";
        return given && Number.isFinite(number) ? number : null;
    })
    .catch(null);
export const flag = z
    .union([z.boolean(), z.number(), z.string()])
    .nullish()
    .transform((value) => value === true || value === 1 || value === "1" || value === "true")
    .catch(false);
/** A list whose unreadable rows are left out, rather than refusing the rest. */
export const rows = <S extends ZodTypeAny>(schema: S) =>
    z
        .array(z.unknown())
        .nullish()
        .transform((list) =>
            (list ?? []).flatMap((entry): z.output<S>[] => {
                const read = schema.safeParse(entry);
                return read.success ? [read.data] : [];
            })
        );
