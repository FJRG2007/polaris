/**
 * The page a Polaris TV opens for something sent to it. Public: it holds nothing
 * until the ticket in its fragment is exchanged (`/api/tv/show/open`), and the
 * ticket is what names the show. Its words are in the language of the account the
 * TV is linked to, which the address names.
 */

import type { Metadata } from "next";
import { TvShowView } from "./tv-show-view";
import { translatorFor } from "@/lib/i18n/translate";
import { Messages } from "@/components/i18n/messages";
import { DEFAULT_LOCALE, isLocale } from "@polaris/core";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Polaris TV" };

export default async function TvShowPage({
    searchParams
}: {
    searchParams: Promise<{ lang?: string }>;
}) {
    const { lang } = await searchParams;
    const locale = lang && isLocale(lang) ? lang : DEFAULT_LOCALE;
    const t = translatorFor(locale, "cast");
    return (
        // A chart on a slide has words of its own.
        <Messages namespaces={["office"]}>
            <TvShowView
                words={{
                    opening: t("tv.screen.opening"),
                    waiting: t("tv.screen.waiting"),
                    failed: t("tv.screen.failed"),
                    end: t("tv.screen.end"),
                    meeting: {
                        joining: t("tv.meeting.joining"),
                        alone: t("tv.meeting.alone"),
                        reconnecting: t("tv.meeting.reconnecting"),
                        // The name is put in on the TV, once it knows who shares.
                        screenOf: t("tv.meeting.screenOf", { name: "{name}" })
                    }
                }}
            />
        </Messages>
    );
}
