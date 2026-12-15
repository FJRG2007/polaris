"use client";

/**
 * Said where the main host's passkeys cannot be used - a browser without
 * Related Origin Requests, or a host the main host cannot list - with the way to
 * the main host, where they can. Renders nothing where they work.
 */

import { cn, settingType } from "@polaris/ui";
import type { PasskeyHost } from "@/lib/passkey-relying-party";
import { useTranslations } from "@/components/i18n/i18n-provider";

export function PasskeyElsewhere({
    host,
    className
}: {
    host: PasskeyHost | null;
    className?: string;
}) {
    const t = useTranslations("components");
    if (!host?.elsewhere || !host.main || !host.continueUrl) return null;
    return (
        <p className={cn(settingType.hint, "min-w-0 break-words", className)}>
            {t(`passkeyElsewhere.${host.elsewhere}`, { host: host.main })}{" "}
            <a
                className="underline underline-offset-2 hover:text-foreground"
                href={host.continueUrl}
            >
                {t("passkeyElsewhere.continue", { host: host.main })}
            </a>
        </p>
    );
}
