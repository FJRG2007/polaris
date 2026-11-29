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
 * Everything that waits on GitHub waits behind its own boundary: the cards, the
 * headings and the instructions are drawn before the release lookup has answered,
 * because a page about downloading things must not be blank while it finds out
 * what the versions are.
 */

import { Suspense } from "react";
import { loadEnv } from "@polaris/config";
import { listApiKeys } from "@polaris/auth";
import { TvOffer } from "./tv-offer";
import { ThisDeviceApp } from "@/components/this-app/this-device-app";
import { Skeleton } from "@polaris/ui";
import { DownloadsPage as DownloadsView } from "@polaris/ui/account-downloads/downloads-page";
import { requireUser } from "@/lib/session";
import { publicAppUrl } from "@/lib/domain-service";
import { InstallAppOffer, NativeAppOffer } from "@/components/installed-app";
import {
    AndroidFiles,
    DesktopFiles,
    ExtensionFiles,
    TerminalFiles
} from "@/components/app-download";
import { FIREFOX_PACKAGE_ROUTE } from "@/lib/extension-package";
import { signedFirefoxFile } from "@polaris/ui/account-downloads/extension-install";
import {
    companionDownload,
    streamDeckDownload,
    tvDownload,
    extensionDownload,
    tvInstallable
} from "@/lib/app-releases";
import { DeckFile, StreamDeckSection, type ConnectedDeck } from "./streamdeck-section";

export const dynamic = "force-dynamic";

/** The Stream Deck plugin's installer, once GitHub has answered. */
async function StreamDeckRelease({ repo }: { repo: string }) {
    return <DeckFile download={await streamDeckDownload(repo)} suffix=".streamDeckPlugin" />;
}

/** The Companion module's package, once GitHub has answered. */
async function CompanionRelease({ repo }: { repo: string }) {
    return <DeckFile download={await companionDownload(repo)} suffix=".tgz" />;
}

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

/** The shape of a list of files, while the release is being looked up. */
function FilesSkeleton() {
    return (
        <div className="flex flex-col gap-2">
            <Skeleton className="h-3 w-24" />
            <Skeleton className="h-8 w-full" />
            <Skeleton className="h-8 w-full" />
        </div>
    );
}

export default async function DownloadsPage() {
    const user = await requireUser();
    const [serverUrl, decks] = await Promise.all([
        // The address the CLI signs in to. Null falls back to the one this page
        // is open on, which the reader has just proven reaches this Polaris.
        publicAppUrl().catch(() => null),
        connectedDecks(user.id)
    ]);
    const repo = loadEnv().POLARIS_REPO;

    return (
        <DownloadsView
            repo={repo}
            serverUrl={serverUrl}
            thisDevice={<ThisDeviceApp desktop={false} />}
            webApp={<InstallAppOffer />}
            tv={
                <TvOffer
                    // Not awaited: the card draws now and learns whether there is
                    // anything to install when GitHub answers.
                    released={tvDownload(repo).then(tvInstallable)}
                    download={
                        <Suspense fallback={<FilesSkeleton />}>
                            <DesktopFiles repo={repo} />
                        </Suspense>
                    }
                />
            }
            // Not awaited either: the button learns whether Firefox has a signed
            // package when GitHub answers, and offers the steps until then.
            signedFirefox={extensionDownload(repo)
                .then((found) =>
                    found && signedFirefoxFile(found.files) ? FIREFOX_PACKAGE_ROUTE : null
                )
                .catch(() => null)}
            extensionFiles={
                <Suspense fallback={<FilesSkeleton />}>
                    <ExtensionFiles repo={repo} />
                </Suspense>
            }
            deck={
                <StreamDeckSection
                    decks={decks}
                    repo={repo}
                    address={serverUrl?.replace(/\/+$/, "") ?? null}
                    pluginFile={
                        <Suspense fallback={<Skeleton className="h-9 w-48" />}>
                            <StreamDeckRelease repo={repo} />
                        </Suspense>
                    }
                    moduleFile={
                        <Suspense fallback={<Skeleton className="h-9 w-48" />}>
                            <CompanionRelease repo={repo} />
                        </Suspense>
                    }
                />
            }
            mobileFiles={
                <Suspense fallback={<FilesSkeleton />}>
                    <AndroidFiles repo={repo} />
                </Suspense>
            }
            terminalFiles={
                <Suspense fallback={<FilesSkeleton />}>
                    <TerminalFiles repo={repo} />
                </Suspense>
            }
            desktopFiles={
                <NativeAppOffer>
                    <Suspense fallback={<FilesSkeleton />}>
                        <DesktopFiles repo={repo} />
                    </Suspense>
                </NativeAppOffer>
            }
        />
    );
}
