/**
 * /oauth/desktop: finishing a Polaris Desktop sign-in in the system browser.
 *
 * The app opens this page with the SHA-256 of a secret it keeps and a random
 * state (`lib/desktop-sign-in`). It is behind every gate a page is - a sign-in,
 * an approval, a second factor, a passkey the instance requires - so the code it
 * hands back stands for a session that has already met all of them here.
 *
 * Opened on another address of this Polaris, it moves to the published one
 * first: that is where a passkey made in this browser answers. Only to an
 * address of this Polaris, so the page can never be used to send anybody
 * elsewhere.
 *
 * Nothing is handed back without a press of Continue, so a link somebody else
 * made cannot sign an app in on its own. Never framed (next.config.mjs).
 */

import { redirect } from "next/navigation";
import { requireUser, resolveSession } from "@/lib/session";
import { currentOrigin } from "@/lib/mcp/oauth/origin";
import { getTranslations } from "@/lib/i18n/request";
import { DesktopSignInView } from "./desktop-sign-in-view";
import { instanceAddresses } from "@/lib/instance-identity";
import { isChallenge, isState } from "@/lib/desktop-sign-in";
import { Card, CardBody, CardHeader, CardTitle, PolarisMark } from "@polaris/ui";

export const dynamic = "force-dynamic";

export default async function DesktopSignInPage({
    searchParams
}: {
    searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
    const params = await searchParams;
    const challenge = params.challenge;
    const state = params.state;
    const t = await getTranslations("auth");

    if (!isChallenge(challenge) || !isState(state)) {
        return (
            <main className="grid min-h-dvh grid-cols-[minmax(0,1fr)] place-items-center safe-p-4">
                <Card className="w-full max-w-sm">
                    <CardHeader className="items-center">
                        <PolarisMark className="mb-1" />
                        <CardTitle className="text-center">{t("desktopSignIn.title")}</CardTitle>
                    </CardHeader>
                    <CardBody>
                        <p className="text-sm text-danger">{t("desktopSignIn.invalid")}</p>
                    </CardBody>
                </Card>
            </main>
        );
    }

    const query = new URLSearchParams({ challenge, state }).toString();
    const [published] = await instanceAddresses();
    const here = await currentOrigin();
    if (published && published !== here) redirect(`${published}/oauth/desktop?${query}`);

    if (!(await resolveSession())) {
        redirect(`/oauth/login?redirect=${encodeURIComponent(`/oauth/desktop?${query}`)}`);
    }
    // Every gate, so the code stands for a session that met them all.
    const user = await requireUser();
    return (
        <DesktopSignInView
            name={user.name}
            account={user.email}
            challenge={challenge}
            state={state}
        />
    );
}
