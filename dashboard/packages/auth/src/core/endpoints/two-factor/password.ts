/** The password a second-factor control asks for. */

import { AuthError } from "../../errors.js";
import { ACCOUNT_ERRORS, assertPasswordNotTooLong, type AccountEndpointContext } from "../kit.js";

export const invalidPassword = () =>
    AuthError.of("BAD_REQUEST", ACCOUNT_ERRORS.INVALID_PASSWORD);

/** Whether the password is the account's; no stand-in hash when it has none. */
export async function matchesPassword(
    ctx: AccountEndpointContext<any>,
    userId: string,
    password: string
): Promise<boolean> {
    assertPasswordNotTooLong(ctx, password);
    const credential = await ctx.context.store.findCredentialAccount(userId);
    const hash = credential?.password;
    return !!hash && ctx.context.password.verify({ hash: String(hash), password });
}

/**
 * The same check for the endpoints that answer codes and addresses: a password
 * given for an account with none is still hashed, so the time says nothing.
 */
export async function assertAccountPassword(
    ctx: AccountEndpointContext<any>,
    userId: string,
    password: string
): Promise<void> {
    if (!password) throw invalidPassword();
    assertPasswordNotTooLong(ctx, password);
    const credential = await ctx.context.store.findCredentialAccount(userId);
    const hash = credential?.password;
    if (!hash) {
        await ctx.context.password.hash(password);
        throw invalidPassword();
    }
    if (!(await ctx.context.password.verify({ hash: String(hash), password })))
        throw invalidPassword();
}
