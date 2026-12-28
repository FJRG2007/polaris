"use server";

/**
 * The staff time clock. Clocking, linking a tag and reading one's own hours
 * need `hospitality.use` and, on a linked device, a role that is a clock (a
 * handheld, the till, a kitchen screen - never the guest's screen); the person
 * proves who they are with their PIN or tag. The month's report, corrections,
 * weekly hours and taking a tag away are a manager's (`hospitality.manage`),
 * which no linked device ever is. Every input is validated first.
 */

import * as clock from "../lib/clock";
import { invalid, outcome, type Outcome } from "../lib/outcome";
import { scoped } from "../lib/reach";
import type { WorkerMonth } from "../model/clock";
import {
    amendInput,
    bindTagInput,
    clockBoardInput,
    clockHoursInput,
    clockInput,
    clockReportInput,
    clockTagInput,
    myClockInput,
    removeTagInput
} from "../model/clock-schemas";

export async function readClockBoardAction(raw: unknown): Promise<Outcome<{ board: clock.ClockBoard }>> {
    const input = clockBoardInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.clock", async (user) => ({ board: await clock.readClockBoard(user, input.data.venueId) }), "clock");
}

export async function clockAction(raw: unknown): Promise<Outcome<{ done: clock.ClockDone }>> {
    const input = clockInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.clock", async (user) => ({ done: await clock.clock(input.data, user) }), "clock");
}

export async function clockTagAction(raw: unknown): Promise<Outcome<{ done: clock.ClockDone }>> {
    const input = clockTagInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.clock", async (user) => ({ done: await clock.clockByTag(input.data, user) }), "clock");
}

export async function bindTagAction(raw: unknown): Promise<Outcome<{ name: string }>> {
    const input = bindTagInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.clock", async (user) => clock.bindTag(input.data, user), "clock");
}

export async function readMyClockAction(raw: unknown): Promise<Outcome<{ month: WorkerMonth }>> {
    const input = myClockInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.clock", async (user) => ({ month: await clock.readMyClock(input.data, user) }), "clock");
}

export async function readClockReportAction(raw: unknown): Promise<Outcome<{ report: clock.ClockReport | null }>> {
    const input = clockReportInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.reports.read", scoped(input.data, async (user) => {
        const venue = await clock.clockVenue(user, input.data.venueId, input.data.zone);
        return { report: venue ? await clock.monthReport(venue, input.data.month) : null };
    }));
}

export async function amendClockAction(raw: unknown): Promise<Outcome<{ id: string }>> {
    const input = amendInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.staff.write", scoped(input.data, async (user) => clock.amend(input.data, user)));
}

export async function setClockHoursAction(raw: unknown): Promise<Outcome<object>> {
    const input = clockHoursInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.staff.write", scoped(input.data, async (user) => (await clock.setWeeklyHours(input.data, user), {})));
}

export async function removeClockTagAction(raw: unknown): Promise<Outcome<object>> {
    const input = removeTagInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.staff.write", scoped(input.data, async (user) => (await clock.removeTags(input.data.venueId, input.data.staffId, user), {})));
}
