/**
 * The account endpoints as one set, and the context they run in.
 *
 * Built beside the library and not wired in: the deployment passes
 * `ACCOUNT_ENDPOINTS` to the router when it takes over these paths, with its
 * own hooks (sign-in recording, the enforced-domain gate) in the router's
 * hook lists and the store's create hooks.
 */

import type { Endpoint } from "../endpoint.js";
import { createAuthContext } from "../endpoint.js";
import { hashPassword, verifyPassword } from "../password.js";
import { signInEmail, signOut, signUpEmail } from "./sign-in.js";
import type { AccountContext, AccountLogger, PasswordHasher } from "./kit.js";
import { changeEmail, deleteUser, deleteUserCallback, updateUser } from "./user.js";
import { errorPage, oauthCallback, ok, sendVerificationEmail, verifyEmail } from "./verification.js";
import { getSession, listSessions, revokeOtherSessions, revokeSession, revokeSessions, updateSession } from "./session.js";
import { accountInfo, getAccessToken, linkSocial, listAccounts, refreshToken, signInSocial, unlinkAccount } from "./account.js";
import { changePassword, requestPasswordReset, resetPassword, resetPasswordCallback, verifyPassword as verifyAccountPassword } from "./password.js";

/** A new password is at least this long. */
export const MIN_PASSWORD_LENGTH = 10;
/** And at most this long. */
export const MAX_PASSWORD_LENGTH = 128;

export const ACCOUNT_ENDPOINTS: readonly Endpoint[] = [
    ok,
    errorPage,
    getSession,
    signInEmail,
    signInSocial,
    signUpEmail,
    signOut,
    oauthCallback,
    changePassword,
    changeEmail,
    requestPasswordReset,
    resetPassword,
    resetPasswordCallback,
    sendVerificationEmail,
    verifyEmail,
    verifyAccountPassword,
    updateUser,
    updateSession,
    deleteUser,
    deleteUserCallback,
    listSessions,
    revokeSession,
    revokeSessions,
    revokeOtherSessions,
    listAccounts,
    accountInfo,
    linkSocial,
    unlinkAccount,
    getAccessToken,
    refreshToken
];

export interface PasswordHasherOptions {
    /**
     * Asked when a password does not match its hash, before the check answers
     * no: true when the password still opens the account another way.
     */
    readonly fallback?: (input: { hash: string; password: string }) => Promise<boolean>;
    /** Spends a password a server action already proved, once; true when it was one. */
    readonly spendProven?: (input: { hash: string; password: string }) => boolean;
    /**
     * The least time in milliseconds a mismatch and a hash take, so the time
     * says neither whether a fallback had a record to try nor whether an
     * address exists. A match is never padded.
     */
    readonly floorMs?: () => number;
}

async function paddedFrom(began: number, floorMs: number): Promise<void> {
    const left = began + floorMs - Date.now();
    if (left > 0) await new Promise((resolve) => setTimeout(resolve, left));
}

/** The password check every account endpoint uses: the scheme itself plus the deployment's second opinion. */
export function createPasswordHasher(options: PasswordHasherOptions = {}): PasswordHasher {
    const floor = () => {
        try {
            return options.floorMs?.() ?? 0;
        } catch {
            return 0;
        }
    };
    return {
        hash: async (password) => {
            const began = Date.now();
            const hash = await hashPassword(password);
            await paddedFrom(began, floor());
            return hash;
        },
        verify: async (input) => {
            if (options.spendProven?.(input)) return true;
            const began = Date.now();
            if (await verifyPassword(input.hash, input.password)) return true;
            const opens = options.fallback ? await options.fallback(input).catch(() => false) : false;
            await paddedFrom(began, floor());
            return opens;
        }
    };
}

const SILENT: AccountLogger = { error() {}, warn() {}, info() {} };

/** The per-request context: the deployment's values plus the account defaults. */
export function createAccountContext(
    values: Pick<AccountContext, "secret" | "baseURL" | "trustedOrigins"> & {
        readonly store: AccountContext["store"];
        readonly policy: AccountContext["policy"];
        readonly authCookies: AccountContext["authCookies"];
        readonly createAuthCookie: AccountContext["createAuthCookie"];
        readonly logger?: AccountLogger;
        readonly password?: PasswordHasher;
    } & Record<string, unknown>
): AccountContext {
    const { password, logger, ...rest } = values;
    return createAuthContext({
        ...rest,
        logger: logger ?? SILENT,
        password: Object.assign(password ?? createPasswordHasher(), {
            minPasswordLength: MIN_PASSWORD_LENGTH,
            maxPasswordLength: MAX_PASSWORD_LENGTH
        })
    }) as AccountContext;
}
