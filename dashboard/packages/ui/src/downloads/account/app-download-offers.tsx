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

import { useContext, useEffect, useState } from "react";
import type { ReactNode } from "react";
import { Download, ExternalLink, Loader2 } from "lucide-react";
import { Badge, Button, Skeleton } from "../../index";
import { useTranslations } from "../../i18n";
import { useLiveAnswer, type LiveAnswerOptions } from "./live-answer";
import {
    pickFileAcross,
    type AppDownload,
    type AppLookup,
    type FoundFile
} from "./app-releases";
import { BrowserChoice } from "./browser-choice";
import { IosFilesOffer } from "./ios-files-offer";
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

/**
 * A download button whose file is still being looked up: drawn where the real
 * one will be, the same size, and disabled, so the row never jumps and nobody
 * presses a link to a version that may already be gone.
 */
export function CheckingDownload({
    variant = "secondary",
    size = "sm"
}: {
    variant?: "primary" | "secondary" | "outline";
    size?: "sm" | "md";
}) {
    const t = useTranslations("components");
    return (
        <Button
            variant={variant}
            size={size}
            disabled
            aria-busy="true"
            title={t("downloads.checking")}
        >
            <Loader2 className="size-4 animate-spin" aria-hidden="true" /> {t("downloads.download")}
            <span className="sr-only">{t("downloads.checking")}</span>
        </Button>
    );
}

/** Where a version string will be, the width of one, until it is known. */
export function VersionSkeleton() {
    return <Skeleton aria-hidden="true" className="inline-block h-4 w-12 align-middle" />;
}

/** The releases page, for a row whose file could not be looked up. */
export function ReleasesLink({ repo }: { repo: string; }) {
    const t = useTranslations("components");
    return (
        <Button asChild size="sm" variant="outline">
            <a href={`https://github.com/${repo}/releases`} target="_blank" rel="noreferrer">
                {t("downloads.android.releases")} <ExternalLink className="size-3.5" />
            </a>
        </Button>
    );
}

