"use client";

/**
 * The offer to download one of Polaris's own apps - the desktop app, and the
 * browser extension.
 *
 * Both wait on GitHub (`lib/app-releases.ts`), and neither is what the screen
 * around it is for: the preferences page is about how Polaris is drawn, and the
 * clients page is about an address to paste into an app. So each offer is a
 * component of its own, streamed in behind a Suspense boundary instead of held in
 * front of the page. Everything saying what the app is renders at once, and the
 * only thing missing for as long as the lookup takes is the button itself.
 *
 * Each one is split in two. The half that decides what to draw takes the answer
 * rather than fetching it, so both of its states can be asserted without a network;
 * the half above it does nothing but await.
 */

import { useContext } from "react";
import { Download, ExternalLink } from "lucide-react";
import type { ReactNode } from "react";
import { Badge, Button } from "../../index";
import { useTranslations } from "../../i18n";
import { pickFileAcross, type AppDownload, type FoundFile } from "./app-releases";
import { BrowserChoice } from "./browser-choice";
import { browserGuide } from "./browser-guide";
import { DownloadRow, DownloadRows } from "../download-card";
import type { AndroidStores } from "./store-listings";
import { AndroidMark, FDroidMark, GooglePlayMark } from "./client-marks";
import { DownloadWithGuide } from "./download-guide";
import type { InstallPlatform } from "./install-platform";
import { PlatformSelect, useInstallPlatform } from "./platform-select";
import type { GuideItem } from "@polaris/ui/install-guide-steps";

/** The desktop app's download, or the fact that there is not one yet. */
export function DesktopDownloadOffer({ download }: { download: AppDownload | null }) {
    const t = useTranslations("components");
    if (download) {
        return (
            <div>
                <Button asChild variant="secondary">
                    <a href={download.url} target="_blank" rel="noreferrer">
                        <Download className="size-4" />{" "}
                        {t("downloads.desktopVersion", { version: download.version })}
                    </a>
                </Button>
            </div>
        );
    }
    return (
        <>
            <div>
                {/* Shown and disabled rather than hidden: somebody who has heard the
                    app exists should find out here that it is not out yet, instead
                    of looking for a button nobody drew. */}
                <Button variant="secondary" disabled>
                    <Download className="size-4" /> {t("downloads.desktop")}
                </Button>
            </div>
            <p className="text-xs text-muted-foreground">{t("downloads.notReleased")}</p>
        </>
    );
}

/** The extension's package, or the fact that none has been published. */
export function ExtensionDownloadOffer({ download }: { download: AppDownload | null }) {
    const t = useTranslations("components");
    return (
        <>
            <div className="mt-2">
                {download ? (
                    <Button asChild size="sm">
                        <a href={download.url} target="_blank" rel="noreferrer">
                            <Download className="size-4" />{" "}
                            {t("downloads.version", { version: download.version })}
                        </a>
                    </Button>
                ) : (
                    <Button size="sm" disabled>
                        <Download className="size-4" /> {t("downloads.extension")}
                    </Button>
                )}
            </div>
            {!download ? (
                <p className="mt-2 text-xs text-muted-foreground">{t("downloads.noPackage")}</p>
            ) : null}
        </>
    );
}

/* -------------------------------------------------------------------------- */
/* One file at a time, for the download center                                 */
/* -------------------------------------------------------------------------- */

/**
 * What each row of the download center is: a name somebody recognizes, and the
 * file for it.
 *
 * The rows are written out rather than generated from whatever the release
 * happens to carry, because the names on a release are its packagers' - forge
 * calls a build `Polaris-0.2.0-arm64.dmg` and WXT calls one
 * `polaris-0.1.0-chrome.zip` - and "arm64" is not what somebody looking for a Mac
 * download is reading for. So the screen says "macOS, Apple silicon" and this
 * says which file that is.
 *
 * `has` and `not` are the terms `pickFile` matches on. A row whose file is not on
 * the newest release offers the newest earlier one that has it, naming that
 * version: a release is public before its last installer is attached, and a
 * Windows build still compiling used to leave Windows with nothing to press. A
 * row no recent release has is drawn anyway, saying so: a missing row is
 * indistinguishable from one nobody thought to add.
 */
interface PlatformRow {
    /** What the platform is called, as `downloads.platforms.<platform>`. */
    readonly platform: string;
    /** What the file is, where the label does not already say it: `downloads.notes.<note>`. */
    readonly note?: string;
    readonly has: readonly string[];
    readonly not?: readonly string[];
    /** The install guide its download opens. */
    readonly guide: GuideItem;
    /** The system it runs on, for a list that shows one system at a time. */
    readonly os?: InstallPlatform;
}

const DESKTOP_ROWS: readonly PlatformRow[] = [
    { platform: "windows", note: "installer", has: [".exe"], guide: "desktop", os: "windows" },
    {
        platform: "macArm",
        note: "diskImage",
        has: [".dmg", "arm64"],
        guide: "desktop",
        os: "macos"
    },
    {
        platform: "macIntel",
        note: "diskImage",
        has: [".dmg", "x64"],
        guide: "desktop",
        os: "macos"
    },
    { platform: "linux", note: "debian", has: [".deb"], guide: "desktop", os: "linux" },
    { platform: "linux", note: "appImage", has: [".appimage"], guide: "desktop", os: "linux" }
];

