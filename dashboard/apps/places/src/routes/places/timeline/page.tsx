/**
 * What was recorded, along time.
 *
 * Events answers "what did the cameras notice"; Clips lists files. This is the
 * way a recorder is actually used: pick a moment on a track and watch from there.
 */

import { z } from "zod";
import { PageHeader } from "@polaris/ui";
import { TimelineView } from "../../../screens/timeline/timeline-view";
import { requireHomeUser } from "../../../lib/access";
import { placesT } from "../../../lib/i18n";
import { currentPlace } from "../../../lib/current-place";
import { PlaceSwitcher } from "../../../screens/place-switcher";

export const dynamic = "force-dynamic";

/** A copied link: one camera at one instant. Anything else is ignored. */
const LINK = z.object({
    camera: z.string().min(1).max(64),
    at: z.coerce.number().int().positive().max(8.64e15)
});

export default async function TimelinePage({
    searchParams
}: {
    searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
    const link = LINK.safeParse((await searchParams) ?? {});
    const t = await placesT();
    const { install, canControl, canManage } = await requireHomeUser("home.read", "recordings");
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
            <TimelineView
                canControl={canControl}
                canManage={canManage}
                link={link.success ? link.data : null}
            />
        </div>
    );
}
