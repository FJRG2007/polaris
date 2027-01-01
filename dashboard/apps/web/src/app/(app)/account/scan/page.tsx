/**
 * Scan a code (/account/scan): the other half of the QR on the sign-in screen.
 * A device already signed in reads the code - with the camera here, from the
 * link the phone's own camera opened, or by typing it - and decides whether to
 * let that sign-in through.
 *
 * The code arrives as a query parameter, so it is resolved here rather than in
 * the browser: what is shown about the waiting sign-in has to come from the
 * request that opened it, and whether there is anything to decide at all is not
 * a question the client can be trusted to answer.
 *
 * A code that is no sign-in but a TV waiting to be connected - typed from the
 * TV's screen, or read from a QR older than this page's own handling of it - is
 * passed on to the TV's approval page with the code filled in.
 */

import { cn, settingType } from "@polaris/ui";
import { redirect } from "next/navigation";
import { tvApprovePath } from "@/lib/tv/scopes";
import { readUserCode } from "@/lib/device-code";
import { describeCliSignIn } from "@/lib/cli/sign-in";
import { getTranslations } from "@/lib/i18n/request";
import { ScanView } from "./scan-view";
import { requireUser } from "@/lib/session";
import { ScanHistory } from "./scan-history";
import { getUserSecurity } from "@polaris/auth";
import { qrUserCodeField } from "@polaris/core";
import { rateLimit } from "@/lib/rate-limit-service";
import { describeDeviceRequest } from "@/lib/router/portal/device-request";
import { sealedChatServed } from "@/lib/chat/e2ee/flag";
import { describeSignInCode, listQrSignInAnswers } from "@/lib/qr-sign-in-service";

export const dynamic = "force-dynamic";

export default async function ScanPage({
    searchParams
}: {
    searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
    const user = await requireUser();
    const t = await getTranslations("account");
    const params = await searchParams;
    const raw = typeof params.code === "string" ? params.code : null;
    const parsed = raw ? qrUserCodeField.safeParse(raw) : null;
    const [request, security, answers] = await Promise.all([
        parsed?.success ? describeSignInCode(parsed.data, user.id) : null,
        getUserSecurity(user.id),
        listQrSignInAnswers(user.id, user.sessionId)
    ]);
    if (raw && !request) {
        const tvCode = readUserCode(raw);
        if (tvCode && (await describeCliSignIn(tvCode, new Date(), "tv")))
            redirect(tvApprovePath(tvCode));
        if (tvCode && (await describeCliSignIn(tvCode, new Date(), "watch")))
            redirect(`/account/watch?code=${encodeURIComponent(tvCode)}`);
        const guest = await rateLimit(`portal:device:read:${user.id}`, 20, 10 * 60_000);
        if (guest.ok && (await describeDeviceRequest(raw)))
            redirect(`/account/join-network?code=${encodeURIComponent(raw)}`);
    }

    return (
        <div className="mx-auto flex w-full max-w-xl flex-col gap-4">
            <div>
                <h1 className="text-[1.0625rem] font-semibold tracking-tight">
                    {t("scan.page.title")}
                </h1>
                <p className={cn(settingType.body, "text-muted-foreground")}>
                    {t("scan.page.intro")}
                </p>
            </div>
            <ScanView
                request={request}
                scanned={raw !== null}
                hasPin={security.hasPin}
                pinLength={security.pinLength}
                keyDeviceId={
                    (await sealedChatServed()) && request?.keyOffer ? user.sessionId : null
                }
            />
            {/* Every code this account has answered, under the thing that answers
                them. A code allowed by mistake is noticed here or not at all: the
                session it opened looks like any other sign-in on the list. */}
            <ScanHistory answers={answers} />
        </div>
    );
}
