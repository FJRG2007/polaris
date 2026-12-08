/**
 * `/hospitality-link`: the address a handheld, till or kitchen screen is left
 * open on. Outside sign-in (core draws it as a public page): unlinked it shows
 * the code to type on the Devices tab, linked it opens straight into the work.
 * What a linked device may do is decided by each action, for its venue only.
 * `/hospitality-link/r/<token>` is a paid check's receipt, opened from its QR;
 * `/hospitality-link/f/<token>` is a full invoice's printable page.
 * `/hospitality-link/m/<slug>` a venue's menu, opened from the QR on a table.
 * `/hospitality-link/c/<token>` a customer's loyalty card.
 * `/hospitality-link/t/<token>` one table's QR: its menu, and ordering from it.
 * `/hospitality-link/b/<slug>` a venue's booking page, for guests to book a table.
 */

import { prisma } from "@polaris/db";
import { Suspense } from "react";
import { cookies } from "next/headers";
import { notFound } from "next/navigation";
import { readStaffMode } from "../../../model/staff-mode";
import { readCustomerScreen } from "../../../model/customer-screen";
import { deviceFromToken } from "../../../lib/devices";
import { DEVICE_COOKIE } from "../../../model/device-link";
import { DeviceWork, LinkScreen } from "../../../screens/device-screens";
import { ProductCardsSkeleton } from "../../../screens/skeleton-shapes";
import { ReceiptPage } from "../../../screens/receipt-page";
import { InvoicePage } from "../../../screens/invoice-page";
import { PublicMenuPage } from "../../../screens/public-menu-page";
import { CardPage } from "../../../screens/card-page";
import { SelfOrderPage } from "../../../screens/self-order-page";
import { BookingPage } from "../../../screens/booking-page";

export const dynamic = "force-dynamic";

export default async function HospitalityLinkPage({ params }: { params: Promise<Record<string, string | string[]>> }) {
    const path = (await params).path;
    if (Array.isArray(path) && path.length === 2 && path[0] === "r" && path[1]) return <ReceiptPage token={path[1]} />;
    if (Array.isArray(path) && path.length === 2 && path[0] === "f" && path[1]) return <InvoicePage token={path[1]} />;
    if (Array.isArray(path) && path.length === 2 && path[0] === "m" && path[1]) return <PublicMenuPage slug={path[1]} />;
    if (Array.isArray(path) && path.length === 2 && path[0] === "c" && path[1]) return <CardPage token={path[1]} />;
    if (Array.isArray(path) && path.length === 2 && path[0] === "t" && path[1]) return <SelfOrderPage token={path[1]} />;
    if (Array.isArray(path) && path.length === 2 && path[0] === "b" && path[1]) return <BookingPage slug={path[1]} />;
    if (path && (!Array.isArray(path) || path.length > 0)) notFound();
    return (
        <Suspense fallback={<ProductCardsSkeleton className="p-4" />}>
            <DeviceArea />
        </Suspense>
    );
}

/** The device linked from this browser, with what its venue lets it do, or the link screen. */
async function DeviceArea() {
    const token = (await cookies()).get(DEVICE_COOKIE)?.value;
    const device = token ? await deviceFromToken(token) : null;
    if (!device) return <LinkScreen />;
    const venue = await prisma.hospitalityVenue.findUnique({ where: { id: device.venueId }, select: { staffMode: true, customerScreen: true } });
    return (
        <DeviceWork
            name={device.name}
            role={device.role}
            staffMode={readStaffMode(venue?.staffMode)}
            customerScreen={readCustomerScreen(venue?.customerScreen).enabled}
        />
    );
}
