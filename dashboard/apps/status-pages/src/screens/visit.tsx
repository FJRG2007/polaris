/**
 * What every public route of a page does first: check the door, settle the
 * language, and wrap what is drawn in the page's own look.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { door } from "../lib/access";
import { Markdown } from "./markdown";
import { cookies } from "next/headers";
import type { ReactNode } from "react";
import { host } from "@polaris/app-host";
import { hslTriplet } from "../model/access";
import { statusCatalogs } from "../../messages";
import { SLUG_PATTERN } from "../model/schemas";
import { isLocale, type Locale } from "@polaris/core";
import { LanguageSwitch, LivePage, Unlock, LANGUAGE_COOKIE } from "./public-shell";

export interface Visit {
    readonly slug: string;
    readonly locale: Locale;
    readonly t: ReturnType<typeof statusCatalogs.translator<"statusPages">>;
    readonly open: boolean;
    readonly mode: string;
    readonly title: string;
    readonly look: Look;
}

export interface Look {
    readonly logo: string;
    readonly favicon: string;
    readonly accentColor: string;
    readonly theme: string;
    readonly timezone: string;
    readonly customCss: string;
    readonly headerText: string;
    readonly footerText: string;
    /** The Analytics project measuring the page, or empty. */
    readonly analyticsKey: string;
}

/** Null when there is no published page at this address. */
export async function visit(slug: unknown): Promise<Visit | null> {
    if (typeof slug !== "string" || !SLUG_PATTERN.test(slug)) return null;
    const [found, look] = await Promise.all([
        door(slug),
        prisma.statusPage.findFirst({
            where: { slug, published: true },
            select: {
                logo: true,
                favicon: true,
                accentColor: true,
                theme: true,
                locale: true,
                timezone: true,
                customCss: true,
                headerText: true,
                analyticsKey: true,
                footerText: true
            }
        })
    ]);
    if (!found || !look) return null;
    const chosen = (await cookies()).get(LANGUAGE_COOKIE)?.value;
    const locale: Locale =
        chosen && isLocale(chosen)
            ? chosen
            : isLocale(look.locale)
              ? look.locale
              : await host.i18nRequest.getLocale();
    return {
        slug,
        locale,
        t: statusCatalogs.translator(locale, "statusPages"),
        open: found.open,
        mode: found.mode,
        title: found.title,
        look
    };
}

export function Shell({ visit: at, children }: { visit: Visit; children: ReactNode }) {
    const { look, t } = at;
    const accent = hslTriplet(look.accentColor);
    // Both are validated on the way in; `<` is refused, so neither can leave
    // the style element.
    const css = `${accent ? `:root,:root.light{--primary:${accent};--ring:${accent}}` : ""}${look.customCss}`;
    return (
        <main className="min-h-dvh bg-background text-foreground">
            <LivePage theme={look.theme} />
            {css && !css.includes("<") ? <style dangerouslySetInnerHTML={{ __html: css }} /> : null}
            {look.favicon ? <link rel="icon" href={look.favicon} /> : null}
            <div className="mx-auto flex w-full max-w-3xl items-center justify-between gap-3 px-4 pt-4 sm:px-6">
                {look.logo ? (
                    <img src={look.logo} alt={at.title} className="h-8 min-w-0 object-contain" />
                ) : (
                    <span />
                )}
                <LanguageSwitch locale={at.locale} label={t("access.language")} />
            </div>
            {look.headerText ? (
                <div className="mx-auto w-full max-w-3xl px-4 pt-4 sm:px-6">
                    <Markdown text={look.headerText} />
                </div>
            ) : null}
            {children}
            {look.footerText ? (
                <footer className="mx-auto w-full max-w-3xl px-4 pb-8 text-muted-foreground sm:px-6">
                    <Markdown text={look.footerText} />
                </footer>
            ) : null}
        </main>
    );
}

export function Locked({ visit: at }: { visit: Visit }) {
    return (
        <Shell visit={at}>
            <div className="mx-auto flex w-full max-w-sm flex-col items-start gap-3 px-4 py-12">
                <h1 className="break-words text-lg font-semibold">{at.title}</h1>
                <p className="text-sm text-muted-foreground">{at.t("access.private")}</p>
                {at.mode === "signin" ? (
                    <a
                        href={`/login?next=${encodeURIComponent(`/status/${at.slug}`)}`}
                        className="text-sm underline"
                    >
                        {at.t("access.signIn")}
                    </a>
                ) : (
                    <Unlock slug={at.slug} mode={at.mode as "password" | "allowlist"} />
                )}
            </div>
        </Shell>
    );
}
