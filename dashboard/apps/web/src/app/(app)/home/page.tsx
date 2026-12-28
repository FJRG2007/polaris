/**
 * The Overview: where signing in lands.
 *
 * Everything the grid needs to draw itself - which cards, in what order, at what
 * size, and the links pinned above them - is resolved here, because it is one
 * column of the user row and a set of permission checks the layout has already
 * paid for. The figures inside the cards are not: those are fetched by the grid
 * once it is on screen, so the first thing somebody sees after signing in is
 * their dashboard rather than a spinner over one.
 */

import { cookies } from "next/headers";
import { OverviewGrid } from "./overview-grid";
import { Messages } from "@/components/i18n/messages";
import { resolveOverviewLayout } from "@polaris/core";
import { accessFor, requireUser } from "@/lib/session";
import { SetupWizardOffer } from "@/components/setup/setup-wizard-entry";
import { overviewFeatures } from "@/lib/overview/features";
import { availableOverviewWidgets } from "@/lib/overview/catalog";
import { availableAppWidgetKinds } from "@/lib/overview/app-widgets";
import { EMPTY_CARDS_COOKIE, parseEmptyCardsCookie } from "@/lib/overview/empty-cards";
import { getOverviewPreferences } from "@/lib/overview/prefs-service";
import {
    deniedSectionLimits,
    heldSectionPermissions,
    installedSectionApps,
    reachableApps
} from "@/lib/app-access";

export const dynamic = "force-dynamic";

export default async function OverviewPage() {
    const user = await requireUser();
    const access = accessFor(user);
    const features = await overviewFeatures(user.id);
    const [preferences, available, apps, held, installed, limited, appKinds, jar] = await Promise.all([
        getOverviewPreferences(user.id),
        availableOverviewWidgets({ ...access, features }),
        reachableApps(access),
        heldSectionPermissions(access),
        installedSectionApps(access),
        deniedSectionLimits(access),
        // The cards the installed apps offer. Their names only: what each card
        // shows is read once the grid is on screen.
        availableAppWidgetKinds().catch(() => []),
        cookies()
    ]);

    return (
        <Messages namespaces={["home", "tasks"]}>
            <OverviewGrid
                name={user.name}
                isAdmin={user.isAdmin}
                preferences={preferences}
                available={available}
                layout={resolveOverviewLayout(preferences, available)}
                apps={apps.map((app) => ({
                    id: app.id,
                    label: app.label,
                    description: app.description,
                    href: app.href
                }))}
                gate={{ held, installed, limited }}
                appKinds={appKinds}
                knownEmpty={parseEmptyCardsCookie(jar.get(EMPTY_CARDS_COOKIE)?.value)}
            />
            {/* Only an administrator is ever offered the first-run setup; it asks
                the server after the Overview is drawn. */}
            {user.isAdmin && !user.viewingAs ? (
                <Messages namespaces={["setup", "catalog"]}>
                    <SetupWizardOffer />
                </Messages>
            ) : null}
        </Messages>
    );
}
