"use client";

/**
 * The phones card: which phone, then how - the same two picks as the browser
 * extension's card. Android has the files (the stores, once one lists the app,
 * and the APK) or Obtainium; iPhone has the Home Screen web app and each way of
 * signing the unsigned IPA, from least to most effort, each saying its cost.
 * The long version is the public guide, `docs/features/mobile-install.md`.
 *
 * The phone starts on the one the page is open on and stays a picker, because
 * the reader may be setting up another.
 */

import { CopyLine } from "./copy-line";
import { StepsDialog } from "../steps-dialog";
import { AndroidMark, AppleMark } from "./client-marks";
import { publicDocHref } from "../../lib/public-docs";
import { IosChoice, type IosWay } from "./ios-choice";
import { Badge, RadioGroup, SegmentedControl, type RadioOption } from "../../index";
import { useLocale, useTranslations } from "../../i18n";
import { useEffect, useState, type ReactNode } from "react";

/** The phone systems; product names, the same in every language. */
// i18n-ignore system's name
const IOS = "iOS";
// i18n-ignore system's name
const ANDROID = "Android";

/** The guide's slug on the public docs site. */
export const MOBILE_GUIDE = "mobile-install";

const LINK = "self-start text-primary underline";

/** SideStore's own setup guide. */
const SIDESTORE_GUIDE = "https://docs.sidestore.io/docs/installation/prerequisites";

type Phone = "android" | "ios";
type AndroidWay = "apk" | "obtainium";

/** An iPad asks for desktop pages and calls itself a Mac, one with a touch screen. */
function isApplePhone(agent: string, touchPoints: number): boolean {
    return /iPhone|iPad|iPod/.test(agent) || (/Macintosh/.test(agent) && touchPoints > 1);
}

