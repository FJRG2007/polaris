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
 * any request has left.
 */

import { notFound } from "next/navigation";
import { host } from "@polaris/app-host";
import { hospitalityT } from "../../../lib/i18n";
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

export const dynamic = "force-dynamic";

export default async function HospitalityPage({ params }: { params: Promise<Record<string, string | string[]>> }) {
    const [user, raw, t] = await Promise.all([
        host.session.requirePermission("hospitality.use"),
        params.then((all) => all.path),
        hospitalityT()
    ]);
    const screen = hospitalityScreen(Array.isArray(raw) ? raw : raw ? [raw] : []);
    if (!screen) notFound();
    const manager = await host.session.sessionCan(user, "hospitality.manage");
    // The register is a manager's: a waiter is not offered it in the rail, and the address answers 404.
    if (screen.manager && !manager) notFound();
    const tab = screen.path;
    return (
        <TabFrame title={t(screen.key)} tab={tab} hint={t(screen.hint)}>
            {tab === "menu" ? (
                <HospitalityScreen manager={manager} />
            ) : tab === "kitchen" ? (
                <KitchenScreen />
            ) : tab === "pass" ? (
                <ExpoScreen />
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
        </TabFrame>
    );
}
