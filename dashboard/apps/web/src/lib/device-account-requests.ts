/**
 * The account switcher's reads and presses, asked through
 * `api/account/device-accounts` (see there for why a route and not a server
 * action). Each answers exactly what the action it replaces answers, and
 * rejects the same way, so the caller's failure handling is unchanged.
 *
 * Every step gives up after a while: a list that never hears back is a skeleton
 * that never ends, and one that fails offers Retry.
 */

import { sendAction } from "@/lib/poll-fetch";
import type * as actions from "@/app/device-account-actions";

type Answer<F extends (...args: never[]) => Promise<unknown>> = Awaited<ReturnType<F>>;

/** Longer than a server that is merely slow, shorter than anybody waits. */
export const DEVICE_ACCOUNTS_TIMEOUT_MS = 15_000;

function step<T>(op: string, body: Record<string, string> = {}): Promise<T> {
    return sendAction<T>(
        `/api/account/device-accounts/${op}`,
        body,
        AbortSignal.timeout(DEVICE_ACCOUNTS_TIMEOUT_MS)
    );
}

export const listDeviceAccounts = () => step<Answer<typeof actions.deviceAccountsAction>>("list");

export const switchDeviceAccount = (sessionId: string) =>
    step<Answer<typeof actions.switchAccountAction>>("switch", { sessionId });

/** Without an id, the account this browser is acting as. */
export const signOutDeviceAccount = (sessionId?: string) =>
    step<Answer<typeof actions.signOutAccountAction>>("sign-out", sessionId ? { sessionId } : {});

export const signOutAllDeviceAccounts = () =>
    step<Answer<typeof actions.signOutAllAccountsAction>>("sign-out-all");

export const prepareAddDeviceAccount = () =>
    step<Answer<typeof actions.prepareAddAccountAction>>("prepare-add");
