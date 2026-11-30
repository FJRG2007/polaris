/**
 * Hospitality: `/hospitality` is service (the floor and its orders) and
 * `/hospitality/kitchen` the kitchen display, `/hospitality/pass` the pass (expo), `/hospitality/calling` the takeaway calling screen, `/hospitality/delivery` the delivery board,
 * `/hospitality/reservations` the host stand (bookings and waitlist), `/hospitality/display` the screen the
 * customer faces at the till, `/hospitality/till` the till and
 * `/hospitality/menu` the menu, `/hospitality/devices` the linked devices, `/hospitality/reports` the
 * owner's sales reports, `/hospitality/clock` the staff time clock (and, for a manager, its month),
 * `/hospitality/stock` the stock, recipes, counts and purchasing, `/hospitality/customers` the customers and
 * their loyalty program. The server hands over the frame and nothing
 * else; the screens read their data in the browser, so the tabs are on screen
 * before any request has left.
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
import { TabFrame } from "../../../screens/frame";

export const dynamic = "force-dynamic";

const TABS = [
    { path: "", key: "tabs.service", hint: "hint.service" },
    { path: "kitchen", key: "tabs.kitchen", hint: "hint.kitchen" },
    { path: "pass", key: "tabs.pass", hint: "hint.pass" },
    { path: "calling", key: "tabs.calling", hint: "hint.calling" },
    // Its own daily screen: the dispatcher works the board all service long (docs/app-boundaries.md).
    { path: "delivery", key: "tabs.delivery", hint: "hint.delivery" },
    { path: "reservations", key: "tabs.reservations", hint: "hint.reservations" },
    { path: "display", key: "tabs.display", hint: "hint.display" },
    { path: "till", key: "tabs.till", hint: "hint.till" },
    { path: "reports", key: "tabs.reports", hint: "hint.reports" },
    { path: "clock", key: "tabs.clock", hint: "hint.clock" },
    { path: "stock", key: "tabs.stock", hint: "hint.stock" },
    { path: "customers", key: "tabs.customers", hint: "hint.customers" },
    { path: "menu", key: "tabs.menu", hint: "hint.menu" },
    { path: "devices", key: "tabs.devices", hint: "hint.devices" }
] as const;

/** Tabs only a manager is offered at all. */
const MANAGER_ONLY: ReadonlySet<string> = new Set(["till", "reports", "stock", "customers", "devices"]);

export default async function HospitalityPage({ params }: { params: Promise<Record<string, string | string[]>> }) {
    const [user, raw, t] = await Promise.all([
        host.session.requirePermission("hospitality.use"),
        params.then((all) => all.path),
        hospitalityT()
    ]);
    const path = Array.isArray(raw) ? raw : raw ? [raw] : [];
    const tab = path[0] ?? "";
    if (path.length > 1 || !TABS.some((x) => x.path === tab)) notFound();
    const manager = await host.session.sessionCan(user, "hospitality.manage");
    // The till is a manager's: a waiter is not offered the tab at all.
    if (MANAGER_ONLY.has(tab) && !manager) notFound();
    const tabs = TABS.filter((x) => manager || !MANAGER_ONLY.has(x.path)).map((x) => ({
        href: x.path ? `/hospitality/${x.path}` : "/hospitality",
        label: t(x.key),
        current: x.path === tab
    }));
    return (
        <TabFrame label={t("tabs.label")} tab={tab} tabs={tabs} hint={t(TABS.find((x) => x.path === tab)!.hint)}>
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
            ) : tab === "clock" ? (
                <ClockScreen manager={manager} />
            ) : (
                <ServiceScreen manager={manager} />
            )}
        </TabFrame>
    );
}
