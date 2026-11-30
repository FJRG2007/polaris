/**
 * `/hospitality-link/m/<slug>`: the menu a guest opens from the QR on the
 * table. No sign-in: the slug is the only key, and it opens one venue's menu
 * while the venue has it turned on, nothing else. Limited per address, since
 * anybody can ask. Never indexed (the dashboard says noindex for every page).
 *
 * The dishes open in the first of the guest's browser languages the menu is
 * in, and the guest can switch; the page's own words follow the reader's
 * Polaris language like every other public page.
 */

import { headers } from "next/headers";
import { host } from "@polaris/app-host";
import { parseAcceptLanguage } from "@polaris/core";
import { hospitalityT } from "../lib/i18n";
import { readPublicMenu } from "../lib/public-menu";
import { pickLanguage } from "../model/menu-translations";
import { PublicMenu } from "./public-menu";
import { menuWords } from "./self-order-words";

/** Menu pages one address may open per minute: a table of guests behind the venue's Wi-Fi each open it. */
const PER_MINUTE = 60;

async function allowed(): Promise<boolean> {
    const ip = (await host.requestContext.clientIp()) ?? "unknown";
    return (await host.rateLimitService.rateLimit(`hospitality.menu.page:${ip}`, PER_MINUTE, 60_000)).ok;
}

export async function PublicMenuPage({ slug }: { slug: string }) {
    const t = await hospitalityT();
    if (!(await allowed())) return <Gone title={t("guestMenu.slowTitle")} body={t("guestMenu.slow")} />;
    const menu = await readPublicMenu(slug);
    if (!menu) return <Gone title={t("guestMenu.goneTitle")} body={t("guestMenu.gone")} />;
    const wanted = parseAcceptLanguage((await headers()).get("accept-language")).map((range) => range.tag);
    const words = menuWords(t);
    return (
        <main className="flex min-h-dvh justify-center bg-muted/40 px-4 py-6">
            {/* The link is the menu's only key: no picture or link followed from here sends it on. */}
            <meta name="referrer" content="no-referrer" />
            <div className="flex w-full max-w-xl min-w-0 flex-col">
                <PublicMenu slug={slug} initial={menu} language={pickLanguage(wanted, menu.venue.languages)} locale={await host.i18nRequest.getLocale()} words={words} />
            </div>
        </main>
    );
}

export function Gone({ title, body }: { title: string; body: string }) {
    return (
        <main className="flex min-h-dvh items-center justify-center bg-background px-4">
            <div className="flex max-w-sm min-w-0 flex-col gap-2 text-center">
                <h1 className="text-lg font-semibold">{title}</h1>
                <p className="text-sm text-muted-foreground">{body}</p>
            </div>
        </main>
    );
}
