/**
 * Carry the cookies a better-auth endpoint called from a server action set
 * (`returnHeaders: true`) onto that action's response, the way better-auth's
 * own `nextCookies` plugin does. A route that rotates the session - removing a
 * second factor - otherwise leaves the browser on the session it just ended.
 */

import { setOwnedCookie } from "@/lib/host-cookies";
import { parseSetCookieHeader, toCookieOptions } from "better-auth/cookies";

export async function forwardAuthCookies(returned: Headers): Promise<void> {
    const setCookie = returned.get("set-cookie");
    if (!setCookie) return;
    const issued: { name: string; value: string; options: ReturnType<typeof toCookieOptions> }[] = [];
    parseSetCookieHeader(setCookie).forEach((value, name) => {
        if (name) issued.push({ name, value: value.value, options: toCookieOptions(value) });
    });
    // Under the name this request's transport calls for (lib/host-cookies).
    for (const cookie of issued) await setOwnedCookie(cookie.name, cookie.value, cookie.options);
}
