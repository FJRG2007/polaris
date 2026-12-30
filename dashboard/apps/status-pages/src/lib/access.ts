/**
 * The door of a private page. Everything that shows a page's content - the
 * page, its history, feeds, JSON, badges, widget and sign-ups - asks here.
 *
 * A visitor who proved themselves (the password, or a link sent to an allowed
 * address) holds a cookie signed with the page's own secret, which changes
 * whenever the access settings do.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { cookies } from "next/headers";
import { host } from "@polaris/app-host";
import { emailAllowed, ipAllowed, type AccessMode } from "../model/access";
import {
    createHmac,
    randomBytes,
    scryptSync,
    timingSafeEqual
} from "node:crypto";

export const PASS_DAYS = 30;
/** How long a mailed link works. */
export const LINK_MS = 30 * 60_000;

export const passCookie = (pageId: string) => `sp_pass_${pageId}`;

export function hashPassword(password: string): string {
    const salt = randomBytes(16);
    return `${salt.toString("base64")}:${scryptSync(password, salt, 32).toString("base64")}`;
}

export function passwordMatches(password: string, stored: string): boolean {
    const [salt, hash] = stored.split(":");
    if (!salt || !hash) return false;
    const expected = Buffer.from(hash, "base64");
    const given = scryptSync(password, Buffer.from(salt, "base64"), 32);
    return expected.length === given.length && timingSafeEqual(expected, given);
}

function signature(secret: string, pageId: string, expires: number): string {
    return createHmac("sha256", secret).update(`${pageId}:${expires}`).digest("base64url");
}

export function signPass(secret: string, pageId: string, expires: number): string {
    return `${expires}.${signature(secret, pageId, expires)}`;
}

export function passValid(
    token: string | undefined,
    secret: string,
    pageId: string,
    now = Date.now()
): boolean {
    const [expires, signed] = (token ?? "").split(".");
    const until = Number(expires);
    if (!signed || !secret || !Number.isFinite(until) || until < now) return false;
    const expected = Buffer.from(signature(secret, pageId, until));
    const given = Buffer.from(signed);
    return expected.length === given.length && timingSafeEqual(expected, given);
}

export interface Door {
    readonly pageId: string;
    readonly title: string;
    readonly mode: AccessMode;
    readonly open: boolean;
}

export const DOOR_SELECT = {
    id: true,
    title: true,
    access: true,
    accessSecret: true,
    allowList: true
} as const;

/** Whether this visitor may read the page at `slug`; null when there is no
 *  published page there. */
export async function door(slug: string): Promise<Door | null> {
    const page = await prisma.statusPage.findFirst({
        where: { slug, published: true },
        select: DOOR_SELECT
    });
    if (!page) return null;
    const mode = (page.access || "public") as AccessMode;
    const found = { pageId: page.id, title: page.title, mode };
    if (mode === "public") return { ...found, open: true };
    const user = await host.session.guardedUser({ touch: false });
    if (mode === "signin") return { ...found, open: user !== null };
    const jar = await cookies();
    if (passValid(jar.get(passCookie(page.id))?.value, page.accessSecret, page.id)) {
        return { ...found, open: true };
    }
    if (mode !== "allowlist") return { ...found, open: false };
    if (user?.email && emailAllowed(page.allowList, user.email)) return { ...found, open: true };
    const ip = await host.requestContext.clientIp();
    return { ...found, open: Boolean(ip && ipAllowed(page.allowList, ip)) };
}

/** Whether a visitor may read the page. Missing and locked answer the same. */
export async function mayRead(slug: string): Promise<boolean> {
    return (await door(slug))?.open === true;
}

/** Keeps the visitor in for a month. */
export async function grantPass(pageId: string, secret: string): Promise<void> {
    const expires = Date.now() + PASS_DAYS * 86_400_000;
    (await cookies()).set(passCookie(pageId), signPass(secret, pageId, expires), {
        httpOnly: true,
        sameSite: "lax",
        secure: process.env.NODE_ENV === "production",
        path: "/",
        expires: new Date(expires)
    });
}