/**
 * Polaris Terminal, one installer per system, as `terminal-release.yml` builds
 * them: `PolarisTerminalSetup.exe`, `PolarisTerminal.dmg` (one universal image
 * for both kinds of Mac) and `PolarisTerminal-x86_64.AppImage`.
 */
const TERMINAL_ROWS: readonly PlatformRow[] = [
    { platform: "windows", note: "installer", has: [".exe"], guide: "terminal", os: "windows" },
    { platform: "macos", note: "diskImage", has: [".dmg"], guide: "terminal", os: "macos" },
    { platform: "linux", note: "appImage", has: [".appimage"], guide: "terminal", os: "linux" }
];

const EXTENSION_ROWS: readonly PlatformRow[] = [
    // The sources archive WXT writes beside the Firefox package is a zip with
    // "firefox" nowhere in it, but the add-on and the sources both sit on the same
    // release - so the add-on is the one that is not the sources.
    {
        platform: "chromium",
        has: [".zip", "chrome"],
        not: ["sources"],
        guide: "extension-chromium"
    },
    { platform: "firefox", has: [".zip", "firefox"], not: ["sources"], guide: "extension-firefox" }
];

/** One row: the file to fetch, or the fact that no recent release has one. */
function PlatformFile({
    row,
    found,
    name
}: {
    row: PlatformRow;
    found: FoundFile | null;
    /** What to call it instead of the platform, for a browser already picked. */
    name?: string;
}) {
    const t = useTranslations("components");
    return (
        <div className="flex items-center justify-between gap-3 py-2">
            <div className="min-w-0">
                <p className="text-sm">{name ?? t(`downloads.platforms.${row.platform}`)}</p>
                {row.note ? (
                    <p className="text-xs text-muted-foreground">
                        {t(`downloads.notes.${row.note}`)}
                    </p>
                ) : null}
                {found?.earlier ? (
                    <p
                        className="truncate text-xs text-muted-foreground"
                        title={t("downloads.fromVersion", { version: found.version })}
                    >
                        {t("downloads.fromVersion", { version: found.version })}
                    </p>
                ) : null}
            </div>
            {found ? (
                <DownloadWithGuide
                    item={row.guide}
                    href={found.file.url}
                    fileName={found.file.name}
                    size="sm"
                >
                    <Download className="size-4" /> {t("downloads.download")}
                </DownloadWithGuide>
            ) : (
                // Named rather than hidden: a build missing from a release that has
                // the others is something to notice, not something to smooth over.
                <span className="shrink-0 text-xs text-muted-foreground">
                    {t("downloads.notInRelease")}
                </span>
            )}
        </div>
    );
}

/**
 * Every row of one app's release, or one sentence saying there is no release.
 * Rows that name a system are shown one system at a time, the reader's own
 * first, with the picker every install line on the page uses: five installers
 * for four systems is a list to read, one is an answer.
 */
function PlatformList({
    rows,
    download,
    nothing,
    name,
    unreachable
}: {
    rows: readonly PlatformRow[];
    download: AppDownload | null;
    nothing: string;
    name?: string;
    /** The repository, when GitHub could not be asked: the list says so and links
     *  to its releases instead of claiming there are none. */
    unreachable?: string;
}) {
    const t = useTranslations("components");
    const [os, setOs] = useInstallPlatform();
    const bySystem = rows.some((row) => row.os);
    const shown = bySystem ? rows.filter((row) => row.os === os) : rows;
    if (!download && unreachable) {
        return (
            <p
                role="status"
                className="rounded-md border border-dashed border-border px-3 py-3 text-sm text-muted-foreground"
            >
                {t.rich("downloads.unreachable", {
                    link: (chunks) => (
                        <a
                            className="underline"
                            href={`https://github.com/${unreachable}/releases`}
                            target="_blank"
                            rel="noreferrer"
                        >
                            {chunks}
                        </a>
                    )
                })}
            </p>
        );
    }
    if (!download) {
        return (
            <p className="rounded-md border border-dashed border-border px-3 py-3 text-sm text-muted-foreground">
                {nothing}
            </p>
        );
    }
    return (
        <>
            {/* The version sits on the list rather than over it: what somebody
                is deciding is which file, and the version is a fact about all of
                them. */}
            <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                    <Badge variant="neutral">{download.version}</Badge>
                    <a className="underline" href={download.url} target="_blank" rel="noreferrer">
                        {t("downloads.whatChanged")}
                    </a>
                </p>
                {bySystem ? (
                    <PlatformSelect
                        className="w-44"
                        value={os}
                        label={t("downloads.system")}
                        onChange={setOs}
                    />
                ) : null}
            </div>
            <div className="flex flex-col divide-y divide-border rounded-md border border-border px-3">
                {shown.map((row) => (
                    <PlatformFile
                        key={`${row.platform}-${row.has.join("-")}`}
                        row={row}
                        name={name}
                        found={pickFileAcross(download, row.has, row.not)}
                    />
                ))}
            </div>
        </>
    );
}

