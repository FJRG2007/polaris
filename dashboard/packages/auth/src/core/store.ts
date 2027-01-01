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

import { createHash, randomUUID } from "node:crypto";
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
    readonly twoFactor?: ModelDelegate;
    readonly passkey?: ModelDelegate;
    readonly deviceCode?: ModelDelegate;
    /** Run `work` in one database transaction over a client scoped to it. */
    $transaction?<T>(work: (client: AuthPrisma) => Promise<T>): Promise<T>;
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
    verification: ["id", "identifier", "value", "expiresAt", "createdAt", "updatedAt"],
    twoFactor: [
        "id",
        "userId",
        "secret",
        "backupCodes",
        "verified",
        "failedVerificationCount",
        "lockedUntil"
    ],
    /** Polaris's own passkey columns are the app's to write, never answered here. */
    passkey: [
        "id",
        "name",
        "publicKey",
        "userId",
        "credentialID",
        "counter",
        "deviceType",
        "backedUp",
        "transports",
        "createdAt",
        "aaguid"
    ],
    deviceCode: [
        "id",
        "deviceCode",
        "userCode",
        "userId",
        "expiresAt",
        "status",
        "lastPolledAt",
        "pollingInterval",
        "clientId",
        "scope"
    ]
} as const;

/**
 * The order an endpoint answers a row's fields in. A response body is
 * compared byte for byte by whoever stored it, so the order is part of the
 * format, whatever order the database hands the columns back in.
 */
export const OUTPUT_ORDER = {
    user: [
        "name",
        "email",
        "emailVerified",
        "image",
        "createdAt",
        "updatedAt",
        "twoFactorEnabled",
        "isAdmin",
        "username",
        "id"
    ],
    session: [
        "expiresAt",
        "token",
        "createdAt",
        "updatedAt",
        "ipAddress",
        "userAgent",
        "userId",
        "id"
    ],
    passkey: [
        "name",
        "publicKey",
        "userId",
        "credentialID",
        "counter",
        "deviceType",
        "backedUp",
        "transports",
        "createdAt",
        "aaguid",
        "id"
    ]
} as const;

/** A user or session row with its fields in answer order. */
export function ordered(model: keyof typeof OUTPUT_ORDER, row: Row): Row {
    const out: Row = {};
    for (const key of OUTPUT_ORDER[model]) out[key] = row[key];
    return out;
}

type Model = keyof typeof AUTH_COLUMNS;

/** The tables whose creation a deployment can hook. */
type HookedModel = "user" | "session" | "account" | "verification";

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
    verification: { createdAt: () => new Date(), updatedAt: () => new Date() },
    twoFactor: {},
    passkey: { createdAt: () => new Date() },
    deviceCode: {}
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

