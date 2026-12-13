/**
 * The rows auth reads and writes, over Prisma, in the shape every installed
 * Polaris already holds:
 *
 * - Ids are `randomUUID()` for User, Session, Account and Verification; an id
 *   the caller supplies is kept.
 * - Only the auth columns are written or read back (section F of
 *   docs/own-auth-migration.md); the rest of a row is the app's.
 * - A user is created with `emailVerified`, `twoFactorEnabled` and `isAdmin`
 *   false unless given, the email lower-cased; every create stamps
 *   `createdAt`/`updatedAt`, and every update moves `updatedAt`.
 * - A session's token is 32 of `a-zA-Z0-9`; it lasts `expiresIn`, or one day
 *   for a browser that asked not to be remembered, and records the client
 *   address and user agent of the request that made it.
 * - A verification value is looked up newest first. Expired values are swept
 *   at most once a minute, and an expired value that is found is removed.
 * - Create hooks run as configured: a `before` that returns false cancels the
 *   write (the call returns null), one that returns `{ data }` amends it; an
 *   `after` sees the stored row.
 */

import { randomUUID } from "node:crypto";
import { newSessionToken } from "./random.js";
import { clientAddress } from "./rate-limit.js";
import type { SessionStore } from "./session.js";

type Row = Record<string, unknown>;

/** The part of a Prisma model delegate the store uses. */
export interface ModelDelegate {
    create(args: { data: Row; select?: Record<string, unknown> }): Promise<Row>;
    findFirst(args: { where: Row; select?: Record<string, unknown> }): Promise<Row | null>;
    findMany(args: {
        where: Row;
        take?: number;
        orderBy?: Record<string, "asc" | "desc">;
        select?: Record<string, unknown>;
    }): Promise<Row[]>;
    update(args: { where: Row; data: Row; select?: Record<string, unknown> }): Promise<Row>;
    deleteMany(args: { where: Row }): Promise<{ count: number }>;
}

export interface AuthPrisma {
    readonly user: ModelDelegate;
    readonly session: ModelDelegate;
    readonly account: ModelDelegate;
    readonly verification: ModelDelegate;
}

export const AUTH_COLUMNS = {
    user: [
        "id",
        "name",
        "email",
        "emailVerified",
        "image",
        "createdAt",
        "updatedAt",
        "twoFactorEnabled",
        "isAdmin",
        "username"
    ],
    session: [
        "id",
        "expiresAt",
        "token",
        "createdAt",
        "updatedAt",
        "ipAddress",
        "userAgent",
        "userId"
    ],
    account: [
        "id",
        "accountId",
        "providerId",
        "userId",
        "accessToken",
        "refreshToken",
        "idToken",
        "accessTokenExpiresAt",
        "refreshTokenExpiresAt",
        "scope",
        "password",
        "createdAt",
        "updatedAt"
    ],
    verification: ["id", "identifier", "value", "expiresAt", "createdAt", "updatedAt"]
} as const;

type Model = keyof typeof AUTH_COLUMNS;

/** Values a create fills in when the caller left them out. */
const CREATE_DEFAULTS: Record<Model, Record<string, () => unknown>> = {
    user: {
        emailVerified: () => false,
        twoFactorEnabled: () => false,
        isAdmin: () => false,
        createdAt: () => new Date(),
        updatedAt: () => new Date()
    },
    session: { createdAt: () => new Date() },
    account: { createdAt: () => new Date() },
    verification: { createdAt: () => new Date(), updatedAt: () => new Date() }
};

const VERIFICATION_SWEEP_MS = 60_000;

export interface StoredUser extends Row {
    id: string;
    email: string;
}

export interface StoredSessionRow extends Row {
    id: string;
    token: string;
    userId: string;
    expiresAt: Date;
    createdAt: Date;
    updatedAt: Date;
}

/** What a create hook is given besides the row: the endpoint context, when there is one. */
export type HookContext = unknown;

export interface CreateHooks<T> {
    readonly before?: (
        row: T,
        context: HookContext
    ) => Promise<boolean | { data: Partial<T> } | void> | boolean | { data: Partial<T> } | void;
    readonly after?: (row: T, context: HookContext) => Promise<void> | void;
}

export interface StoreHooks {
    readonly user?: { readonly create?: CreateHooks<Row> };
    readonly session?: { readonly create?: CreateHooks<Row> };
    readonly account?: { readonly create?: CreateHooks<Row> };
    readonly verification?: { readonly create?: CreateHooks<Row> };
}

export interface AuthStoreOptions {
    /** Seconds a new session lasts. */
    readonly expiresIn: number;
    readonly hooks?: StoreHooks;
    readonly generateId?: () => string;
}

function select(model: Model): Record<string, true> {
    return Object.fromEntries(AUTH_COLUMNS[model].map((column) => [column, true]));
}

