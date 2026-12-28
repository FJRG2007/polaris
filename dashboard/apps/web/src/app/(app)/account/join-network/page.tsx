/**
 * "Give this device access to the network?" - where the QR a guest network shows
 * leads, read on a device already signed in.
 */

import { requireUser } from "@/lib/session";
import { JoinNetworkView } from "./join-view";
import { getUserSecurity } from "@polaris/auth";
import { cn, settingType } from "@polaris/ui";
import { rateLimit } from "@/lib/rate-limit-service";
import { getTranslations } from "@/lib/i18n/request";
import { describeDeviceRequest } from "@/lib/router/portal/device-request";

export const dynamic = "force-dynamic";

export default async function JoinNetworkPage({
    searchParams
}: {
    searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
    const user = await requireUser();
    const t = await getTranslations("account");
    const { code } = await searchParams;
    const allowed = await rateLimit(`portal:device:read:${user.id}`, 20, 10 * 60_000);
    const [request, security] = await Promise.all([
        allowed.ok && typeof code === "string" ? describeDeviceRequest(code) : null,
        getUserSecurity(user.id)
    ]);
    return (
        <div className="mx-auto flex w-full max-w-xl flex-col gap-4">
            <h1 className={cn("text-[1.0625rem] font-semibold tracking-tight")}>
                {t("joinNetwork.title")}
            </h1>
            {request ? (
                <JoinNetworkView
                    request={request}
                    hasPin={security.hasPin}
                    pinLength={security.pinLength}
                />
            ) : (
                <p className={cn(settingType.body, "text-muted-foreground")}>
                    {allowed.ok ? t("joinNetwork.errors.gone") : t("joinNetwork.errors.tooMany")}
                </p>
            )}
        </div>
    );
}
