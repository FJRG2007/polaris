"use client";

/**
 * Whether the device reading this keeps working on the local network when the
 * domain stops answering, asked from the device itself (`checkLanName`). When its
 * router refuses the LAN name, the card names the two router settings that fix it,
 * with the exact values to type, and checks again on demand.
 */

import { useState } from "react";
import { Button, settingType } from "@polaris/ui";
import { PageSection } from "@/components/page-section";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { checkLanName, type LanNameCheck } from "@/lib/local-address";

export function LanNameCheckCard() {
    const t = useTranslations("admin");
    const [checking, setChecking] = useState(false);
    const [result, setResult] = useState<LanNameCheck | null>(null);
    const run = async () => {
        setChecking(true);
        try {
            setResult(await checkLanName());
        } catch {
            setResult({ kind: "none" });
        } finally {
            setChecking(false);
        }
    };
    return (
        <PageSection
            id="lan-name-check"
            title={t("domains.lanNameCheck.title")}
            description={t("domains.lanNameCheck.description")}
            actions={
                <Button size="sm" variant="secondary" onClick={() => void run()} disabled={checking} aria-busy={checking}>
                    {checking ? t("domains.lanNameCheck.running") : t("domains.lanNameCheck.run")}
                </Button>
            }
        >
            {result ? (
                <div className={`${settingType.body} flex min-w-0 flex-col gap-2`} role="status">
                    {result.kind === "works" ? (
                        <p className="break-words">{t("domains.lanNameCheck.works", { host: result.host })}</p>
                    ) : result.kind === "none" ? (
                        <p className={settingType.hint}>{t("domains.lanNameCheck.none")}</p>
                    ) : (
                        <>
                            <p className="break-words">{t("domains.lanNameCheck.blocked", { host: result.host })}</p>
                            <ul className="flex list-disc flex-col gap-1 ps-5">
                                <li className="break-words">{t("domains.lanNameCheck.rebind", { base: result.base })}</li>
                                <li className="break-words">
                                    {t("domains.lanNameCheck.record", { host: result.host, ip: result.ip })}
                                </li>
                            </ul>
                        </>
                    )}
                </div>
            ) : null}
        </PageSection>
    );
}
