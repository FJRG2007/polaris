/**
 * A status page, as anybody with its address sees it. No session: only what
 * `publicStatusPage` lets out, and nothing at all for an unpublished page.
 */

import type { Metadata } from "next";
import { host } from "@polaris/app-host";
import { notFound } from "next/navigation";
import { statusT } from "../../../lib/i18n";
import { SLUG_PATTERN } from "../../../model/schemas";
import { publicStatusPage } from "../../../lib/public";
import { follows } from "../../../lib/subscriptions";
import { Subscribe } from "../../../screens/subscribe";
import { StatusView } from "../../../screens/status-view";

export const dynamic = "force-dynamic";

async function read(params: Promise<Record<string, string | string[]>>) {
    const { slug } = await params;
    if (typeof slug !== "string" || !SLUG_PATTERN.test(slug)) return null;
    return publicStatusPage(slug);
}

export async function generateMetadata({
    params
}: {
    params: Promise<Record<string, string | string[]>>;
}): Promise<Metadata> {
    const view = await read(params);
    if (!view) return {};
    const { slug } = await params;
    const feed = `/api/status-pages/feed/${String(slug)}`;
    return {
        title: view.title,
        robots: { index: true },
        // Feed readers find the feeds from the page's address.
        alternates: {
            types: {
                "application/rss+xml": `${feed}/rss`,
                "application/atom+xml": `${feed}/atom`
            }
        }
    };
}

export default async function PublicStatusPage({
    params
}: {
    params: Promise<Record<string, string | string[]>>;
}) {
    const view = await read(params);
    if (!view) notFound();
    const { slug } = await params;
    const [t, locale, user, mail] = await Promise.all([
        statusT(),
        host.i18nRequest.getLocale(),
        host.session.guardedUser({ touch: false }),
        host.authMail.getAuthMailStatus()
    ]);
    const follow =
        view.subscribers && typeof slug === "string" ? (
            <Subscribe
                slug={slug}
                components={view.components.map(({ id, name }) => ({ id, name }))}
                email={mail.ready}
                signedIn={user !== null}
                following={user ? await follows(slug, user.id) : false}
            />
        ) : null;
    return (
        <main className="min-h-dvh bg-background text-foreground">
            <StatusView
                view={view}
                t={t}
                locale={locale}
                follow={follow}
                base={`/status/${String(slug)}`}
            />
        </main>
    );
}
