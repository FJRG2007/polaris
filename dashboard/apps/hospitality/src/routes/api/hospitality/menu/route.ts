/**
 * `/api/hospitality/menu`: a guest menu page asking what is on now
 * (`?s=<slug>`, every few seconds while it is shown, so a dish marked sold out
 * at the bar is marked on the guest's phone), and the menu's pictures
 * (`?s=<slug>&i=<key>`). No sign-in: the menu's slug is the only key, it
 * reaches that venue's menu while the venue has it on, and a picture only when
 * that menu shows it. Limited per address, since anybody can ask.
 */

import { z } from "zod";
import { host } from "@polaris/app-host";
import { MENU_SLUG, readMenuPicture, readPublicMenu } from "../../../../lib/public-menu";

/**
 * A restaurant's guests often share one address (the venue's Wi-Fi): a page
 * open on twenty phones asks three times a minute each, and the first visit
 * loads every picture.
 */
const READS_PER_MINUTE = 120;
const PICTURES_PER_MINUTE = 600;

const slugInput = z.string().regex(MENU_SLUG);
const keyInput = z.string().min(1).max(120);

async function allowed(kind: "read" | "picture"): Promise<boolean> {
    const ip = (await host.requestContext.clientIp()) ?? "unknown";
    const per = kind === "read" ? READS_PER_MINUTE : PICTURES_PER_MINUTE;
    return (await host.rateLimitService.rateLimit(`hospitality.menu.${kind}:${ip}`, per, 60_000)).ok;
}

const NO_STORE = { "cache-control": "no-store" };

export async function GET(request: Request): Promise<Response> {
    const params = new URL(request.url).searchParams;
    const picture = params.get("i");
    if (!(await allowed(picture === null ? "read" : "picture"))) return Response.json({ error: "slow" }, { status: 429, headers: { "retry-after": "60" } });
    const slug = slugInput.safeParse(params.get("s") ?? "");
    if (!slug.success) return Response.json({ error: "gone" }, { status: 404, headers: NO_STORE });
    if (picture !== null) {
        const key = keyInput.safeParse(picture);
        const found = key.success ? await readMenuPicture(slug.data, key.data) : null;
        if (!found) return new Response(null, { status: 404, headers: NO_STORE });
        return new Response(new Uint8Array(found.bytes), {
            headers: {
                "content-type": found.type,
                // A stored picture never changes (a new one gets a new key); a day keeps a changed link from living on long.
                "cache-control": "public, max-age=86400",
                "x-content-type-options": "nosniff"
            }
        });
    }
    const menu = await readPublicMenu(slug.data);
    if (!menu) return Response.json({ error: "gone" }, { status: 404, headers: NO_STORE });
    return Response.json(menu, { headers: NO_STORE });
}
