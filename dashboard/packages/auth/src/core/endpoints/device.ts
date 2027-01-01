/**
 * Signing in by scanning the sign-in screen's QR code (RFC 8628): the waiting
 * screen holds a device code and polls with it, a signed-in device claims the
 * short user code and answers, and the approved exchange leaves the waiting
 * browser the session cookie every other sign-in leaves. Every path is sealed
 * from HTTP.
 *
 * A code is claimed by one account, answered by that account only, and
 * exchanged once.
 */

import { AuthError } from "../errors.js";
import { object, optional, rules } from "../schema.js";
import { defineEndpoint, type Endpoint } from "../endpoint.js";
import { sealedFromHttp, type EndpointPlugin } from "./plugin.js";
import { ALPHANUMERIC, USER_CODE, randomString } from "../random.js";
import { sessionOf, setSessionCookie, type AccountEndpointContext } from "./kit.js";

const CODE_PATH = "/device/code";
const VERIFY_PATH = "/device";
const APPROVE_PATH = "/device/approve";
const DENY_PATH = "/device/deny";
const TOKEN_PATH = "/device/token";

const GRANT = "urn:ietf:params:oauth:grant-type:device_code";
const GENERATION_ATTEMPTS = 3;
const DEVICE_CODE_LENGTH = 40;
const USER_CODE_LENGTH = 8;
const USER_CODE_PATTERN = new RegExp(`^[${USER_CODE}]+$`, "i");

export interface DeviceOptions {
    readonly expiresInSeconds: number;
    readonly intervalSeconds: number;
    readonly clientId: string;
}

type Status = "BAD_REQUEST" | "UNAUTHORIZED" | "FORBIDDEN" | "INTERNAL_SERVER_ERROR";

function refusal(status: Status, error: string, description: string): AuthError {
    return new AuthError(status, { error, error_description: description });
}

const badCode = (description: string) => refusal("BAD_REQUEST", "invalid_request", description);
const badGrant = (description: string) => refusal("BAD_REQUEST", "invalid_grant", description);
const serverError = (description: string) =>
    refusal("INTERNAL_SERVER_ERROR", "server_error", description);

interface CodeRow {
    id: string;
    userCode: string;
    userId: string | null;
    expiresAt: Date;
    status: string;
    lastPolledAt: Date | null;
    pollingInterval: number | null;
    clientId: string | null;
    scope: string | null;
}

/** The code as typed first, then with its separators and case taken out. */
async function findByUserCode(
    ctx: AccountEndpointContext,
    userCode: string
): Promise<CodeRow | null> {
    const find = async (value: string) => {
        const row = await ctx.context.store.findDeviceCode({ userCode: value });
        return row?.userCode === value ? (row as unknown as CodeRow) : null;
    };
    const exact = await find(userCode);
    if (exact) return exact;
    const normalized = userCode.replace(/[^a-zA-Z0-9]/g, "").toUpperCase();
    if (normalized === userCode || !USER_CODE_PATTERN.test(normalized)) return null;
    return find(normalized);
}

const expired = (row: CodeRow) => new Date(row.expiresAt) < new Date();

function requestCode(options: DeviceOptions): Endpoint {
    return defineEndpoint(
        CODE_PATH,
        {
            method: "POST",
            body: object({
                client_id: rules.string(),
                user_id: optional(rules.string()),
                scope: optional(rules.string())
            }),
            metadata: {
                noStore: true,
                allowedMediaTypes: ["application/json", "application/x-www-form-urlencoded"]
            }
        },
        async (raw) => {
            const ctx = raw as AccountEndpointContext<{
                client_id: string;
                user_id?: string;
                scope?: string;
            }>;
            const { client_id: clientId } = ctx.body;
            if (!clientId) throw badCode("client_id is required");
            if (clientId !== options.clientId)
                throw refusal("BAD_REQUEST", "invalid_client", "Invalid client ID");
            const expiresAt = new Date(Date.now() + options.expiresInSeconds * 1000);
            for (let attempt = 0; attempt < GENERATION_ATTEMPTS; attempt++) {
                const deviceCode = randomString(DEVICE_CODE_LENGTH, ALPHANUMERIC);
                const userCode = randomString(USER_CODE_LENGTH, USER_CODE);
                try {
                    await ctx.context.store.createDeviceCode({
                        deviceCode,
                        userCode,
                        userId: ctx.body.user_id || null,
                        expiresAt,
                        status: "pending",
                        pollingInterval: options.intervalSeconds * 1000,
                        clientId,
                        scope: ctx.body.scope || undefined
                    });
                } catch (error) {
                    if ((error as { code?: unknown } | null)?.code !== "P2002") throw error;
                    continue;
                }
                const page = new URL(VERIFY_PATH, ctx.context.baseURL);
                const complete = new URL(page);
                complete.searchParams.set("user_code", userCode);
                return {
                    device_code: deviceCode,
                    user_code: userCode,
                    verification_uri: page.toString(),
                    verification_uri_complete: complete.toString(),
                    expires_in: options.expiresInSeconds,
                    interval: options.intervalSeconds
                };
            }
            throw serverError("Failed to generate a unique device code");
        }
    );
}

