"use server";

/**
 * What the public pages may ask, signed in or not. Each validates its input;
 * signing up is rate limited, and a link's token is the only key to the
 * subscription it names.
 */

import { z } from "zod";
import { prisma } from "@polaris/db";
import { host } from "@polaris/app-host";
import { pageAddress, sendTo } from "../lib/deliver";
import { statusCatalogs } from "../../messages";
import { emailAllowed } from "../model/access";
import { StatusRefusal } from "../lib/outcome";
import { LINK_MS, grantPass, mayRead, passwordMatches, signPass } from "../lib/access";
import * as subscriptions from "../lib/subscriptions";
import { invalid, settle, type Outcome } from "../lib/outcome";
import { followInput, preferencesInput, subscribeInput, tokenInput } from "../model/subscriptions";

/** Nobody has to be signed in: the gate lets every visitor through. */
const anybody = async () => ({ id: "" });

export async function subscribeAction(input: unknown): Promise<Outcome<object>> {
    const parsed = subscribeInput.safeParse(input);
    if (!parsed.success) return invalid();
    return settle(anybody, async () => {
        if (!(await mayRead(parsed.data.slug))) throw new StatusRefusal("errors.notAllowed");
        await subscriptions.subscribe(parsed.data, await host.i18nRequest.getLocale());
        return {};
    });
}

export async function confirmSubscriptionAction(input: unknown): Promise<Outcome<object>> {
    const parsed = preferencesInput.safeParse(input);
    if (!parsed.success) return invalid();
    return settle(anybody, async () => {
        await subscriptions.confirmSubscription(parsed.data.token, parsed.data.componentIds);
        return {};
    });
}

export async function unsubscribeAction(input: unknown): Promise<Outcome<object>> {
    const parsed = tokenInput.safeParse(input);
    if (!parsed.success) return invalid();
    return settle(anybody, async () => {
        await subscriptions.unsubscribe(parsed.data.token);
        return {};
    });
}

export async function followAction(input: unknown): Promise<Outcome<object>> {
    const parsed = followInput.safeParse(input);
    if (!parsed.success) return invalid();
    return settle(
        () => host.session.requireUser(),
        async (userId) => {
            const { slug, follow } = parsed.data;
            if (follow && !(await mayRead(slug))) throw new StatusRefusal("errors.notAllowed");
            await subscriptions.setFollow(
                slug,
                userId,
                follow,
                await host.i18nRequest.getLocale()
            );
            return {};
        }
    );
}

const HOUR = 60 * 60_000;

/** Both ways in are slowed per visitor and per page. */
async function limit(kind: string, slug: string): Promise<void> {
    const ip = (await host.requestContext.clientIp()) ?? "unknown";
    for (const [key, count] of [
        [`status.${kind}:${ip}`, 10],
        [`status.${kind}.page:${slug}`, 200]
    ] as const) {
        if (!(await host.rateLimitService.rateLimit(key, count, HOUR)).ok) {
            throw new StatusRefusal("errors.tooMany");
        }
    }
}

export async function unlockAction(input: unknown): Promise<Outcome<object>> {
    const parsed = z
        .object({ slug: z.string().max(60), password: z.string().min(1).max(200) })
        .safeParse(input);
    if (!parsed.success) return invalid();
    const { slug, password } = parsed.data;
    return settle(anybody, async () => {
        await limit("unlock", slug);
        const page = await prisma.statusPage.findFirst({
            where: { slug, published: true, access: "password" },
            select: { id: true, passwordHash: true, accessSecret: true }
        });
        if (!page || !passwordMatches(password, page.passwordHash)) {
            throw new StatusRefusal("errors.wrongPassword");
        }
        await grantPass(page.id, page.accessSecret);
        return {};
    });
}

/** Mails a way in to an address on the list. Answers the same either way, so it
 *  never says who is on it. */
export async function requestAccessLinkAction(input: unknown): Promise<Outcome<object>> {
    const parsed = z
        .object({ slug: z.string().max(60), email: z.string().trim().toLowerCase().email() })
        .safeParse(input);
    if (!parsed.success) return invalid();
    const { slug, email } = parsed.data;
    return settle(anybody, async () => {
        await limit("link", slug);
        const page = await prisma.statusPage.findFirst({
            where: { slug, published: true, access: "allowlist" },
            select: {
                id: true,
                slug: true,
                title: true,
                customDomain: true,
                accessSecret: true,
                allowList: true
            }
        });
        if (!page || !emailAllowed(page.allowList, email)) return {};
        const address = await pageAddress(page);
        const key = signPass(page.accessSecret, page.id, Date.now() + LINK_MS);
        const t = statusCatalogs.translator(await host.i18nRequest.getLocale(), "statusPages");
        await sendTo(
            { channel: "email", destination: email },
            {
                subject: t("access.mailSubject", { page: page.title }),
                text: `${t("access.mailBody")}\n\n${new URL(address).origin}/api/status-pages/access/${page.slug}?key=${key}`,
                fields: {}
            }
        );
        return {};
    });
}
