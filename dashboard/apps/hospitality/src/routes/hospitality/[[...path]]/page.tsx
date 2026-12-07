/**
 * Hospitality: `/hospitality` is service (the floor and its orders) and
 * `/hospitality/kitchen` the kitchen display, `/hospitality/pass` the pass (expo), `/hospitality/calling` the takeaway calling screen, `/hospitality/delivery` the delivery board,
 * `/hospitality/reservations` the host stand (bookings and waitlist), `/hospitality/display` the screen the
 * customer faces at the till, `/hospitality/till` the till and
 * `/hospitality/menu` the menu, `/hospitality/devices` the linked devices, `/hospitality/reports` the
 * owner's sales reports, `/hospitality/clock` the staff time clock (and, for a manager, its month),
 * `/hospitality/stock` the stock, recipes, counts and purchasing, `/hospitality/customers` the customers and
 * their loyalty program, `/hospitality/settings` the venue's settings. Polaris' own rail and phone drawer list them
 * (`screens/sections.ts`). The server hands over the frame and nothing else;
 * the screens read their data in the browser, so the frame is on screen before
 * any request has left, with a sketch of the screen in the work area until the
 * screen's own code is running (`screens/screen-skeleton.tsx`).
 */

import { Fragment } from "react";
import { notFound } from "next/navigation";
import { host } from "@polaris/app-host";
import { hospitalityT } from "../../../lib/i18n";
import { own } from "../../../lib/own-permission";
import { HospitalityScreen } from "../../../screens/menu-screen";
import { ServiceScreen } from "../../../screens/service-screen";
import { KitchenScreen } from "../../../screens/kitchen-screen";
import { ExpoScreen } from "../../../screens/expo-screen";
import { CallingScreen } from "../../../screens/calling-screen";
import { DeliveryScreen } from "../../../screens/delivery-screen";
import { ReservationsScreen } from "../../../screens/reservations-screen";
import { CustomerDisplay } from "../../../screens/customer-display";
import { TillScreen } from "../../../screens/till-screen";
import { DevicesScreen } from "../../../screens/devices-screen";
import { ReportsScreen } from "../../../screens/reports-screen";
import { ClockScreen } from "../../../screens/clock-screen";
import { StockScreen } from "../../../screens/stock-screen";
import { CustomersScreen } from "../../../screens/customers-screen";
import { SettingsScreen } from "../../../screens/settings-screen";
import { TabFrame } from "../../../screens/frame";
import { hospitalityScreen } from "../../../screens/sections";
import { ScreenSkeleton } from "../../../screens/screen-skeleton";
import { NewVenueDialog } from "../../../screens/new-venue";
import { VenuePicker } from "../../../screens/venue-picker";
import { NEW_VENUE_PARAM, NEW_VENUE_VALUE, VENUE_PARAM, venueIdOrNull, venueMemoryKey } from "../../../model/venue-choice";

type Query = Record<string, string | string[] | undefined>;

const one = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value) ?? null;

export const dynamic = "force-dynamic";

export default async function HospitalityPage({ params, searchParams }: { params: Promise<Record<string, string | string[]>>; searchParams?: Promise<Query> }) {
    // Only who is asking and what they may open: everything else is the screen's
    // to fetch in the browser. Both checks run at once - the manager one no
    // longer waits for the first to answer (BUG-0203); the `use` one still
    // decides, as it sends away anybody who fails it before anything is drawn.
    const [user, manager, raw, t, query] = await Promise.all([
        host.session.requirePermission(own("hospitality.use")),
        host.session.requireUser().then((user) => host.session.sessionCan(user, own("hospitality.manage"))),
        params.then((all) => all.path),
        hospitalityT(),
        searchParams ?? Promise.resolve<Query>({})
    ]);
    const path = Array.isArray(raw) ? raw : raw ? [raw] : [];
    const screen = hospitalityScreen(path);
    if (!screen) notFound();
    // The register is a manager's: a waiter is not offered it in the rail, and the address answers 404.
    if (screen.manager && !manager) notFound();
    const tab = screen.path;
    // The venue picked in the app bar (BUG-0194): only which screen state to start
    // afresh - every action still resolves the venue on the server.
    const venue = venueIdOrNull(one(query[VENUE_PARAM])) ?? "";
    const creating = manager && one(query[NEW_VENUE_PARAM]) === NEW_VENUE_VALUE;
    return (
        <TabFrame title={t(screen.key)} tab={tab} hint={t(screen.hint)} venueKey={venueMemoryKey(user.id)} picker={<VenuePicker manager={manager} />}>
            {creating ? <NewVenueDialog /> : null}
            <Fragment key={venue}>
            {tab === "menu" ? (
                <HospitalityScreen manager={manager} />
            ) : tab === "kitchen" ? (
                <KitchenScreen manager={manager} />
            ) : tab === "pass" ? (
                <ExpoScreen manager={manager} />
            ) : tab === "calling" ? (
                <CallingScreen />
            ) : tab === "delivery" ? (
                <DeliveryScreen manager={manager} />
            ) : tab === "reservations" ? (
                <ReservationsScreen />
            ) : tab === "display" ? (
                <CustomerDisplay />
            ) : tab === "till" ? (
                <TillScreen manager={manager} />
            ) : tab === "reports" ? (
                <ReportsScreen manager={manager} />
            ) : tab === "stock" ? (
                <StockScreen />
            ) : tab === "customers" ? (
                <CustomersScreen />
            ) : tab === "devices" ? (
                <DevicesScreen />
            ) : tab === "settings" ? (
                <SettingsScreen />
            ) : tab === "clock" ? (
                <ClockScreen manager={manager} />
            ) : (
                <ServiceScreen manager={manager} />
            )}
            </Fragment>
            <ScreenSkeleton tab={tab} settings={tab === "settings" ? path[1] : undefined} />
        </TabFrame>
    );
}
