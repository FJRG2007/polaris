/**
 * A status page, as anybody with its address sees it. No session: only what
 * `publicStatusPage` lets out, nothing at all for an unpublished page, and
 * only the password form for a protected one until it is typed.
 */

import type { Metadata } from "next";
import { prisma } from "@polaris/db";
import { host } from "@polaris/app-host";
import { notFound } from "next/navigation";
import { statusT } from "../../../lib/i18n";
import { pageLocked } from "../../../lib/gate";
import { SLUG_PATTERN } from "../../../model/schemas";
import { publicStatusPage } from "../../../lib/public";
import { StatusView } from "../../../screens/status-view";
import { SUBSCRIBE_TOKEN } from "../../../lib/subscribers";
import { Notice, PasswordForm, SubscribeForm, TokenPrompt } from "../../../screens/public-forms";

export const dynamic = "force-dynamic";

type Props = {
    params: Promise<Record<string, string | string[]>>;
    searchParams?: Promise<Record<string, string | string[] | undefined>>;
};

async function gate(params: Props["params"]) {
    const { slug } = await params;
    if (typeof slug !== "string" || !SLUG_PATTERN.test(slug)) return null;
    const page = await prisma.statusPage.findFirst({
        where: { slug, published: true },
        select: { id: true, title: true, passwordHash: true }
    });
    return page ? { ...page, slug, locked: await pageLocked(page.id, page.passwordHash) } : null;
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
    const page = await gate(params);
    if (!page) return {};
    // A protected page names nothing and is not for a search engine.
    return page.passwordHash
        ? { robots: { index: false } }
        : { title: page.title, robots: { index: true } };
}

const one = (value: string | string[] | undefined) =>
    typeof value === "string" ? value : undefined;

export default async function PublicStatusPage({ params, searchParams }: Props) {
    const page = await gate(params);
    if (!page) notFound();
    const [t, locale, query] = await Promise.all([
        statusT(),
        host.i18nRequest.getLocale(),
        searchParams ?? Promise.resolve({} as Record<string, string | string[] | undefined>)
    ]);
    const notice = one(query.notice);
    // A link from a mail works on a protected page too: leaving needs no password.
    const prompts = (["confirm", "unsubscribe"] as const).flatMap((kind) => {
        const token = one(query[kind]);
        return token && SUBSCRIBE_TOKEN.test(token)
            ? [<TokenPrompt key={kind} kind={kind} token={token} t={t} />]
            : [];
    });
    const asides =
        prompts.length > 0 || notice ? (
            <div className="mx-auto w-full max-w-3xl space-y-3 px-4 pt-6 sm:px-6">
                {prompts}
                <Notice notice={notice} t={t} />
            </div>
        ) : null;

    if (page.locked) {
        return (
            <main className="min-h-dvh bg-background text-foreground">
                {prompts.length > 0 ? asides : null}
                <PasswordForm slug={page.slug} notice={notice} t={t} />
            </main>
        );
    }
    const [view, mail] = await Promise.all([
        publicStatusPage(page.slug),
        host.publicMail.available()
    ]);
    if (!view) notFound();
    return (
        <main className="min-h-dvh bg-background text-foreground">
            {asides}
            <StatusView view={view} t={t} locale={locale} />
            {mail ? (
                <div className="mx-auto w-full max-w-3xl px-4 pb-10 sm:px-6">
                    <SubscribeForm slug={page.slug} t={t} />
                </div>
            ) : null}
        </main>
    );
}
