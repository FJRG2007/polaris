/**
 * The name a passkey gets when nobody typed one: who keeps it, read from its
 * AAGUID, and the browser that made it - "Windows Hello - Chrome on Windows".
 *
 * Server only: the AAGUID list is too large to send to a browser for a name it
 * only learns once the ceremony is over.
 */

import { prisma } from "@polaris/db";
import aaguids from "./passkey-aaguids.json";
import { getTranslations } from "@/lib/i18n/request";
import { passkeyDeviceLabel } from "@/lib/passkey-device-label";
import { numberedPasskeyName, passkeyNameKey, PASSKEY_NAME_MAX } from "@polaris/core";

const NAMES: ReadonlyMap<string, string> = new Map(Object.entries(aaguids.names));

/** What a row without a name was listed as, in case it was ever stored. */
const UNNAMED = "Unnamed passkey";

/** The passkey provider or security key an AAGUID stands for, or null. An
 *  all-zero one, which many authenticators report, is not in the list. */
export function passkeyProviderName(aaguid: string | null | undefined): string | null {
    return (aaguid && NAMES.get(aaguid.toLowerCase())) || null;
}

/** The provider and the device, dropping the device when both do not fit. */
export function derivedPasskeyName(
    provider: string | null,
    device: string | null,
    fallback: string
): string {
    const full = [provider, device].filter(Boolean).join(" - ") || fallback;
    const name = full.length > PASSKEY_NAME_MAX && provider ? provider : full;
    return name.slice(0, PASSKEY_NAME_MAX).trim();
}

export interface PasskeyOrigin {
    aaguid: string | null;
    userAgent: string | null;
    userAgentBrands: string | null;
    userAgentPlatform: string | null;
}

/** The name for one credential, in the language of this request. Not yet checked
 *  against the account's other names (`numberedPasskeyName`). */
export async function namePasskey(origin: PasskeyOrigin): Promise<string> {
    const t = await getTranslations("accountSecurity");
    const device = passkeyDeviceLabel(
        t,
        origin.userAgent,
        origin.userAgentBrands,
        origin.userAgentPlatform
    );
    return derivedPasskeyName(
        passkeyProviderName(origin.aaguid),
        device,
        t("passkeys.fallbackName")
    );
}

/**
 * Name the account's passkeys that were stored without one (registered before a
 * name was required). A name somebody gave is never touched: the condition is in
 * the update itself, so running it again, or twice at once, writes nothing more.
 */
export async function backfillPasskeyNames(userId: string): Promise<void> {
    const unnamed = { OR: [{ name: null }, { name: "" }, { name: UNNAMED }] };
    const rows = await prisma.passkey.findMany({
        where: { userId, ...unnamed },
        orderBy: { createdAt: "asc" },
        select: {
            id: true,
            aaguid: true,
            userAgent: true,
            userAgentBrands: true,
            userAgentPlatform: true
        }
    });
    if (rows.length === 0) return;
    const all = await prisma.passkey.findMany({ where: { userId }, select: { name: true } });
    const taken = new Set(
        all.flatMap((row) => (row.name && row.name !== UNNAMED ? [passkeyNameKey(row.name)] : []))
    );
    for (const row of rows) {
        const name = numberedPasskeyName(await namePasskey(row), taken);
        taken.add(passkeyNameKey(name));
        await prisma.passkey.updateMany({
            where: { id: row.id, userId, ...unnamed },
            data: { name }
        });
    }
}
