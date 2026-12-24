"use client";

import { Button } from "@polaris/ui";
import { useRouter } from "next/navigation";
import { checkSiteAction } from "./actions";
import { useState, useTransition } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";

/** The owner's confirmation of the last step; the server refuses it until every step
 *  before it holds. */
export function LiveButton({ siteId, nextHref }: { siteId: string; nextHref: string }) {
    const t = useTranslations("firewall");
    const router = useRouter();
    const [error, setError] = useState<string | null>(null);
    const [pending, start] = useTransition();
    return (
        <div className="flex flex-col gap-2">
            {error ? (
                <p role="alert" className="text-sm text-danger">
                    {error}
                </p>
            ) : null}
            <div>
                <Button
                    type="button"
                    disabled={pending}
                    onClick={() =>
                        start(async () => {
                            const result = await checkSiteAction({ id: siteId, step: "live" });
                            if (result.ok) {
                                router.refresh();
                                router.push(nextHref);
                            } else setError(result.error);
                        })
                    }
                >
                    {t("sites.live.confirm")}
                </Button>
            </div>
        </div>
    );
}
