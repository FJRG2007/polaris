/**
 * The offer to download one of Polaris's own apps, as Downloads draws it.
 *
 * The lookups wait on GitHub and the Android stores (`lib/app-releases.ts`,
 * `store-listings`), and nothing on the page waits with them: every component
 * here hands its lookup to a client list unawaited, so the card - rows, labels,
 * buttons - is drawn in the first paint and only the version and the links fill
 * in when the answer lands. The halves that decide what to draw take the answer
 * rather than fetching it, so every state can be asserted without a network.
 */

import { androidStores } from "@polaris/ui/account-downloads/store-listings";
import { IOS_SOURCE_ROUTE } from "@/lib/ios-source";
import { LiveDeckFile } from "@polaris/ui/account-downloads/deck-card";
import {
    ANDROID_TAG_PREFIX,
    COMPANION_TAG_PREFIX,
    DESKTOP_TAG_PREFIX,
    EXTENSION_TAG_PREFIX,
    IOS_TAG_PREFIX,
    STREAMDECK_TAG_PREFIX,
    TERMINAL_TAG_PREFIX,
    appLookup,
    type AppLookup
} from "@/lib/app-releases";
import {
    AndroidFilesOffer,
    DesktopDownloadOffer,
    DesktopFilesOffer,
    ExtensionDownloadOffer,
    ExtensionFilesOffer,
    LiveAndroidFiles,
    LiveFiles,
    LiveIosFiles,
    TerminalFilesOffer
} from "@/components/app-download-offers";

export {
    AndroidFilesOffer,
    DesktopDownloadOffer,
    DesktopFilesOffer,
    ExtensionDownloadOffer,
    ExtensionFilesOffer,
    TerminalFilesOffer
};

/** A lookup that cannot fail into the page: a throw reads as "could not ask". */
function lookup(repo: string, prefix: string): Promise<AppLookup> {
    return appLookup(repo, prefix).catch(() => ({ download: null, reached: false }));
}

/**
 * The files of each app on Downloads. None of these waits: each hands its
 * lookup, unawaited, to a client list that draws every row and button at once,
 * fills the version in from what this browser saw last, and swaps in the fresh
 * answer when it lands (`useLiveAnswer`). The lookups themselves serve the
 * server's held answer at once and refresh behind it (`lib/app-releases.ts`).
 */
export function DesktopFiles({ repo }: { repo: string }) {
    return <LiveFiles app="desktop" repo={repo} lookup={lookup(repo, DESKTOP_TAG_PREFIX)} />;
}

/** Polaris Terminal's installers. */
export function TerminalFiles({ repo }: { repo: string }) {
    return <LiveFiles app="terminal" repo={repo} lookup={lookup(repo, TERMINAL_TAG_PREFIX)} />;
}

/** The extension's packages. */
export function ExtensionFiles({ repo }: { repo: string }) {
    return (
        <LiveFiles app="extension" repo={repo} lookup={lookup(repo, EXTENSION_TAG_PREFIX)} />
    );
}

/** Every way to install it on Android: the APK from GitHub, and the stores. */
export function AndroidFiles({ repo }: { repo: string }) {
    return (
        <LiveAndroidFiles
            repo={repo}
            lookup={lookup(repo, ANDROID_TAG_PREFIX)}
            // Never rejects into the page: a store that cannot be asked is a
            // store not offered, as it was before.
            stores={androidStores().catch(() => ({ play: null, fdroid: null }))}
        />
    );
}

/** The iPhone release, and this server's app source for SideStore and AltStore. */
export function IosFiles({ repo, serverUrl }: { repo: string; serverUrl: Promise<string | null> }) {
    return (
        <LiveIosFiles
            repo={repo}
            lookup={lookup(repo, IOS_TAG_PREFIX)}
            sourceUrl={serverUrl.then((url) => (url ? `${url.replace(/\/+$/, "")}${IOS_SOURCE_ROUTE}` : null))}
        />
    );
}

/** The Stream Deck plugin's installer. */
export function StreamDeckRelease({ repo }: { repo: string }) {
    return (
        <LiveDeckFile
            app="streamdeck"
            repo={repo}
            lookup={lookup(repo, STREAMDECK_TAG_PREFIX)}
            suffix=".streamDeckPlugin"
        />
    );
}

/** The Companion module's package. */
export function CompanionRelease({ repo }: { repo: string }) {
    return (
        <LiveDeckFile
            app="companion"
            repo={repo}
            lookup={lookup(repo, COMPANION_TAG_PREFIX)}
            suffix=".tgz"
        />
    );
}
