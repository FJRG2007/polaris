/**
 * Over the in-use cap (/oauth/devices-in-use). The account may stay signed in on
 * any number of devices but use only so many at once, and that many are in use
 * right now. Taking over stops the least recently used of them - it stays signed
 * in, and can take its turn back the same way.
 *
 * Asks the guard itself whether the cap is still the one thing holding this
 * session (lib/session-seat-gate), so it never disagrees with the gate.
 */

import { redirect } from "next/navigation";
import { DevicesInUseView } from "./devices-in-use-view";
import { DEVICES_IN_USE_PATH } from "@/lib/session-limits";
import { returnTarget, withReturn } from "@/lib/safe-redirect";
import { devicesInUseNow, heldAt, limitsOf, seatStateOf } from "@/lib/session-seat-gate";

export const dynamic = "force-dynamic";

export default async function DevicesInUsePage({
    searchParams
}: {
    searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
    const back = returnTarget((await searchParams).redirect);
    const gate = await heldAt(DEVICES_IN_USE_PATH, true, back);
    if (!gate.held) redirect(gate.redirect);
    const [limits, state] = await Promise.all([
        limitsOf(gate.session),
        seatStateOf(gate.session.sessionId)
    ]);
    if (!state) redirect(withReturn("/oauth/login", back));
    const devices = await devicesInUseNow(state, limits);
    return <DevicesInUseView cap={limits.maxActive ?? devices.length} devices={devices} />;
}
