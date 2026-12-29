"use server";

/**
 * The cash desk and paper settings (lib/cash-settings) and the voids log
 * (lib/voids): a manager's only (`hospitality.manage`), every input
 * validated first.
 */

import { z } from "zod";
import * as voids from "../lib/voids";
import * as settings from "../lib/cash-settings";
import { venueOnly } from "../model/order-schemas";
import { cashDrawerInput } from "../model/cash-drawer";
import { customerScreenSchema } from "../model/customer-screen";
import { invalid, outcome, type Outcome } from "../lib/outcome";
import { scoped } from "../lib/reach";
import { TEMPLATE_KINDS, ticketTemplateSchema } from "../model/ticket-templates";

const id = z.string().uuid();

export async function readCashSettingsAction(raw: unknown): Promise<Outcome<settings.CashSettings>> {
    const input = venueOnly.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.cash.read", scoped(input.data, () => settings.readCashSettings(input.data.venueId)));
}

const drawerSave = z.object({ venueId: id, drawer: cashDrawerInput });

export async function saveCashDrawerAction(raw: unknown): Promise<Outcome<object>> {
    const input = drawerSave.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.cash.write", scoped(input.data, async (user) => (await settings.saveCashDrawer(input.data.venueId, input.data.drawer, user), {})));
}

const approvalSave = z.object({ venueId: id, on: z.boolean() });

export async function setVoidApprovalAction(raw: unknown): Promise<Outcome<object>> {
    const input = approvalSave.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.cash.write", scoped(input.data, async (user) => (await settings.setVoidApproval(input.data.venueId, input.data.on, user), {})));
}

const customerScreenSave = z.object({ venueId: id, customerScreen: customerScreenSchema });

export async function saveCustomerScreenAction(raw: unknown): Promise<Outcome<object>> {
    const input = customerScreenSave.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.settings.write", scoped(input.data, async (user) => (await settings.saveCustomerScreen(input.data.venueId, input.data.customerScreen, user), {})));
}

const templateSave = z.object({ venueId: id, kind: z.enum(TEMPLATE_KINDS), template: ticketTemplateSchema });

export async function saveTemplateAction(raw: unknown): Promise<Outcome<object>> {
    const input = templateSave.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.settings.write", scoped(input.data, async (user) => (await settings.saveTemplate(input.data.venueId, input.data.kind, input.data.template, user), {})));
}

const splitSave = z.object({
    venueId: id,
    copies: z.record(z.string().trim().min(1).max(40), z.array(id).max(4)).refine((c) => Object.keys(c).length <= 50),
    combine: z.boolean()
});

export async function saveKitchenSplitAction(raw: unknown): Promise<Outcome<object>> {
    const input = splitSave.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.settings.write", scoped(input.data, async (user) => (await settings.saveKitchenSplit(input.data.venueId, { copies: input.data.copies, combine: input.data.combine }, user), {})));
}

/** A range of business days is at most a year: the log is paged, the people list is not. */
const MAX_RANGE_MS = 370 * 24 * 60 * 60 * 1000;
const logInput = z
    .object({
        venueId: id,
        from: z.string().datetime(),
        to: z.string().datetime(),
        by: z.string().trim().min(1).max(120).optional(),
        before: z.string().datetime().optional()
    })
    .refine((x) => Date.parse(x.from) < Date.parse(x.to) && Date.parse(x.to) - Date.parse(x.from) <= MAX_RANGE_MS, { path: ["to"] });

export async function readVoidLogAction(raw: unknown): Promise<Outcome<voids.VoidLogPage & { people: string[] }>> {
    const input = logInput.safeParse(raw);
    if (!input.success) return invalid();
    const { venueId, by, before } = input.data;
    const from = new Date(input.data.from);
    const to = new Date(input.data.to);
    return outcome("hospitality.cash.read", scoped(input.data, async () => {
        const [page, people] = await Promise.all([
            voids.readVoidLog({ venueId, from, to, by, before: before ? new Date(before) : undefined }),
            before ? Promise.resolve([] as string[]) : voids.voidPeople(venueId, from, to)
        ]);
        return { ...page, people };
    }));
}
