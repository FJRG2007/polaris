/**
 * A Wi-Fi network somebody shared (/w/<token>). Anyone with the link reaches
 * this, signed in or not: the token is the credential. A token that is not a
 * live link - never made, expired, spent or revoked - gets one plain answer, so
 * the page does not say which. Never indexed, and counted per address.
 */

import type { Metadata } from "next";
import { getSession } from "@/lib/session";
import { WifiLinkView } from "./wifi-link-view";
import { publicLimit } from "@/lib/public-limit";
import { getTranslations } from "@/lib/i18n/request";
import { Messages } from "@/components/i18n/messages";
import { openLink, peekLink } from "@/lib/router/wifi-share";
import { Card, CardBody, CardHeader, CardTitle } from "@polaris/ui";
import { LinkUnavailable, PublicShell } from "@/components/public-shell";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The preview says nothing about the network, and no engine keeps the page. */
export async function generateMetadata(): Promise<Metadata> {
    const t = await getTranslations("components");
    return {
        title: t("wifiShare.public.title"),
        robots: { index: false, follow: false, nocache: true },
        referrer: "no-referrer"
    };
}

export default async function WifiLinkPage({ params }: { params: Promise<{ token: string }> }) {
    const { token } = await params;
    const t = await getTranslations("components");
    const signedIn = Boolean((await getSession())?.user);
    if (await publicLimit("wifi-link", 60))
        return <LinkUnavailable signedIn={signedIn} message={t("wifiShare.public.busy")} />;
    const live = token.length >= 20 && token.length <= 100 ? await peekLink(token) : null;
    const credentials = live && !live.oneTime ? await openLink(token) : null;
    if (!live || (!live.oneTime && !credentials))
        return (
            <LinkUnavailable
                signedIn={signedIn}
                title={t("wifiShare.public.title")}
                message={t("wifiShare.public.gone")}
            />
        );
    return (
        <PublicShell signedIn={signedIn}>
            <Card>
                <CardHeader>
                    <CardTitle>{t("wifiShare.public.title")}</CardTitle>
                </CardHeader>
                <CardBody>
                    <Messages namespaces={["components"]}>
                        <WifiLinkView token={token} initial={credentials} />
                    </Messages>
                </CardBody>
            </Card>
        </PublicShell>
    );
}
