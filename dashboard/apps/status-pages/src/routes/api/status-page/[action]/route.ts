/**
 * What a visitor of a public page can send: the page's password, an ask to
 * subscribe, its confirmation and the way out. No session; every post is
 * validated, limited per address, and answered by sending the browser back to
 * the page. A link in a mail only opens the page: nothing changes until the
 * button there is pressed, so a mail scanner following it does nothing.
 */

import { z } from "zod";
import { prisma } from "@polaris/db";
import { host } from "@polaris/app-host";
import { statusT } from "../../../../lib/i18n";
import { SLUG_PATTERN, subscriberEmail } from "../../../../model/schemas";
import { UNLOCK_TTL_SECONDS, pageLocked, unlockCookie, unlockPage } from "../../../../lib/gate";
import {
    confirmSubscription,
    requestSubscription,
    sendDueMail,
    subscriberSlug,
    unsubscribe,
    SUBSCRIBE_TOKEN
} from "../../../../lib/subscribers";

/** A form here holds an address or a password, nothing larger. */
const MOST_BYTES = 8192;

const slugField = z.string().regex(SLUG_PATTERN);
const subscribeForm = z.object({ slug: slugField, email: subscriberEmail });
const unlockForm = z.object({ slug: slugField, password: z.string().min(1).max(200) });
const tokenField = z.string().regex(SUBSCRIBE_TOKEN);

function back(slug: string | null, query = "", cookie?: string): Response {
    const location = slug ? `/status/${slug}${query ? `?${query}` : ""}` : `/status/gone?${query}`;
    const headers = new Headers({ location, "cache-control": "no-store" });
    if (cookie) headers.append("set-cookie", cookie);
    return new Response(null, { status: 303, headers });
}

async function form(request: Request): Promise<Record<string, string>> {
    const body = await host.requestBody.readCappedBody(request, MOST_BYTES);
    return body ? Object.fromEntries(new URLSearchParams(new TextDecoder().decode(body))) : {};
}

async function publishedPage(slug: string) {
    return prisma.statusPage.findFirst({
        where: { slug, published: true },
        select: { id: true, passwordHash: true }
    });
}

const notFound = () => new Response("Not found", { status: 404 });

export async function GET(
    request: Request,
    context: { params: Promise<unknown> }
): Promise<Response> {
    const { action } = (await context.params) as { action?: string };
    if (action !== "confirm" && action !== "unsubscribe") return notFound();
    const token = tokenField.safeParse(new URL(request.url).searchParams.get("token"));
    const slug = token.success ? await subscriberSlug(token.data) : null;
    if (!token.success || !slug) {
        return new Response((await statusT())("public.noticeGone"), {
            status: 410,
            headers: { "content-type": "text/plain; charset=utf-8" }
        });
    }
    return back(slug, `${action}=${token.data}`);
}

export async function POST(
    request: Request,
    context: { params: Promise<unknown> }
): Promise<Response> {
    const { action } = (await context.params) as { action?: string };
    const ip = (await host.requestContext.clientIp()) ?? "unknown";
    const query = new URL(request.url).searchParams;
    const fields = await form(request);

    if (action === "unsubscribe") {
        // A mail provider's one-click post carries the token in the address.
        const token = tokenField.safeParse(query.get("token") ?? fields.token);
        if (!token.success) return notFound();
        const slug = await subscriberSlug(token.data);
        await unsubscribe(token.data);
        return query.has("token")
            ? new Response(null, { status: 200 })
            : back(slug, "notice=unsubscribed");
    }
    if (action === "confirm") {
        const token = tokenField.safeParse(fields.token);
        if (!token.success) return notFound();
        const slug = await subscriberSlug(token.data);
        const done = await confirmSubscription(token.data);
        return back(slug, done ? "notice=confirmed" : "notice=gone");
    }
    if (action === "unlock") {
        const parsed = unlockForm.safeParse(fields);
        if (!parsed.success) return back(slugField.safeParse(fields.slug).data ?? null);
        const page = await publishedPage(parsed.data.slug);
        if (!page?.passwordHash) return back(parsed.data.slug);
        const result = await unlockPage(page.id, page.passwordHash, parsed.data.password, ip);
        if (!result.ok) return back(parsed.data.slug, `notice=${result.reason}`);
        // Over a LAN address with no certificate the cookie cannot be Secure.
        const secure =
            (request.headers.get("x-forwarded-proto") ?? new URL(request.url).protocol).startsWith(
                "https"
            );
        return back(
            parsed.data.slug,
            "",
            `${unlockCookie(page.id)}=${result.value}; Path=/; Max-Age=${UNLOCK_TTL_SECONDS}; HttpOnly; SameSite=Lax${secure ? "; Secure" : ""}`
        );
    }
    if (action === "subscribe") {
        const parsed = subscribeForm.safeParse(fields);
        const slug = slugField.safeParse(fields.slug).data ?? null;
        if (!parsed.success) return back(slug, "notice=email");
        const page = await publishedPage(parsed.data.slug);
        if (!page || !(await host.publicMail.available())) return back(slug);
        if (await pageLocked(page.id, page.passwordHash)) return back(slug);
        const result = await requestSubscription(
            page.id,
            parsed.data.email,
            await host.i18nRequest.getLocale(),
            ip
        );
        if (result === "limited") return back(slug, "notice=limited");
        void sendDueMail().catch(() => undefined);
        return back(slug, "notice=check");
    }
    return notFound();
}
