/** Places: one place at a glance - its cameras beside each room's own controls. */

import { tourScene } from "../runtime/tour";
import { PageHeader } from "@polaris/ui";
import { Chrome } from "../runtime/chrome";
import { defineScene } from "../runtime/scene";
import { placesCatalogs } from "../../../apps/places/messages";
import { CABIN_ID, placeOverview, places } from "../fixtures/places";
import { PlaceSwitcher } from "../../../apps/places/src/screens/place-switcher";
import { OverviewView } from "../../../apps/places/src/screens/overview/overview-view";

const placesStill = defineScene({
    id: "places",
    app: "home",
    path: "/places",
    actions: (ctx) => ({
        placeOverviewAction: () => ({ overview: placeOverview(ctx) }),
        listDeviceOrderAction: () => ({ keys: [] }),
        listScenesAction: () => ({
            data: {
                scenes: [
                    {
                        id: "morning",
                        name: ctx.say("Good morning", "Buenos días"),
                        icon: "sun",
                        color: "amber",
                        active: false
                    },
                    {
                        id: "movie",
                        name: ctx.say("Movie night", "Noche de cine"),
                        icon: "film",
                        color: "primary",
                        active: true
                    },
                    {
                        id: "away",
                        name: ctx.say("Away", "Fuera de casa"),
                        icon: "house",
                        color: "neutral",
                        active: false
                    }
                ],
                candidates: [],
                canCreate: false
            }
        })
    }),
    // The page `/places` draws, with what it would have read.
    render: (ctx) => {
        const t = placesCatalogs.translator(ctx.locale, "places");
        const all = places(ctx);
        const current = all.find((place) => place.id === CABIN_ID)!;
        return (
            <Chrome>
                <div className="mx-auto flex w-full max-w-6xl flex-col gap-6">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                        <PageHeader
                            title={current.name}
                            description={t("pages.overview.description")}
                        />
                        <PlaceSwitcher places={all} current={current} canManage />
                    </div>
                    <OverviewView placeId={CABIN_ID} places={all} resident canControl canManage />
                </div>
            </Chrome>
        );
    }
});

/** The place, then the porch light switched on and the front door opened. */
export const placesOverview = tourScene(
    [placesStill],
    [{ hold: 1800 }, { fresh: true, hold: 1600 }, { fresh: true, hold: 2800 }]
);
