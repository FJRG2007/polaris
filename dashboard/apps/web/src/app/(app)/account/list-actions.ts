"use server";

/**
 * The pages of the account's own lists, asked for by the browser as somebody
 * searches, cuts or scrolls one.
 *
 * Every action resolves the session and reads only the signed-in user's rows:
 * everything in a "use server" module is a callable endpoint, so an owner named
 * by the caller would be an invitation to read someone else's. The search, the
 * cuts, the cursor and the page size are validated before the database is asked
 * (`readListPage`), and nothing here writes - except the first page of the
 * sessions list, which records the reader's own devices before reading them.
 */

import { requireUser } from "@/lib/session";
import type { Page } from "@/lib/pagination/cursor";
import type { PasskeyView } from "@/lib/passkey-directory";
import { passkeysPage } from "@/lib/account-lists/passkeys";
import { readListPage } from "@/lib/account-lists/list-query";
import type { TrustedDeviceRow } from "@/lib/session-directory";
import type { BlockedDeviceView } from "@/lib/device-sessions/device-block";
import { blockedDevicesPage } from "@/lib/account-lists/blocked-devices";
import { trustedDevicesPage } from "@/lib/account-lists/trusted-devices";
import { sessionDevicesPage, type SessionDeviceView } from "@/lib/account-lists/session-devices";
import {
    blockedDeviceListSchema,
    passkeyListSchema,
    sessionDeviceListSchema,
    trustedDeviceListSchema,
    type BlockedDeviceListParams,
    type PasskeyListParams,
    type SessionDeviceListParams,
    type TrustedDeviceListParams
} from "@/lib/account-lists/filters";

/** A page of the passkeys and security keys table. */
export async function listPasskeysPageAction(
    cursor: string | null,
    params: PasskeyListParams,
    limit?: number
): Promise<Page<PasskeyView> | { error: string }> {
    const user = await requireUser();
    return readListPage(passkeyListSchema, { cursor, params, limit }, (narrow, from, size) =>
        passkeysPage(user.id, narrow, from, size)
    );
}

/** A page of the remembered devices table. */
export async function listTrustedDevicesPageAction(
    cursor: string | null,
    params: TrustedDeviceListParams,
    limit?: number
): Promise<Page<TrustedDeviceRow> | { error: string }> {
    const user = await requireUser();
    return readListPage(trustedDeviceListSchema, { cursor, params, limit }, (narrow, from, size) =>
        trustedDevicesPage(user.id, narrow, from, size)
    );
}

/** A page of the blocked devices table. */
export async function listBlockedDevicesPageAction(
    cursor: string | null,
    params: BlockedDeviceListParams,
    limit?: number
): Promise<Page<BlockedDeviceView> | { error: string }> {
    const user = await requireUser();
    return readListPage(blockedDeviceListSchema, { cursor, params, limit }, (narrow, from, size) =>
        blockedDevicesPage(user.id, narrow, from, size)
    );
}

/** A page of the sessions list, one device at a time with everything on it. */
export async function listSessionDevicesPageAction(
    cursor: string | null,
    params: SessionDeviceListParams,
    limit?: number
): Promise<Page<SessionDeviceView> | { error: string }> {
    const user = await requireUser();
    return readListPage(sessionDeviceListSchema, { cursor, params, limit }, (narrow, from, size) =>
        sessionDevicesPage(user, narrow, from, size)
    );
}