export function MobileMethods({
    repo,
    android,
    ios,
    paid,
    serverUrl,
    webApp = false
}: {
    repo: string;
    /** The Android files, which wait on GitHub and the stores on their own. */
    android: ReactNode;
    /** The iPhone release (`IosFilesOffer`), likewise. */
    ios: ReactNode;
    /** Installing with the operator's own Apple account, which only a Polaris
     *  can do; the public site has none and shows the IPA instead. */
    paid?: ReactNode;
    /** This Polaris's public address, or null for the one the page is on. */
    serverUrl: string | null | Promise<string | null>;
    /** Whether this page is served by a Polaris, which can then be added to the
     *  Home Screen; the public site cannot. */
    webApp?: boolean;
}) {
    const t = useTranslations("account");
    const locale = useLocale();
    const [phone, setPhone] = useState<Phone>("android");
    const [androidWay, setAndroidWay] = useState<AndroidWay>("apk");
    const [iosWay, setIosWay] = useState<IosWay>("sidestore");

    const [address, setAddress] = useState("");

    useEffect(() => {
        if (isApplePhone(navigator.userAgent, navigator.maxTouchPoints ?? 0)) setPhone("ios");
        // Coming back from enrolling a phone, or following the link to it.
        if (new URLSearchParams(window.location.search).has("ios")) {
            setPhone("ios");
            setIosWay("paid");
        }
    }, []);

    // Settled here, not behind a boundary of its own: that would remount the card
    // and drop the picks when the address arrives.
    useEffect(() => {
        let current = true;
        void Promise.resolve(serverUrl).then((url) => {
            if (current) setAddress((url ?? window.location.origin).replace(/\/+$/, ""));
        });
        return () => {
            current = false;
        };
    }, [serverUrl]);

    const guide = (
        <a href={publicDocHref(locale, MOBILE_GUIDE)} target="_blank" rel="noreferrer" className={LINK}>
            {t("downloads.mobile.guide")}
        </a>
    );
    const tool = iosWay === "altstore" ? "AltStore" : "SideStore";
    const limits = ["freeExpiry", "freeApps", "freePush", "freeVpn"] as const;
    const web: RadioOption<IosWay> = {
        value: "web",
        label: t("downloads.mobile.wayWeb"),
        description: t("downloads.mobile.web")
    };
    // Least effort first.
    const ways: RadioOption<IosWay>[] = [
        ...(webApp ? [web] : []),
        {
            value: "paid",
            label: t("downloads.mobile.wayPaid"),
            description: t("downloads.mobile.paidCost")
        },
        {
            value: "sidestore",
            label: "SideStore",
            description: t("downloads.mobile.sidestore"),
            trailing: <Badge variant="neutral">{t("downloads.mobile.recommended")}</Badge>
        },
        { value: "altstore", label: "AltStore", description: t("downloads.mobile.altstore") }
    ];

    return (
        <div className="flex min-w-0 flex-col gap-3">
            <SegmentedControl<Phone>
                aria-label={t("downloads.mobile.whichPhone")}
                value={phone}
                onValueChange={setPhone}
                className="self-start"
                options={[
                    {
                        value: "android",
                        label: (
                            <span className="inline-flex items-center gap-1.5">
                                <AndroidMark className="size-4" /> {ANDROID}
                            </span>
                        )
                    },
                    {
                        value: "ios",
                        label: (
                            <span className="inline-flex items-center gap-1.5">
                                <AppleMark className="size-4" /> {IOS}
                            </span>
                        )
                    }
                ]}
            />

            {phone === "android" ? (
                <>
                    <SegmentedControl<AndroidWay>
                        aria-label={t("downloads.mobile.how")}
                        value={androidWay}
                        onValueChange={setAndroidWay}
                        className="self-start"
                        options={[
                            { value: "apk", label: t("downloads.mobile.wayApk") },
                            { value: "obtainium", label: "Obtainium" }
                        ]}
                    />
                    {androidWay === "apk" ? (
                        <>
                            {android}
                            <p className="text-xs text-muted-foreground">
                                {t("downloads.mobile.androidLimits")}
                            </p>
                        </>
                    ) : (
                        <>
                            <p className="text-muted-foreground">
                                {t("downloads.mobile.obtainiumDetail")}
                            </p>
                            <CopyLine value={`https://github.com/${repo}`} />
                        </>
                    )}
                    <div className="flex flex-col text-xs">{guide}</div>
                </>
            ) : (
                <>
                    <RadioGroup<IosWay>
                        aria-label={t("downloads.mobile.how")}
                        value={iosWay}
                        onValueChange={setIosWay}
                        variant="card"
                        options={ways}
                    />
                    {iosWay === "web" ? (
                        <>
                            <p className="text-muted-foreground">{t("downloads.mobile.webSteps")}</p>
                            {address ? <CopyLine value={address} /> : null}
                            <p className="text-xs text-muted-foreground">
                                {t("downloads.mobile.webNotifications")}
                            </p>
                            <div className="flex flex-col text-xs">{guide}</div>
                        </>
                    ) : (
                        <>
                            {iosWay === "paid" && paid ? (
                                paid
                            ) : (
                                <IosChoice.Provider value={iosWay}>{ios}</IosChoice.Provider>
                            )}
                            {iosWay === "sidestore" ? (
                                <a
                                    href={SIDESTORE_GUIDE}
                                    target="_blank"
                                    rel="noreferrer"
                                    className={`${LINK} text-xs`}
                                >
                                    {t("downloads.mobile.sidestoreGuide")}
                                </a>
                            ) : null}
                            {iosWay === "altstore" ? (
                                <p className="text-xs text-muted-foreground">
                                    {t("downloads.mobile.altstorePal")}
                                </p>
                            ) : null}
                        <div>
                            <StepsDialog
                                label={t("downloads.mobile.iosOpen")}
                                title={t("downloads.mobile.iosTitle")}
                            >
                                {iosWay === "paid" ? (
                                    <p className="text-muted-foreground">{t("downloads.mobile.paid")}</p>
                                ) : (
                                    <>
                                        <ol className="list-decimal ps-5">
                                            <li>
                                                {t("downloads.mobile.stepTool")}{" "}
                                                <a
                                                    href={tool === "SideStore" ? SIDESTORE_GUIDE : "https://altstore.io"}
                                                    target="_blank"
                                                    rel="noreferrer"
                                                    className="text-primary underline"
                                                >
                                                    {tool}
                                                </a>
                                            </li>
                                            <li>{t("downloads.mobile.stepSource", { tool })}</li>
                                            <li>{t("downloads.mobile.stepInstall", { tool })}</li>
                                        </ol>
                                        <div className="min-w-0">
                                            <p className="font-medium">{t("downloads.mobile.freeTitle")}</p>
                                            <ul className="list-disc ps-5 text-muted-foreground">
                                                {limits.map((limit) => (
                                                    <li key={limit}>{t(`downloads.mobile.${limit}`)}</li>
                                                ))}
                                            </ul>
                                        </div>
                                    </>
                                )}
                                <p className="text-muted-foreground">{t("downloads.mobile.eu")}</p>
                                {guide}
                            </StepsDialog>
                        </div>
                        </>
                    )}
                </>
            )}
        </div>
    );
}
