/**
 * Downloads (/account/downloads): every way of having Polaris somewhere other
 * than this tab.
 *
 * One page rather than a card wherever each thing happened to be built. The
 * desktop app was offered under Preferences because that is where the browser's
 * install prompt was already being held, and the extension under "Connect an app"
 * because that screen was about pasting a server address into Bitwarden's clients
 * - so somebody after "the Polaris apps" had to know which unrelated screen each
 * one was hiding behind. There is now one answer to that question, and the two
 * screens point here.
 *
 * **A card per thing, rows per place it runs.** Each card says what the thing
 * does, lists where it can be installed with the one thing to press beside each,
 * and ends on a drawing of it in use. The long step-by-step instructions open
 * from a row rather than filling the card. What can be installed right now comes
 * first; what is coming says so, with no button that implies a file.
 *
 * Nothing waits on GitHub or the stores. Every card is drawn whole in the first
 * paint - its rows, labels, "Planned" rows and buttons - and each lookup is handed
 * to its list unawaited (`components/app-download.tsx`): the version this browser
 * saw last shows at once, the buttons stay disabled until their files are known,
 * and the fresh answer replaces only what changed. A page about downloading things
 * must not be a skeleton while it finds out what the versions are.
 */

import { Suspense } from "react";
import { Skeleton } from "@polaris/ui";
import { loadEnv } from "@polaris/config";
import { listApiKeys } from "@polaris/auth";
import { TvOffer } from "./tv-offer";
import { ServerQr } from "./server-qr";
import { ThisDeviceApp } from "@/components/this-app/this-device-app";
import { DownloadsPage as DownloadsView } from "@polaris/ui/account-downloads/downloads-page";
import { requireUser } from "@/lib/session";
import { publicAppUrl } from "@/lib/domain-service";
import { InstallAppOffer, NativeAppOffer } from "@/components/installed-app";
import {
    AndroidFiles,
    IosFiles,
    CompanionRelease,
    DesktopFiles,
    ExtensionFiles,
    StreamDeckRelease,
    TerminalFiles
} from "@/components/app-download";
import { FIREFOX_PACKAGE_ROUTE } from "@/lib/extension-package";
import { signedFirefoxFile } from "@polaris/ui/account-downloads/extension-install";
import { tvDownload, extensionDownload, tvInstallable } from "@/lib/app-releases";
import { IosPaidInstall } from "@/components/ios-paid-install";
import { StreamDeckSection, type ConnectedDeck } from "./streamdeck-section";

export const dynamic = "force-dynamic";

/** The decks connected to this account: its live keys of kind "streamdeck". */
async function connectedDecks(userId: string): Promise<ConnectedDeck[]> {
    const now = Date.now();
    return (await listApiKeys(userId))
        .filter(
            (key) =>
                key.kind === "streamdeck" &&
                !key.revokedAt &&
                (!key.expiresAt || Date.parse(key.expiresAt) > now)
        )
        .map((key) => ({
            id: key.id,
            name: key.name,
            createdAt: key.createdAt,
            lastUsedAt: key.lastUsedAt
        }));
}

/** The Stream Deck card, once the decks on the account are known. */
async function Decks({
    userId,
    repo,
    serverUrl
}: {
    userId: string;
    repo: string;
    serverUrl: Promise<string | null>;
}) {
    const [decks, address] = await Promise.all([connectedDecks(userId), serverUrl]);
    return (
        <StreamDeckSection
            decks={decks}
            repo={repo}
            address={address?.replace(/\/+$/, "") ?? null}
            pluginFile={<StreamDeckRelease repo={repo} />}
            moduleFile={<CompanionRelease repo={repo} />}
        />
    );
}

export default async function DownloadsPage() {
    const user = await requireUser();
    // Not awaited: every card draws now. The CLI's address starts as the one this
    // page is open on, which the reader has just proven reaches this Polaris, and
    // only the Stream Deck card - the one that lists what is on the account -
    // waits, under a skeleton of its own.
    const serverUrl = publicAppUrl().catch(() => null);
    const repo = loadEnv().POLARIS_REPO;

    return (
        <DownloadsView
            repo={repo}
            serverUrl={serverUrl}
            thisDevice={<ThisDeviceApp desktop={false} />}
            webApp={<InstallAppOffer />}
            tv={
                <TvOffer
                    // Not awaited: the dialog lists them once they are read.
                    own={import("@/lib/app-extensions/registry")
                        .then(({ appTelevisions }) => appTelevisions(user))
                        .catch(() => [])}
                    // Not awaited: the card draws now and learns whether there is
                    // anything to install when GitHub answers.
                    released={tvDownload(repo).then(tvInstallable)}
                    download={<DesktopFiles repo={repo} />}
                />
            }
            // Not awaited either: the button learns whether Firefox has a signed
            // package when GitHub answers, and offers the steps until then.
            signedFirefox={extensionDownload(repo)
                .then((found) =>
                    found && signedFirefoxFile(found.files) ? FIREFOX_PACKAGE_ROUTE : null
                )
                .catch(() => null)}
            extensionFiles={<ExtensionFiles repo={repo} />}
            deck={
                <Suspense fallback={<Skeleton className="h-64 w-full" aria-busy="true" />}>
                    <Decks userId={user.id} repo={repo} serverUrl={serverUrl} />
                </Suspense>
            }
            mobileFiles={<AndroidFiles repo={repo} />}
            iosFiles={
                <>
                    <IosFiles repo={repo} serverUrl={serverUrl} />
                    <ServerQr serverUrl={serverUrl} />
                </>
            }
            iosPaid={<IosPaidInstall />}
            terminalFiles={<TerminalFiles repo={repo} />}
            desktopFiles={
                <NativeAppOffer>
                    <DesktopFiles repo={repo} />
                </NativeAppOffer>
            }
        />
    );
}
