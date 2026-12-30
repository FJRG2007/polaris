/**
 * The password in front of a public page. Stored hashed; typing it is
 * remembered in a signed cookie tied to that hash, so changing it asks again.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { cookies } from "next/headers";
import { host } from "@polaris/app-host";
import { hashLinkPassword, verifyLinkPassword } from "@polaris/core/link-password";

const SCOPE = "status";
/** Tries from one address, and on one page from everywhere, in a window. */
const PER_IP = 8;
const PER_PAGE = 100;
const WINDOW_MS = 10 * 60_000;
export const UNLOCK_TTL_SECONDS = 60 * 60 * 12;

export const unlockCookie = (pageId: string) => `polaris_${SCOPE}_${pageId}`;

/** Whether this visitor still has to type the password. */
export async function pageLocked(pageId: string, passwordHash: string | null): Promise<boolean> {
    if (!passwordHash) return false;
    const value = (await cookies()).get(unlockCookie(pageId))?.value;
    return !(await host.publicGate.verify(SCOPE, pageId, value, passwordHash));
}

export type Unlocking =
    | { readonly ok: true; readonly value: string }
    | { readonly ok: false; readonly reason: "wrong" | "limited" };

/** Tries a password against a page, and on success gives the cookie's value. */
export async function unlockPage(
    pageId: string,
    passwordHash: string,
    password: string,
    ip: string
): Promise<Unlocking> {
    const perIp = await host.rateLimitService.rateLimit(
        `status.unlock.ip:${pageId}:${ip}`,
        PER_IP,
        WINDOW_MS
    );
    if (!perIp.ok) return { ok: false, reason: "limited" };
    const perPage = await host.rateLimitService.rateLimit(
        `status.unlock.page:${pageId}`,
        PER_PAGE,
        WINDOW_MS
    );
    if (!perPage.ok) return { ok: false, reason: "limited" };
    if (!(await verifyLinkPassword(password, passwordHash))) return { ok: false, reason: "wrong" };
    return { ok: true, value: await host.publicGate.sign(SCOPE, pageId, passwordHash) };
}

/** Sets the page's password, or with null removes it. */
export async function setPagePassword(pageId: string, password: string | null): Promise<void> {
    await prisma.statusPage.update({
        where: { id: pageId },
        data: { passwordHash: password ? await hashLinkPassword(password) : null }
    });
}