/** The auth columns of `data`, defaults filled in for a create. */
function columns(model: Model, data: Row, action: "create" | "update"): Row {
    const out: Row = {};
    for (const column of AUTH_COLUMNS[model]) {
        let value = data[column];
        if (value === undefined && action === "create") value = CREATE_DEFAULTS[model][column]?.();
        if (value === undefined && action === "update" && column === "updatedAt")
            value = new Date();
        if (value !== undefined) out[column] = value;
    }
    return out;
}

function isNotFound(error: unknown): boolean {
    return (error as { code?: unknown } | null)?.code === "P2025";
}

export function createAuthStore(prisma: AuthPrisma, options: AuthStoreOptions) {
    const generateId = options.generateId ?? randomUUID;
    let nextSweepAt = 0;

    async function create(model: Model, data: Row, context?: HookContext): Promise<Row | null> {
        const hooks = options.hooks?.[model]?.create;
        let row = data;
        if (hooks?.before) {
            const result = await hooks.before(row, context);
            if (result === false) return null;
            if (result && typeof result === "object" && "data" in result)
                row = { ...row, ...result.data };
        }
        const values = columns(model, row, "create");
        values.id = "id" in row && row.id !== undefined ? row.id : generateId();
        const created = await prisma[model].create({ data: values, select: select(model) });
        if (hooks?.after) await hooks.after(created, context);
        return created;
    }

    async function findSession(
        token: string
    ): Promise<{ session: StoredSessionRow; user: StoredUser } | null> {
        const found = await prisma.session.findFirst({
            where: { token },
            select: { ...select("session"), user: { select: select("user") } }
        });
        if (!found) return null;
        const { user, ...session } = found;
        if (!user) return null;
        return { session: session as StoredSessionRow, user: user as StoredUser };
    }

    async function updateSession(token: string, change: Row): Promise<StoredSessionRow | null> {
        try {
            return (await prisma.session.update({
                where: { token },
                data: columns("session", change, "update"),
                select: select("session")
            })) as StoredSessionRow;
        } catch (error) {
            if (isNotFound(error)) return null;
            throw error;
        }
    }

    async function deleteSession(token: string): Promise<void> {
        await prisma.session.deleteMany({ where: { token } });
    }

    return {
        findSession,
        updateSession,
        deleteSession,

        async createSession(
            userId: string,
            input: {
                readonly dontRemember?: boolean;
                readonly override?: Row;
                readonly overrideAll?: boolean;
                readonly headers?: Headers;
                readonly context?: HookContext;
            } = {}
        ): Promise<StoredSessionRow | null> {
            const { id: _ignored, ...rest } = input.override ?? {};
            const at = Date.now();
            const data: Row = {
                ipAddress: input.headers ? clientAddress(input.headers) || "" : "",
                userAgent: input.headers?.get("user-agent") || "",
                ...rest,
                expiresAt: new Date(at + (input.dontRemember ? 86_400 : options.expiresIn) * 1000),
                userId,
                token: newSessionToken(),
                createdAt: rest.createdAt ?? new Date(),
                updatedAt: new Date(),
                ...(input.overrideAll ? rest : {})
            };
            return (await create("session", data, input.context)) as StoredSessionRow | null;
        },

        async findUserById(id: string): Promise<StoredUser | null> {
            if (!id) return null;
            return (await prisma.user.findFirst({
                where: { id },
                select: select("user")
            })) as StoredUser | null;
        },

        async createUser(user: Row, context?: HookContext): Promise<StoredUser | null> {
            const data: Row = {
                createdAt: new Date(),
                updatedAt: new Date(),
                ...user,
                email: typeof user.email === "string" ? user.email.toLowerCase() : user.email
            };
            return (await create("user", data, context)) as StoredUser | null;
        },

        async linkAccount(account: Row, context?: HookContext): Promise<Row | null> {
            return create(
                "account",
                { createdAt: new Date(), updatedAt: new Date(), ...account },
                context
            );
        },

        async createVerificationValue(
            value: { identifier: string; value: string; expiresAt: Date } & Row,
            context?: HookContext
        ): Promise<Row | null> {
            return create(
                "verification",
                { createdAt: new Date(), updatedAt: new Date(), ...value },
                context
            );
        },

        async findVerificationValue(identifier: string): Promise<Row | null> {
            const [found = null] = await prisma.verification.findMany({
                where: { identifier },
                orderBy: { createdAt: "desc" },
                take: 1,
                select: select("verification")
            });
            const now = Date.now();
            if (now >= nextSweepAt) {
                nextSweepAt = now + VERIFICATION_SWEEP_MS;
                await prisma.verification.deleteMany({
                    where: { expiresAt: { lt: new Date(now) } }
                });
            } else if (found && new Date(found.expiresAt as Date).getTime() < now) {
                await prisma.verification.deleteMany({
                    where: { identifier: found.identifier, expiresAt: { lt: new Date(now) } }
                });
            }
            return found;
        },

        /** The three calls a session read makes, over this store. */
        sessions(): SessionStore<StoredSessionRow, StoredUser> {
            return {
                find: findSession,
                renew: (token, change) => updateSession(token, change),
                remove: deleteSession
            };
        }
    };
}

export type AuthStore = ReturnType<typeof createAuthStore>;
