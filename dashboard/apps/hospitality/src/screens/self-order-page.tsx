/**
 * `/hospitality-link/t/<token>`: a table's own QR. No sign-in: the token is
 * the only key, and it opens that table's page while its venue has the digital
 * menu on. With "Guests can order from the table" on, the guest adds dishes,
 * sends the round and sees where it is, calls the waiter or asks for the bill;
 * off, the same QR shows the menu to read. Limited per address, since anybody
 * can ask, before the token is looked at. Never indexed (the dashboard says
 * noindex for every page).
 */

import { headers } from "next/headers";
import { host } from "@polaris/app-host";
import { parseAcceptLanguage } from "@polaris/core";
import { hospitalityT } from "../lib/i18n";
import { readTablePage } from "../lib/self-order";
import { pickLanguage } from "../model/menu-translations";
import { PublicMenu } from "./public-menu";
import { Gone } from "./public-menu-page";
import { TableOrdering } from "./self-order";
import { guestWords, menuWords } from "./self-order-words";

/** Table pages one address may open per minute: a table of guests behind the venue's Wi-Fi each open it. */
const PER_MINUTE = 60;

async function allowed(): Promise<boolean> {
    const ip = (await host.requestContext.clientIp()) ?? "unknown";
    return (await host.rateLimitService.rateLimit(`hospitality.selforder.page:${ip}`, PER_MINUTE, 60_000)).ok;
}

export async function SelfOrderPage({ token }: { token: string }) {
    const t = await hospitalityT();
    if (!(await allowed())) return <Gone title={t("guestMenu.slowTitle")} body={t("guestMenu.slow")} />;
    const page = await readTablePage(token);
    if (!page) return <Gone title={t("guestMenu.goneTitle")} body={t("guestMenu.gone")} />;
    const wanted = parseAcceptLanguage((await headers()).get("accept-language")).map((range) => range.tag);
    const language = pickLanguage(wanted, page.menu.venue.languages);
    const locale = await host.i18nRequest.getLocale();
    return (
        <main className="flex min-h-dvh justify-center bg-muted/40 px-4 py-6">
            {/* The link is the table's only key: no picture or link followed from here sends it on. */}
            <meta name="referrer" content="no-referrer" />
            <div className="flex w-full max-w-xl min-w-0 flex-col">
                {page.ordering ? (
                    <TableOrdering token={token} slug={page.slug} tableName={page.tableName} initial={page.menu} language={language} locale={locale} menuWords={menuWords(t)} words={guestWords(t)} />
                ) : (
                    <PublicMenu slug={page.slug} initial={page.menu} language={language} locale={locale} words={menuWords(t)} />
                )}
            </div>
        </main>
    );
}