/** One row: the file to fetch, or the fact that no recent release has one. */
function PlatformFile({
    row,
    found,
    name,
    pending,
    unreachable
}: {
    row: PlatformRow;
    found: FoundFile | null;
    /** What to call it instead of the platform, for a browser already picked. */
    name?: string;
    /** The release is still being looked up. */
    pending?: boolean;
    /** The repository, when GitHub could not be asked. */
    unreachable?: string;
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
            {pending ? (
                <CheckingDownload />
            ) : found ? (
                <DownloadWithGuide
                    item={row.guide}
                    href={found.file.url}
                    fileName={found.file.name}
                    size="sm"
                >
                    <Download className="size-4" /> {t("downloads.download")}
                </DownloadWithGuide>
            ) : unreachable ? (
                <ReleasesLink repo={unreachable} />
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
 *
 * The rows are drawn before the release is known: while it is looked up the
 * version is the one this browser saw last (or a placeholder its width) and
 * each button is drawn disabled. When GitHub could not be asked, the rows stay
 * and each button leads to the release page instead.
 */
function PlatformList({
    rows,
    download,
    nothing,
    name,
    unreachable,
    pending = false
}: {
    rows: readonly PlatformRow[];
    download: AppDownload | null;
    nothing: string;
    name?: string;
    /** The repository, when GitHub could not be asked: the list says so and links
     *  to its releases instead of claiming there are none. */
    unreachable?: string;
    /** The release is still being looked up; `download` is the last one seen. */
    pending?: boolean;
}) {
    const t = useTranslations("components");
    const [os, setOs] = useInstallPlatform();
    const bySystem = rows.some((row) => row.os);
    const shown = bySystem ? rows.filter((row) => row.os === os) : rows;
    const lost = !pending && !download && unreachable ? unreachable : undefined;
    if (!pending && !download && !lost) {
        return (
            <p className="rounded-md border border-dashed border-border px-3 py-3 text-sm text-muted-foreground">
                {nothing}
            </p>
        );
    }
    return (
        <>
            {lost ? (
                <p
                    role="status"
                    className="rounded-md border border-dashed border-border px-3 py-3 text-sm text-muted-foreground"
                >
                    {t.rich("downloads.unreachable", {
                        link: (chunks) => (
                            <a
                                className="underline"
                                href={`https://github.com/${lost}/releases`}
                                target="_blank"
                                rel="noreferrer"
                            >
                                {chunks}
                            </a>
                        )
                    })}
                </p>
            ) : null}
            {/* The version sits on the list rather than over it: what somebody
                is deciding is which file, and the version is a fact about all of
                them. */}
            <div className="flex flex-wrap items-center justify-between gap-2">
                {lost ? (
                    <span />
                ) : (
                    <p
                        className="flex items-center gap-1.5 text-xs text-muted-foreground"
                        aria-busy={pending && !download ? "true" : undefined}
                    >
                        {download ? (
                            <Badge variant="neutral">{download.version}</Badge>
                        ) : (
                            <VersionSkeleton />
                        )}
                        {download ? (
                            <a
                                className="underline"
                                href={download.url}
                                target="_blank"
                                rel="noreferrer"
                            >
                                {t("downloads.whatChanged")}
                            </a>
                        ) : (
                            <span>{t("downloads.whatChanged")}</span>
                        )}
                    </p>
                )}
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
                        pending={pending}
                        unreachable={lost}
                        found={download ? pickFileAcross(download, row.has, row.not) : null}
                    />
                ))}
            </div>
        </>
    );
}

/** The desktop app, one installer per platform. */
export function DesktopFilesOffer({
    download,
    unreachable,
    pending
}: {
    download: AppDownload | null;
    /** The repository, when GitHub could not be asked. */
    unreachable?: string;
    /** The release is still being looked up; `download` is the last one seen. */
    pending?: boolean;
}) {
    const t = useTranslations("components");
    return (
        <PlatformList
            rows={DESKTOP_ROWS}
            download={download}
            unreachable={unreachable}
            pending={pending}
            nothing={t("downloads.noDesktopVersion")}
        />
    );
}

/** Polaris Terminal, one installer per system. */
export function TerminalFilesOffer({
    download,
    unreachable,
    pending
}: {
    download: AppDownload | null;
    /** The repository, when GitHub could not be asked. */
    unreachable?: string;
    /** The release is still being looked up; `download` is the last one seen. */
    pending?: boolean;
}) {
    const t = useTranslations("components");
    return (
        <PlatformList
            rows={TERMINAL_ROWS}
            download={download}
            unreachable={unreachable}
            pending={pending}
            nothing={t("downloads.noTerminalVersion")}
        />
    );
}

/** The extension's package for the browser picked on its card, or one per browser. */
export function ExtensionFilesOffer({
    download,
    unreachable,
    pending
}: {
    download: AppDownload | null;
    /** The repository, when GitHub could not be asked. */
    unreachable?: string;
    /** The release is still being looked up; `download` is the last one seen. */
    pending?: boolean;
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
            pending={pending}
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
 * A store appears the day it carries the app (`store-listings`); the APK row is
 * always there, its version and button filled in once the release is known.
 */
export function AndroidFilesOffer({
    download,
    stores,
    unreachable,
    pending = false
}: {
    download: AppDownload | null;
    stores: AndroidStores;
    /** The repository, when GitHub could not be asked. */
    unreachable?: string;
    /** The release is still being looked up; `download` is the last one seen. */
    pending?: boolean;
}) {
    const t = useTranslations("components");
    const apk = download ? (pickFileAcross(download, [".apk"])?.file ?? null) : null;
    const first = stores.play ? "play" : stores.fdroid ? "fdroid" : "apk";
    const lost = !pending && !download && unreachable ? unreachable : undefined;
    const recommended = (
        <Badge variant="neutral" className="shrink-0">
            {t("downloads.android.recommended")}
        </Badge>
    );
    const apkDetail: ReactNode = pending
        ? t.rich("downloads.android.apkDetail", {
              version: download ? download.version : <VersionSkeleton key="version" />
          })
        : apk && download
          ? t("downloads.android.apkDetail", { version: download.version })
          : lost
            ? t("downloads.android.unreachable")
            : t("downloads.android.notReleased");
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
                detail={apkDetail}
                action={
                    pending ? (
                        <CheckingDownload variant={first === "apk" ? "primary" : "outline"} />
                    ) : apk ? (
                        <Button asChild size="sm" variant={first === "apk" ? "primary" : "outline"}>
                            <a href={apk.url} download={apk.name}>
                                <Download className="size-4" /> {t("downloads.download")}
                            </a>
                        </Button>
                    ) : lost ? (
                        <StoreLink href={`https://github.com/${lost}/releases`}>
                            {t("downloads.android.releases")}
                        </StoreLink>
                    ) : null
                }
            />
        </DownloadRows>
    );
}

/* -------------------------------------------------------------------------- */
/* Drawn now, filled in when the lookup answers                                */
/* -------------------------------------------------------------------------- */

const HTTPS = /^https:\/\//;

function isFile(value: unknown): boolean {
    const file = value as { name?: unknown; url?: unknown; } | null;
    return (
        typeof file === "object" &&
        file !== null &&
        typeof file.name === "string" &&
        typeof file.url === "string" &&
        HTTPS.test(file.url)
    );
}

/** Whether a value read back from storage is a release this module drew. */
export function isAppDownload(value: unknown, depth = 0): value is AppDownload {
    const release = value as Partial<Record<keyof AppDownload, unknown>> | null;
    if (typeof release !== "object" || release === null) return false;
    if (typeof release.url !== "string" || !HTTPS.test(release.url)) return false;
    if (typeof release.version !== "string" || release.version === "") return false;
    if (!Array.isArray(release.files) || !release.files.every(isFile)) return false;
    if (release.earlier === undefined) return true;
    return (
        depth === 0 &&
        Array.isArray(release.earlier) &&
        release.earlier.every((earlier) => isAppDownload(earlier, depth + 1))
    );
}

function isLookup(value: unknown): value is AppLookup {
    const lookup = value as { download?: unknown; reached?: unknown; } | null;
    return (
        typeof lookup === "object" &&
        lookup !== null &&
        typeof lookup.reached === "boolean" &&
        (lookup.download === null || isAppDownload(lookup.download))
    );
}

function isStores(value: unknown): value is AndroidStores {
    const stores = value as { play?: unknown; fdroid?: unknown; } | null;
    const link = (entry: unknown) =>
        entry === null || (typeof entry === "string" && HTTPS.test(entry));
    return typeof stores === "object" && stores !== null && link(stores.play) && link(stores.fdroid);
}

/** A lookup that could not reach GitHub is not kept, and does not replace a
 *  release this browser already holds: those files are still on GitHub. */
export const LOOKUP_ANSWER: LiveAnswerOptions<AppLookup> = {
    valid: isLookup,
    keep: (fresh) => fresh.reached,
    settle: (held, fresh) => (!fresh.reached && !fresh.download && held?.download ? held : fresh)
};

const STORES: LiveAnswerOptions<AndroidStores> = { valid: isStores };

const NO_STORES: AndroidStores = { play: null, fdroid: null };

/** Which app's files a live list draws. */
export type LiveFilesApp = "desktop" | "terminal" | "extension";

const FILES_OFFERS = {
    desktop: DesktopFilesOffer,
    terminal: TerminalFilesOffer,
    extension: ExtensionFilesOffer
} as const;

/**
 * One app's files, drawn at once: every row and button now, the version this
 * browser saw last until `lookup` answers, then the fresh one. Pass the lookup
 * unawaited from the server; nothing on the page waits on it.
 */
export function LiveFiles({
    app,
    repo,
    lookup
}: {
    app: LiveFilesApp;
    repo: string;
    lookup: Promise<AppLookup>;
}) {
    const { value, pending } = useLiveAnswer(`${repo}:${app}`, lookup, LOOKUP_ANSWER);
    const Offer = FILES_OFFERS[app];
    return (
        <Offer
            download={value?.download ?? null}
            pending={pending}
            unreachable={pending || value?.reached ? undefined : repo}
        />
    );
}

/** The iPhone release, drawn at once like the others. */
export function LiveIosFiles({
    repo,
    lookup,
    sourceUrl
}: {
    repo: string;
    lookup: Promise<AppLookup>;
    /** The app source on this server's public address, once that is read. */
    sourceUrl: Promise<string | null>;
}) {
    const { value, pending } = useLiveAnswer(`${repo}:ios`, lookup, LOOKUP_ANSWER);
    const [source, setSource] = useState<string | null>(null);
    useEffect(() => {
        let live = true;
        // Two arguments, never `.then().catch()`: a promise handed down from the
        // server arrives as React's own thenable, whose `then` returns nothing, so
        // a chained `.catch` took the whole page down the moment iPhone was picked.
        sourceUrl.then(
            (url) => void (live && setSource(url)),
            () => undefined
        );
        return () => void (live = false);
    }, [sourceUrl]);
    return (
        <IosFilesOffer
            download={value?.download ?? null}
            pending={pending}
            sourceUrl={source}
            unreachable={pending || value?.reached ? undefined : repo}
        />
    );
}

/** Every way to install it on Android, drawn at once; the APK's version and the
 *  store listings fill in as their lookups answer. */
export function LiveAndroidFiles({
    repo,
    lookup,
    stores
}: {
    repo: string;
    lookup: Promise<AppLookup>;
    stores: Promise<AndroidStores>;
}) {
    const release = useLiveAnswer(`${repo}:android`, lookup, LOOKUP_ANSWER);
    const listed = useLiveAnswer("android-stores", stores, STORES);
    return (
        <AndroidFilesOffer
            download={release.value?.download ?? null}
            pending={release.pending}
            stores={listed.value ?? NO_STORES}
            unreachable={release.pending || release.value?.reached ? undefined : repo}
        />
    );
}
