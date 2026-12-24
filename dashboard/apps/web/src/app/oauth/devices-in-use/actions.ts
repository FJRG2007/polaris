"use server";

/**
 * Take over from the device used least recently. Only while the in-use cap is
 * what holds this session: anything else the guard asks for comes first.
 */

import { getTranslations } from "@/lib/i18n/request";
import { heldAt, limitsOf, seatStateOf } from "@/lib/session-seat-gate";
import { DEVICES_IN_USE_PATH, takeOverSeat } from "@/lib/session-limits";

export async function takeOverAction(): Promise<{ error?: string }> {
    const t = await getTranslations("auth");
    const gate = await heldAt(DEVICES_IN_USE_PATH, true);
    // A seat came free on its own in the meantime: nothing to take.
    if (!gate.held) return {};
    const [limits, state] = await Promise.all([
        limitsOf(gate.session),
        seatStateOf(gate.session.sessionId)
    ]);
    if (!state) return { error: t("devicesInUse.failed") };
    await takeOverSeat(state, limits);
    return {};
}
