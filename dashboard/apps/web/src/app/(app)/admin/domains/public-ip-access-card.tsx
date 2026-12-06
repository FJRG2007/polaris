"use client";

/**
 * Whether this server's public IP address still opens Polaris once it has a
 * domain (lib/public-ip-access.ts). Before a domain there is nothing to
 * choose - the address is how the server is reached - so the switch only
 * applies with one, and the hint says which address to use.
 */

import { useState } from "react";
import { runAction } from "@/lib/run-action";
import { setPublicIpKeptAction } from "./actions";
import { PageSection } from "@/components/page-section";
import type { PublicIpAccessView } from "@/lib/public-ip-access";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { cn, settingType, Skeleton, Switch, useOptimisticToggle } from "@polaris/ui";

export function PublicIpAccessCard({
    view,
    onSaved
}: {
    /** Null while the panel's read is on its way, or from a copy kept before this setting existed. */
    view: PublicIpAccessView | null | undefined;
    onSaved: (next: PublicIpAccessView) => void;
}) {
    const t = useTranslations("admin");
    const [error, setError] = useState("");
    const [keep, toggle] = useOptimisticToggle(
        view?.keep ?? false,
        async (next) => {
            setError("");
            const result = await runAction(() => setPublicIpKeptAction(next), setError);
            if (!result || result.error) return result ?? { error: true };
            if (!result.view) return { ok: false };
            onSaved(result.view);
            return null;
        },
        { onRefused: setError }
    );
    const domain = view?.domain ?? "";

    return (
        <PageSection
            id="public-ip"
            title={t("domains.publicIp.title")}
            description={t("domains.publicIp.description")}
            actions={
                <Switch
                    checked={keep}
                    disabled={!view || !view.hasDomain}
                    onChange={toggle}
                    aria-label={t("domains.publicIp.toggle")}
                />
            }
        >
            {!view ? (
                <Skeleton className="h-4 w-64" />
            ) : (
                <div className={cn(settingType.body, "flex min-w-0 flex-col gap-2")}>
                    <p className={cn(settingType.hint, "break-words")}>
                        {!view.hasDomain
                            ? t("domains.publicIp.noDomain")
                            : keep
                              ? t("domains.publicIp.kept", { domain })
                              : t("domains.publicIp.closed", { domain })}
                    </p>
                    {error ? (
                        <p role="alert" className={settingType.error}>
                            {error}
                        </p>
                    ) : null}
                </div>
            )}
        </PageSection>
    );
}
