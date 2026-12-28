"use client";

/**
 * The ways onto a phone that are not a store or the plain APK: Obtainium for
 * Android, and the unsigned IPA for iPhone with what each way of signing it
 * allows. The long version is the public guide, `docs/features/mobile-install.md`.
 */

import { Badge } from "../../index";
import { Package } from "lucide-react";
import { SystemMark } from "./client-marks";
import { StepsDialog } from "../steps-dialog";
import { publicDocHref } from "../../lib/public-docs";
import { useLocale, useTranslations } from "../../i18n";
import { DownloadRow, DownloadRows } from "../download-card";

/** The phone system with no store build; a product name, the same in every language. */
// i18n-ignore system's name
const IOS = "iOS";

/** The guide's slug on the public docs site. */
export const MOBILE_GUIDE = "mobile-install";

const LINK = "self-start text-primary underline";

export function MobileMethods({ repo }: { repo: string }) {
    const t = useTranslations("account");
    const locale = useLocale();
    const guide = (
        <a href={publicDocHref(locale, MOBILE_GUIDE)} target="_blank" rel="noreferrer" className={LINK}>
            {t("downloads.mobile.guide")}
        </a>
    );
    const methods = [
        { name: "SideStore", detail: t("downloads.mobile.sidestore"), recommended: true },
        { name: "AltStore", detail: t("downloads.mobile.altstore"), recommended: false },
        { name: "Apple Developer Program", detail: t("downloads.mobile.paid"), recommended: false }
    ];
    const limits = ["freeExpiry", "freeApps", "freePush", "freeVpn"] as const;

    return (
        <>
            <DownloadRows>
                <DownloadRow
                    mark={<Package className="size-4 shrink-0" />}
                    name="Obtainium"
                    detail={t("downloads.mobile.obtainiumDetail")}
                />
                <DownloadRow
                    mark={<SystemMark os={IOS} />}
                    name={IOS}
                    detail={t("downloads.mobile.iosDetail")}
                    action={
                        <StepsDialog
                            label={t("downloads.mobile.iosOpen")}
                            title={t("downloads.mobile.iosTitle")}
                        >
                            <ul className="flex min-w-0 flex-col gap-3">
                                {methods.map((method) => (
                                    <li key={method.name} className="min-w-0">
                                        <p className="flex min-w-0 flex-wrap items-center gap-2 font-medium">
                                            {method.name}
                                            {method.recommended ? (
                                                <Badge variant="neutral">
                                                    {t("downloads.mobile.recommended")}
                                                </Badge>
                                            ) : null}
                                        </p>
                                        <p className="text-muted-foreground">{method.detail}</p>
                                    </li>
                                ))}
                            </ul>
                            <div className="min-w-0">
                                <p className="font-medium">{t("downloads.mobile.freeTitle")}</p>
                                <ul className="list-disc ps-5 text-muted-foreground">
                                    {limits.map((limit) => (
                                        <li key={limit}>{t(`downloads.mobile.${limit}`)}</li>
                                    ))}
                                </ul>
                            </div>
                            <p className="text-muted-foreground">{t("downloads.mobile.eu")}</p>
                            <a
                                href={`https://github.com/${repo}/releases?q=ios-v&expanded=true`}
                                target="_blank"
                                rel="noreferrer"
                                className={LINK}
                            >
                                {t("downloads.mobile.ipa")}
                            </a>
                            {guide}
                        </StepsDialog>
                    }
                />
            </DownloadRows>
            <p className="text-xs text-muted-foreground">{t("downloads.mobile.androidLimits")}</p>
            <div className="flex flex-col text-xs">{guide}</div>
        </>
    );
}
