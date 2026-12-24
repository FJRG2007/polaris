/** Hospitality: the kitchen's screen, every table's order as it was sent. */

import { Chrome } from "../runtime/chrome";
import { TEAM, ago, id } from "../fixtures/people";
import { defineScene, type SceneContext } from "../runtime/scene";
import type { KitchenTicket } from "../../../apps/hospitality/src/lib/till";
import { TabFrame } from "../../../apps/hospitality/src/screens/frame";
import { useHospitalityT } from "../../../apps/hospitality/src/screens/i18n";
import { KitchenScreen } from "../../../apps/hospitality/src/screens/kitchen-screen";

const VENUE = id("hospitality-venue", 1);

function tickets(ctx: SceneContext): KitchenTicket[] {
    const say = ctx.say;
    let lineNo = 0;
    const line = (name: string, quantity: number, minutesAgo: number, more: Partial<KitchenTicket["lines"][number]> = {}) => ({
        id: id("hospitality-line", ++lineNo),
        name,
        quantity,
        note: "",
        course: 1,
        seat: 0,
        remake: false,
        set: null,
        clash: [],
        modifiers: [],
        status: "sent",
        sentAt: ago(ctx.now, minutesAgo),
        ...more
    });
    return [
        {
            orderId: id("hospitality-order", 1),
            table: "4",
            waiterName: TEAM.ana.name,
            allergies: [],
            type: "dineIn",
            lines: [
                line(say("Grilled octopus", "Pulpo a la brasa"), 1, 14),
                line(say("Caesar salad", "Ensalada César"), 2, 14, { modifiers: [say("No croutons", "Sin picatostes")] }),
                line(say("Ribeye steak", "Entrecot"), 2, 14, { course: 2, note: say("Medium rare", "Al punto") })
            ]
        },
        {
            orderId: id("hospitality-order", 2),
            table: "9",
            waiterName: TEAM.sam.name,
            allergies: [],
            type: "dineIn",
            lines: [
                line(say("Mushroom risotto", "Risotto de setas"), 1, 7),
                line(say("Burger", "Hamburguesa"), 3, 7, { modifiers: [say("Extra cheese", "Extra de queso")] })
            ]
        },
        {
            orderId: id("hospitality-order", 3),
            table: "12",
            waiterName: TEAM.priya.name,
            allergies: [],
            type: "dineIn",
            lines: [
                line(say("Tomato soup", "Crema de tomate"), 2, 2),
                line(say("Chicken skewers", "Brochetas de pollo"), 2, 2)
            ]
        }
    ];
}

/** The page `/hospitality/kitchen` draws: the app's frame around the kitchen. */
function Kitchen() {
    const t = useHospitalityT();
    return (
        <TabFrame title={t("tabs.kitchen")} tab="kitchen">
            <KitchenScreen manager />
        </TabFrame>
    );
}

export const hospitality = defineScene({
    id: "hospitality",
    app: "hospitality",
    path: "/hospitality/kitchen",
    actions: (ctx) => ({
        readKitchenScreenAction: () => ({
            ok: true,
            venueId: VENUE,
            tickets: tickets(ctx),
            pace: null,
            messages: [],
            stations: [],
            prepStep: true,
            prepMode: "screen",
            printOnly: []
        }),
        // The sold-out button's list: nothing is sold out tonight.
        readMenuAction: () => ({
            ok: true,
            menu: { venues: [], venueId: VENUE, categories: [], products: [] }
        })
    }),
    render: () => (
        <Chrome>
            <Kitchen />
        </Chrome>
    )
});
