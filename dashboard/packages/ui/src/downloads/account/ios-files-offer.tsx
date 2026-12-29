"use client";

/**
 * What the iPhone side of the phones card gets from the newest `ios-v*`
 * release: the button that adds this Polaris's app source to SideStore or
 * AltStore, the source address to copy, and the unsigned IPA. Until a release
 * exists it says so and links nowhere.
 *
 * The `sidestore://source?url=` and `altstore://source?url=` schemes are the
 * ones both apps handle (`URLHandler.swift`, `AppDelegate.swift`).
 */

import { CopyLine } from "./copy-line";
import { IosChoice } from "./ios-choice";
import { Button } from "../../index";
import { useTranslations } from "../../i18n";
import { useContext } from "react";
import { Download, ExternalLink, Loader2, PlusCircle } from "lucide-react";
import { IOS_SOURCE_ASSET, pickFile, pickFileAcross, type AppDownload } from "./app-releases";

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
    const tool = way === "altstore" ? "AltStore" : "SideStore";
    return (
        <div className="flex min-w-0 flex-col gap-2">
            <div className="flex flex-wrap items-center gap-2">
                {source ? (
                    <Button asChild size="sm" variant="primary">
                        <a href={`${tool.toLowerCase()}://source?url=${encodeURIComponent(source)}`}>
                            <PlusCircle className="size-4" /> {t("downloads.mobile.addTo", { tool })}
                        </a>
                    </Button>
                ) : null}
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
