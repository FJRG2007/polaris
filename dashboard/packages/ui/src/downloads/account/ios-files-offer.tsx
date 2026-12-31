"use client";

/**
 * What the iPhone side of the phones card gets from the newest `ios-v*`
 * release: the button that adds this Polaris's app source to SideStore or
 * AltStore, the source address to copy, and the unsigned IPA. Until a release
 * exists it says so and links nowhere.
 *
 * The `sidestore://source?url=` and `altstore://source?url=` schemes are the
 * ones both apps handle (`URLHandler.swift`, `AppDelegate.swift`). Only an
 * iPhone or iPad with the app installed answers them, so any other screen shows
 * a QR code of this Downloads page instead. The code carries the page rather
 * than the scheme: a camera has nothing to offer for a scheme no app handles,
 * while the page can still say what is missing.
 */

import { CopyLine } from "./copy-line";
import { QRCodeSVG } from "qrcode.react";
import { IosChoice } from "./ios-choice";
import { INSTALL_GUIDES, isApplePhone } from "./apple-phone";
import { Button } from "../../index";
import { useTranslations } from "../../i18n";
import { useContext, useEffect, useState } from "react";
import { Download, ExternalLink, Loader2, PlusCircle } from "lucide-react";
import { IOS_SOURCE_ASSET, pickFile, pickFileAcross, type AppDownload } from "./app-releases";

/** How long the app has to take the screen before it counts as not there. */
const OPEN_WAIT_MS = 2000;

type Tool = keyof typeof INSTALL_GUIDES;

/** Whether this screen is an iPhone or iPad; null until the browser is asked. */
function useApplePhone(): boolean | null {
    const [apple, setApple] = useState<boolean | null>(null);
    useEffect(() => {
        setApple(isApplePhone(navigator.userAgent, navigator.maxTouchPoints ?? 0));
    }, []);
    return apple;
}

/** The deep link, and what to do when nothing answers it. A browser does not say
 *  whether an app took a link, only whether the page left the screen. */
function AddToTool({ tool, source }: { tool: Tool; source: string }) {
    const t = useTranslations("account");
    // Counts presses, so each one starts its own wait.
    const [press, setPress] = useState(0);
    const [missing, setMissing] = useState(false);

    useEffect(() => {
        if (!press) return;
        const timer = setTimeout(() => {
            if (document.visibilityState === "visible") setMissing(true);
        }, OPEN_WAIT_MS);
        // Still listening after the message: iOS asks before it opens the app,
        // and the answer can come later than the wait.
        const left = () => {
            clearTimeout(timer);
            setMissing(false);
        };
        const hidden = () => {
            if (document.visibilityState === "hidden") left();
        };
        document.addEventListener("visibilitychange", hidden);
        window.addEventListener("blur", left);
        window.addEventListener("pagehide", left);
        return () => {
            clearTimeout(timer);
            document.removeEventListener("visibilitychange", hidden);
            window.removeEventListener("blur", left);
            window.removeEventListener("pagehide", left);
        };
    }, [press]);

    return (
        <>
            <Button asChild size="sm" variant="primary">
                <a
                    href={`${tool.toLowerCase()}://source?url=${encodeURIComponent(source)}`}
                    onClick={() => {
                        setMissing(false);
                        setPress((count) => count + 1);
                    }}
                >
                    <PlusCircle className="size-4" /> {t("downloads.mobile.addTo", { tool })}
                </a>
            </Button>
            {missing ? (
                <p role="status" className="order-last basis-full text-xs">
                    {t("downloads.mobile.toolMissing", { tool })}{" "}
                    <a
                        href={INSTALL_GUIDES[tool]}
                        target="_blank"
                        rel="noreferrer"
                        className="text-primary underline"
                    >
                        {t("downloads.mobile.installGuide", { tool })}
                    </a>
                </p>
            ) : null}
        </>
    );
}

/** This Downloads page on the source's own address, which the phone can reach,
 *  opened on the iPhone tab. */
function ScanCode({ tool, source }: { tool: Tool; source: string }) {
    const t = useTranslations("account");
    const page = new URL(`/account/downloads?ios=${tool.toLowerCase()}#mobile`, source).href;
    return (
        <div className="flex flex-col items-start gap-1">
            <div className="rounded-md bg-white p-2">
                <QRCodeSVG value={page} size={144} title={t("downloads.mobile.scan")} />
            </div>
            <p className="text-xs text-muted-foreground">{t("downloads.mobile.scan")}</p>
        </div>
    );
}

export function IosFilesOffer({
    download,
    unreachable,
    pending = false,
    sourceUrl
}: {
    download: AppDownload | null;
    /** The repository, when GitHub could not be asked. */
    unreachable?: string;
    /** The release is still being looked up; `download` is the last one seen. */
    pending?: boolean;
    /** The address this server publishes the app source at, on its public app
     *  address (what the phone can reach); none on the public site. */
    sourceUrl?: string | null;
}) {
    const t = useTranslations("account");
    const way = useContext(IosChoice);
    const apple = useApplePhone();

    if (pending) {
        return (
            <div>
                <Button size="sm" variant="outline" disabled aria-busy="true">
                    <Loader2 className="size-4 animate-spin" /> {t("downloads.mobile.checking")}
                </Button>
            </div>
        );
    }
    const found = download ? pickFileAcross(download, [".ipa"]) : null;
    if (!found) {
        return unreachable ? (
            <p className="text-muted-foreground">
                {t("downloads.mobile.unreachable")}{" "}
                <a
                    href={`https://github.com/${unreachable}/releases`}
                    target="_blank"
                    rel="noreferrer"
                    className="text-primary underline"
                >
                    {t("downloads.mobile.releases")}
                </a>
            </p>
        ) : (
            <p className="text-muted-foreground">{t("downloads.mobile.notPublished")}</p>
        );
    }
    const listed = download && pickFile(download.files, [IOS_SOURCE_ASSET]);
    const source = way !== "paid" && listed && sourceUrl ? sourceUrl : null;
    const tool: Tool = way === "altstore" ? "AltStore" : "SideStore";
    return (
        <div className="flex min-w-0 flex-col gap-2">
            <div className="flex flex-wrap items-center gap-2">
                {source && apple ? <AddToTool key={tool} tool={tool} source={source} /> : null}
                <Button asChild size="sm" variant={source ? "outline" : "primary"}>
                    <a href={found.file.url} download={found.file.name}>
                        <Download className="size-4" /> {t("downloads.mobile.ipa")}
                    </a>
                </Button>
                <a
                    href={found.url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-xs text-muted-foreground underline"
                >
                    {t("downloads.mobile.version", { version: found.version })}
                    <ExternalLink className="size-3" />
                </a>
            </div>
            {source && apple === false ? <ScanCode tool={tool} source={source} /> : null}
            {source ? (
                <>
                    <p className="text-xs text-muted-foreground">
                        {t("downloads.mobile.sourceHint", { tool })}
                    </p>
                    <CopyLine value={source} />
                </>
            ) : null}
        </div>
    );
}