/** The desktop app, one installer per platform. */
export function DesktopFilesOffer({
    download,
    unreachable
}: {
    download: AppDownload | null;
    /** The repository, when GitHub could not be asked. */
    unreachable?: string;
}) {
    const t = useTranslations("components");
    return (
        <PlatformList
            rows={DESKTOP_ROWS}
            download={download}
            unreachable={unreachable}
            nothing={t("downloads.noDesktopVersion")}
        />
    );
}

/** Polaris Terminal, one installer per system. */
export function TerminalFilesOffer({
    download,
    unreachable
}: {
    download: AppDownload | null;
    /** The repository, when GitHub could not be asked. */
    unreachable?: string;
}) {
    const t = useTranslations("components");
    return (
        <PlatformList
            rows={TERMINAL_ROWS}
            download={download}
            unreachable={unreachable}
            nothing={t("downloads.noTerminalVersion")}
        />
    );
}

/** The extension's package for the browser picked on its card, or one per browser. */
export function ExtensionFilesOffer({
    download,
    unreachable
}: {
    download: AppDownload | null;
    /** The repository, when GitHub could not be asked. */
    unreachable?: string;
}) {
    const t = useTranslations("components");
    const browser = useContext(BrowserChoice);
    const build = browser === "firefox" ? "firefox" : "chromium";
    return (
        <PlatformList
            rows={browser ? EXTENSION_ROWS.filter((row) => row.platform === build) : EXTENSION_ROWS}
            name={browser ? browserGuide(browser).label : undefined}
            download={download}
            unreachable={unreachable}
            nothing={t("downloads.noExtensionVersion")}
        />
    );
}

/** A store's listing, opened beside the page. */
function StoreLink({
    href,
    primary = false,
    children
}: {
    href: string;
    /** The way this page recommends, drawn as the one to press. */
    primary?: boolean;
    children: ReactNode;
}) {
    return (
        <Button asChild size="sm" variant={primary ? "primary" : "outline"}>
            <a href={href} target="_blank" rel="noreferrer">
                {children} <ExternalLink className="size-3.5" />
            </a>
        </Button>
    );
}

/**
 * Every way to install Polaris on an Android phone, the best first: Google
 * Play, which updates it with everything else on the phone; F-Droid, built from
 * the source; and the APK itself, which the app keeps up to date on its own.
 * A store appears the day it carries the app (`store-listings`); the APK is
 * always offered while a release has one.
 */
export function AndroidFilesOffer({
    download,
    stores,
    unreachable
}: {
    download: AppDownload | null;
    stores: AndroidStores;
    /** The repository, when GitHub could not be asked. */
    unreachable?: string;
}) {
    const t = useTranslations("components");
    const apk = download ? (pickFileAcross(download, [".apk"])?.file ?? null) : null;
    const first = stores.play ? "play" : stores.fdroid ? "fdroid" : "apk";
    const recommended = (
        <Badge variant="neutral" className="shrink-0">
            {t("downloads.android.recommended")}
        </Badge>
    );
    return (
        <DownloadRows label={t("downloads.android.title")}>
            {stores.play ? (
                <DownloadRow
                    mark={<GooglePlayMark className="size-4" />}
                    name="Google Play"
                    detail={t("downloads.android.playDetail")}
                    action={
                        <>
                            {first === "play" ? recommended : null}
                            <StoreLink href={stores.play} primary={first === "play"}>{t("downloads.android.open")}</StoreLink>
                        </>
                    }
                />
            ) : null}
            {stores.fdroid ? (
                <DownloadRow
                    mark={<FDroidMark className="size-4" />}
                    name="F-Droid"
                    detail={t("downloads.android.fdroidDetail")}
                    action={
                        <>
                            {first === "fdroid" ? recommended : null}
                            <StoreLink href={stores.fdroid} primary={first === "fdroid"}>{t("downloads.android.open")}</StoreLink>
                        </>
                    }
                />
            ) : null}
            <DownloadRow
                mark={<AndroidMark className="size-4" />}
                name={t("downloads.android.apk")}
                detail={
                    apk && download
                        ? t("downloads.android.apkDetail", { version: download.version })
                        : !download && unreachable
                          ? t("downloads.android.unreachable")
                          : t("downloads.android.notReleased")
                }
                action={
                    apk ? (
                        <Button asChild size="sm" variant={first === "apk" ? "primary" : "outline"}>
                            <a href={apk.url} download={apk.name}>
                                <Download className="size-4" /> {t("downloads.download")}
                            </a>
                        </Button>
                    ) : !download && unreachable ? (
                        <StoreLink href={`https://github.com/${unreachable}/releases`}>
                            {t("downloads.android.releases")}
                        </StoreLink>
                    ) : null
                }
            />
        </DownloadRows>
    );
}