function buildStore(prisma: AuthPrisma, options: AuthStoreOptions) {
    const generateId = options.generateId ?? randomUUID;
    let nextSweepAt = 0;

    async function create(model: HookedModel, data: Row, context?: HookContext): Promise<Row | null> {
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
        const stored = await prisma[model].create({ data: values, select: select(model) });
        const created = model === "user" || model === "session" ? ordered(model, stored) : stored;
        if (hooks?.after) await hooks.after(created, context);
        return created;
    }

    function twoFactorTable(): ModelDelegate {
        if (!prisma.twoFactor) throw new Error("This store holds no second-factor table");
        return prisma.twoFactor;
    }

    function passkeyTable(): ModelDelegate {
        if (!prisma.passkey) throw new Error("This store holds no passkey table");
        return prisma.passkey;
    }

    function deviceCodeTable(): ModelDelegate {
        if (!prisma.deviceCode) throw new Error("This store holds no device code table");
        return prisma.deviceCode;
    }

    const passkeyRow = (row: Row) => ordered("passkey", row);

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
        return {
            session: ordered("session", session) as StoredSessionRow,
            user: ordered("user", user as Row) as StoredUser
        };
    }

    async function updateSession(token: string, change: Row): Promise<StoredSessionRow | null> {
        try {
            return ordered(
                "session",
                await prisma.session.update({
                    where: { token },
                    data: columns("session", change, "update"),
                    select: select("session")
                })
            ) as StoredSessionRow;
        } catch (error) {
            if (isNotFound(error)) return null;
            throw error;
        }
    }

    async function updateRow(
        model: HookedModel,
        where: Row,
        change: Row
    ): Promise<Row | null> {
        try {
            return await prisma[model].update({
                where,
                data: columns(model, change, "update"),
                select: select(model)
            });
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

        async findUserByEmail(
            email: string,
            options: { readonly includeAccounts?: boolean } = {}
        ): Promise<{ user: StoredUser; accounts: Row[] } | null> {
            const found = await prisma.user.findFirst({
                where: { email: email.toLowerCase() },
                select: select("user")
            });
            if (!found) return null;
            const normalize = (value: string) => value.normalize("NFC").toLowerCase();
            if (normalize(String(found.email)) !== normalize(email)) return null;
            const accounts = options.includeAccounts
                ? await prisma.account.findMany({
                      where: { userId: found.id },
                      select: select("account")
                  })
                : [];
            return { user: ordered("user", found) as StoredUser, accounts };
        },

        async findCredentialAccount(userId: string): Promise<Row | null> {
            return prisma.account.findFirst({
                where: { userId, providerId: "credential", accountId: userId },
                select: select("account")
            });
        },

        async findAccounts(userId: string): Promise<Row[]> {
            return prisma.account.findMany({ where: { userId }, select: select("account") });
        },

        /** The sessions of a user that have not run out. */
        async listSessions(userId: string): Promise<StoredSessionRow[]> {
            const rows = await prisma.session.findMany({
                where: { userId, expiresAt: { gt: new Date() } },
                select: select("session")
            });
            return rows.map((row) => ordered("session", row) as StoredSessionRow);
        },

        async deleteSessions(tokens: readonly string[]): Promise<void> {
            await prisma.session.deleteMany({ where: { token: { in: [...tokens] } } });
        },

        async deleteAccount(id: string): Promise<void> {
            await prisma.account.deleteMany({ where: { id } });
        },

        async deleteUserSessions(userId: string): Promise<void> {
            await prisma.session.deleteMany({ where: { userId } });
        },

        async updateAccount(id: string, data: Row): Promise<Row | null> {
            return updateRow("account", { id }, data);
        },

        /** Set the password of a user's own credential account. */
        async updatePassword(userId: string, password: string): Promise<void> {
            const rows = await prisma.account.findMany({
                where: { userId, providerId: "credential", accountId: userId },
                select: { id: true }
            });
            for (const row of rows) await updateRow("account", { id: row.id }, { password });
        },

        async updateUser(id: string, data: Row): Promise<StoredUser | null> {
            const change =
                typeof data.email === "string" && data.email
                    ? { ...data, email: data.email.toLowerCase() }
                    : data;
            const row = await updateRow("user", { id }, change);
            return row ? (ordered("user", row) as StoredUser) : null;
        },

        async updateUserByEmail(email: string, data: Row): Promise<StoredUser | null> {
            const found = await prisma.user.findFirst({
                where: { email: email.toLowerCase() },
                select: { id: true }
            });
            if (!found) return null;
            const row = await updateRow("user", { id: found.id }, data);
            return row ? (ordered("user", row) as StoredUser) : null;
        },

        /** Remove a user with their sessions and accounts. */
        async deleteUser(userId: string): Promise<void> {
            await prisma.session.deleteMany({ where: { userId } });
            await prisma.account.deleteMany({ where: { userId } });
            await prisma.user.deleteMany({ where: { id: userId } });
        },

        async deleteVerificationByIdentifier(identifier: string): Promise<void> {
            await prisma.verification.deleteMany({ where: { identifier } });
        },

        /**
         * Spend a single-use value: the newest row for the identifier is taken
         * and every older one goes with it. A value past its expiry is removed
         * all the same and answers null.
         */
        async consumeVerificationValue(identifier: string): Promise<Row | null> {
            const [latest] = await prisma.verification.findMany({
                where: { identifier },
                orderBy: { createdAt: "desc" },
                take: 1,
                select: select("verification")
            });
            if (!latest) return null;
            await prisma.verification.deleteMany({
                where: {
                    identifier,
                    id: { not: latest.id },
                    createdAt: { lte: latest.createdAt }
                }
            });
            const removed = await prisma.verification.deleteMany({ where: { id: latest.id } });
            if (removed.count === 0) return null;
            if (new Date(latest.expiresAt as Date) < new Date()) return null;
            return latest;
        },

        async findTwoFactor(userId: string): Promise<Row | null> {
            if (!prisma.twoFactor) return null;
            return prisma.twoFactor.findFirst({ where: { userId }, select: select("twoFactor") });
        },

        async createTwoFactor(data: Row): Promise<Row> {
            const row = { verified: true, failedVerificationCount: 0, ...data, id: generateId() };
            return twoFactorTable().create({
                data: columns("twoFactor", row, "create"),
                select: select("twoFactor")
            });
        },

        /**
         * Change one second-factor row, only while it still matches `where`.
         * Null when it no longer does, which is how two requests racing for
         * one backup code leave exactly one winner.
         */
        async updateTwoFactor(where: Row & { id: unknown }, data: Row): Promise<Row | null> {
            try {
                return await twoFactorTable().update({
                    where,
                    data,
                    select: select("twoFactor")
                });
            } catch (error) {
                if (isNotFound(error)) return null;
                throw error;
            }
        },

        /**
         * The sessions the given tokens name, in the order the tokens were
         * given, each once. A token that names nothing is left out.
         */
        async findSessions(
            tokens: readonly string[],
            options: { readonly onlyActive?: boolean } = {}
        ): Promise<{ session: StoredSessionRow; user: StoredUser }[]> {
            const wanted = [...new Set(tokens)];
            if (!wanted.length) return [];
            const rows = await prisma.session.findMany({
                where: {
                    token: { in: wanted },
                    ...(options.onlyActive ? { expiresAt: { gt: new Date() } } : {})
                },
                take: wanted.length,
                select: { ...select("session"), user: { select: select("user") } }
            });
            const byToken = new Map(rows.map((row) => [row.token as string, row]));
            return wanted.flatMap((token) => {
                const found = byToken.get(token);
                if (!found?.user) return [];
                const { user, ...session } = found;
                return [
                    {
                        session: ordered("session", session) as StoredSessionRow,
                        user: ordered("user", user as Row) as StoredUser
                    }
                ];
            });
        },

        /**
         * Take a short lock named by `identifier`: a row whose id is derived
         * from it, so only one caller can make it. False when another holds it.
         * The id is the one an installed Polaris derives, so two versions
         * running at once exclude each other.
         */
        async reserveVerificationValue(value: {
            identifier: string;
            value: string;
            expiresAt: Date;
        }): Promise<boolean> {
            const id = createHash("sha256")
                .update(`reserve:${value.identifier}`)
                .digest("base64url");
            const at = new Date();
            try {
                await prisma.verification.create({
                    data: { id, ...value, createdAt: at, updatedAt: at },
                    select: { id: true }
                });
            } catch (error) {
                if (await prisma.verification.findFirst({ where: { id }, select: { id: true } }))
                    return false;
                throw error;
            }
            return true;
        },

        async findPasskeys(userId: string): Promise<Row[]> {
            const rows = await passkeyTable().findMany({
                where: { userId },
                select: select("passkey")
            });
            return rows.map(passkeyRow);
        },

        /**
         * The passkey a browser named. Anything but text names none: a value of
         * another shape must never reach the query as a filter.
         */
        async findPasskeyByCredentialId(credentialID: unknown): Promise<Row | null> {
            if (typeof credentialID !== "string") return null;
            const row = await passkeyTable().findFirst({
                where: { credentialID },
                select: select("passkey")
            });
            return row ? passkeyRow(row) : null;
        },

        async findPasskey(id: string): Promise<Row | null> {
            const row = await passkeyTable().findFirst({
                where: { id },
                select: select("passkey")
            });
            return row ? passkeyRow(row) : null;
        },

        async createPasskey(data: Row): Promise<Row> {
            const row = { ...data, id: generateId() };
            return passkeyRow(
                await passkeyTable().create({
                    data: columns("passkey", row, "create"),
                    select: select("passkey")
                })
            );
        },

        async updatePasskey(id: string, data: Row): Promise<Row | null> {
            try {
                return passkeyRow(
                    await passkeyTable().update({
                        where: { id },
                        data,
                        select: select("passkey")
                    })
                );
            } catch (error) {
                if (isNotFound(error)) return null;
                throw error;
            }
        },

        async deletePasskey(id: string): Promise<void> {
            await passkeyTable().deleteMany({ where: { id } });
        },

        async createDeviceCode(data: Row): Promise<void> {
            await deviceCodeTable().create({
                data: columns("deviceCode", { ...data, id: generateId() }, "create"),
                select: { id: true }
            });
        },

        async findDeviceCode(where: { readonly [column: string]: string }): Promise<Row | null> {
            return deviceCodeTable().findFirst({ where, select: select("deviceCode") });
        },

        /**
         * Change one code only while it still matches `where`; false when it no
         * longer does, so two requests racing leave one winner.
         */
        async claimDeviceCode(where: Row, data: Row): Promise<boolean> {
            try {
                await deviceCodeTable().update({ where, data, select: { id: true } });
                return true;
            } catch (error) {
                if (isNotFound(error)) return false;
                throw error;
            }
        },

        /** Remove a code that still matches `where`; false when none did. */
        async spendDeviceCode(where: Row): Promise<boolean> {
            return (await deviceCodeTable().deleteMany({ where })).count > 0;
        },

        async deleteTwoFactor(userId: string): Promise<void> {
            await twoFactorTable().deleteMany({ where: { userId } });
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

type StoreBody = ReturnType<typeof buildStore>;

export interface AuthStore extends StoreBody {
    /**
     * Run `work` so every write it makes lands together or not at all. A
     * client with no transactions of its own runs it as plain calls.
     */
    transaction<T>(work: (tx: StoreBody) => Promise<T>): Promise<T>;
}

export function createAuthStore(prisma: AuthPrisma, options: AuthStoreOptions): AuthStore {
    return {
        ...buildStore(prisma, options),
        transaction: (work) =>
            prisma.$transaction
                ? prisma.$transaction((tx) => work(buildStore(tx, options)))
                : work(buildStore(prisma, options))
    };
}