const verifyCode: Endpoint = defineEndpoint(
    VERIFY_PATH,
    { method: "GET", query: object({ user_code: rules.string() }) },
    async (raw) => {
        const ctx = raw as AccountEndpointContext<unknown, { user_code: string }>;
        const { user_code } = ctx.query;
        const record = await findByUserCode(ctx, user_code);
        if (!record) throw badCode("Invalid user code");
        if (expired(record))
            throw refusal("BAD_REQUEST", "expired_token", "User code has expired");
        const session = await sessionOf(ctx, { fresh: true });
        const userId = session?.user.id;
        if (userId && !record.userId && record.status === "pending") {
            const claimed = await ctx.context.store.claimDeviceCode(
                { id: record.id, status: "pending", userId: null },
                { userId }
            );
            if (claimed) record.userId = userId;
            else {
                const current = await ctx.context.store.findDeviceCode({ id: record.id });
                if (!current) throw badCode("Invalid user code");
                record.userId = current.userId as string | null;
                record.status = current.status as string;
            }
        }
        const owner = userId !== undefined && record.userId === userId;
        return {
            user_code,
            status: record.status,
            ...(owner ? { client_id: record.clientId, scope: record.scope } : {})
        };
    }
);

function decide(path: string, status: "approved" | "denied", verb: string): Endpoint {
    return defineEndpoint(
        path,
        { method: "POST", body: object({ userCode: rules.string() }) },
        async (raw) => {
            const ctx = raw as AccountEndpointContext<{ userCode: string }>;
            const session = await sessionOf(ctx, { fresh: true });
            if (!session)
                throw refusal("UNAUTHORIZED", "unauthorized", "Authentication required");
            const record = await findByUserCode(ctx, ctx.body.userCode);
            if (!record) throw badCode("Invalid user code");
            if (expired(record))
                throw refusal("BAD_REQUEST", "expired_token", "User code has expired");
            if (record.status !== "pending") throw badCode("Device code already processed");
            if (!record.userId)
                throw badCode(
                    "Device code has not been claimed by a verifying session; call `GET /device` with the `user_code` while signed in before approving or denying"
                );
            if (record.userId !== session.user.id)
                throw refusal(
                    "FORBIDDEN",
                    "access_denied",
                    `You are not authorized to ${verb} this device authorization`
                );
            await ctx.context.store.claimDeviceCode(
                { id: record.id },
                { status, userId: session.user.id }
            );
            return { success: true };
        }
    );
}

function exchange(options: DeviceOptions): Endpoint {
    return defineEndpoint(
        TOKEN_PATH,
        {
            method: "POST",
            body: object({
                grant_type: rules.oneOf([GRANT]),
                device_code: rules.string(),
                client_id: rules.string()
            }),
            metadata: { noStore: true }
        },
        async (raw) => {
            const ctx = raw as AccountEndpointContext<{ device_code: string; client_id: string }>;
            const { device_code, client_id } = ctx.body;
            const { store } = ctx.context;
            if (client_id !== options.clientId)
                throw refusal("BAD_REQUEST", "invalid_client", "Invalid client ID");
            const record = (await store.findDeviceCode({
                deviceCode: device_code
            })) as unknown as CodeRow | null;
            if (!record) throw badGrant("Invalid device code");
            if (record.clientId && record.clientId !== client_id)
                throw badGrant("Client ID mismatch");
            if (
                record.lastPolledAt &&
                record.pollingInterval &&
                Date.now() - new Date(record.lastPolledAt).getTime() < record.pollingInterval
            )
                throw refusal("BAD_REQUEST", "slow_down", "Polling too frequently");
            await store.claimDeviceCode({ id: record.id }, { lastPolledAt: new Date() });
            if (expired(record)) {
                await store.spendDeviceCode({ id: record.id });
                throw refusal("BAD_REQUEST", "expired_token", "Device code has expired");
            }
            if (record.status === "pending")
                throw refusal("BAD_REQUEST", "authorization_pending", "Authorization pending");
            if (record.status === "denied") {
                await store.spendDeviceCode({ id: record.id });
                throw refusal("BAD_REQUEST", "access_denied", "Access denied");
            }
            if (record.status !== "approved" || !record.userId)
                throw serverError("Invalid device code status");
            const user = await store.findUserById(record.userId);
            if (!user) throw serverError("User not found");
            // The one step two exchanges race for: only the caller whose delete
            // removed the row goes on to a session.
            const spent = await store.spendDeviceCode({
                id: record.id,
                clientId: client_id,
                status: "approved"
            });
            if (!spent) throw badGrant("Invalid device code");
            const session = await store.createSession(user.id, {
                headers: ctx.headers,
                context: ctx
            });
            if (!session) throw serverError("Failed to create session");
            ctx.context.setNewSession({ session, user });
            return {
                access_token: session.token,
                token_type: "Bearer",
                expires_in: Math.floor(
                    (new Date(session.expiresAt).getTime() - Date.now()) / 1000
                ),
                scope: record.scope || ""
            };
        }
    );
}

export function deviceEndpoints(options: DeviceOptions): EndpointPlugin {
    return {
        endpoints: [
            requestCode(options),
            verifyCode,
            decide(APPROVE_PATH, "approved", "approve"),
            decide(DENY_PATH, "denied", "deny"),
            exchange(options)
        ],
        before: [
            sealedFromHttp(
                new Set([CODE_PATH, VERIFY_PATH, APPROVE_PATH, DENY_PATH, TOKEN_PATH])
            )
        ],
        // The exchange answers a token; the waiting browser needs the cookie.
        after: [
            {
                matcher: (ctx) => ctx.path === TOKEN_PATH,
                handler: async (raw) => {
                    const ctx = raw as AccountEndpointContext;
                    const issued = ctx.context.newSession;
                    if (issued) await setSessionCookie(ctx, issued);
                }
            }
        ]
    };
}
