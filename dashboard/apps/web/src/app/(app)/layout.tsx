/**
 * The authenticated group: resolve the session, then draw the frame.
 *
 * The frame itself is AppChrome, a component rather than this layout, because a
 * public profile is outside this group and still has to look like Polaris to
 * somebody who is signed in. What is left here is the one thing that is true of
 * this group and not of that page: reaching any screen under it without a
 * session, or with one that has not cleared its gate, is a redirect.
 */

import { Suspense, type ReactNode } from "react";
import { requireUser } from "@/lib/session";
import { AppChrome } from "@/components/app-chrome";
import { ProvideAppHostUi } from "@/components/app-host/client";
import { SessionKeeper } from "@/components/session-keeper";
import { SessionRiskKeeper } from "@/components/session-risk/session-risk-keeper";
import { AccountWatcher } from "@/components/account-watcher";
import { OfflineWrites } from "@/components/offline-writes";
import { DesktopStaleBanner } from "@/components/desktop-stale-banner";
import { DeviceKeyHandover } from "@/components/device-key-handover";
import { ComputerAutoPair } from "@/components/polar/computers/computer-auto-pair";
import { ComputersDialogHost } from "@/components/polar/computers/computers-dialog";
import { Messages } from "@/components/i18n/messages";
import { OwnTracker } from "@/components/analytics/own-tracker";
import { PageTiming } from "@/components/telemetry/page-timing";
import { PhonePerf } from "@/components/telemetry/phone-perf";
import { getLocale } from "@/lib/i18n/request";
import { VIEW_ONLY_ATTRIBUTE } from "@/lib/chat/e2ee/view-only";
import { heldRuntimeAppViews } from "@/lib/apps/runtime-catalog";
import { loadedBundles } from "@/lib/app-bundles/loader";
import { integrationViewsOf } from "@/lib/app-bundles/integrations";
import { RuntimeAppsRegistrar } from "@/components/app-bundles/runtime-apps-registrar";

export default async function AppLayout({ children }: { children: ReactNode }) {
    const [user, locale] = await Promise.all([requireUser(), getLocale()]);
    return (
        <AppChrome user={user}>
            {/* Before the screens, so an installable app's components find the
                dashboard's pieces when they render. */}
            <ProvideAppHostUi />
            {/* Apps published after this image: what the held catalog lists, never waiting on it. */}
            {/* And how each installed app plugs into the shared surfaces (`polaris.integrations`). */}
            <RuntimeAppsRegistrar
                apps={heldRuntimeAppViews("en-US")}
                localized={locale === "en-US" ? undefined : heldRuntimeAppViews(locale)}
                integrations={integrationViewsOf(loadedBundles(), locale)}
            />
            <SessionKeeper />
            {/* Seen by the sealed screens before any of their effects run (lib/chat/e2ee/view-only). */}
            {user.viewingAs ? <span hidden {...{ [VIEW_ONLY_ATTRIBUTE]: "" }} /> : null}
            {/* The session's device proof and rotating token (lib/session-risk). */}
            {user.viewingAs ? null : <SessionRiskKeeper />}
            {/* How long this screen took to load, into Polaris' own Telemetry. */}
            <PageTiming />
            {/* Inside the phone apps only: what makes a screen lag, kept until sent from This app. */}
            <PhonePerf />
            {/* Polaris' own visits, as the Analytics project named Polaris (first-party, stays here). */}
            {user.viewingAs ? null : (
                <Suspense fallback={null}>
                    <OwnTracker user={{ id: user.id, name: user.name }} />
                </Suspense>
            )}
            {/* The real account behind the session: an administrator looking at
                Polaris as somebody else is still signed in as themselves. */}
            <AccountWatcher userId={user.viewingAs?.actorId ?? user.id} />
            {/* A Windows desktop app several releases behind, which could not update itself. */}
            <Messages namespaces={["appSettings"]}>
                <DesktopStaleBanner />
            </Messages>
            {/* What this device wrote while Polaris could not be reached. */}
            <OfflineWrites userId={user.id} />
            {/* A new device of this account gets its end-to-end keys from the others, and they hand them over.
                Never while an administrator views as somebody: a key handed to that view would be theirs. */}
            {user.viewingAs ? null : (
                <Messages namespaces={["accountSecurity"]}>
                    <DeviceKeyHandover userId={user.id} />
                </Messages>
            )}
            {/* Inside the desktop app, this computer joins Polar Code by itself. Never while viewing as somebody. */}
            {user.viewingAs ? null : <ComputerAutoPair />}
            {/* Your computers, opened from Polar Code's place picker. */}
            <ComputersDialogHost />
            {children}
        </AppChrome>
    );
}
