/**
 * What was recorded, along time.
 *
 * Events answers "what did the cameras notice"; Clips lists files. This is the
 * way a recorder is actually used: pick a moment on a track and watch from there.
 */

import { PageHeader } from "@polaris/ui";
import { TimelineView } from "../../../screens/timeline/timeline-view";
import { requireHomeUser } from "../../../lib/access";
import { placesT } from "../../../lib/i18n";
import { currentPlace } from "../../../lib/current-place";
import { PlaceSwitcher } from "../../../screens/place-switcher";

export const dynamic = "force-dynamic";

export default async function TimelinePage() {
    const t = await placesT();
    const { install, canManage } = await requireHomeUser("home.read");
    const place = await currentPlace(install.id);

    return (
        <div className="mx-auto flex w-full max-w-6xl flex-col gap-6">
            <div className="flex flex-wrap items-start justify-between gap-2">
                <PageHeader
                    title={t("pages.timeline.title")}
                    description={t("pages.timeline.description")}
                />
                <PlaceSwitcher
                    places={place.places}
                    current={place.current}
                    canManage={canManage}
                />
            </div>
            <TimelineView />
        </div>
    );
}
