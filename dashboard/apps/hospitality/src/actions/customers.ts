"use server";

/**
 * Customers and loyalty. At the till (`hospitality.use`): find a customer,
 * add one, put them on a check, and spend their points or stamps on it - a
 * linked device only for its own venue's group. The customers list, a
 * customer's history, erasing and exporting them, and the program itself
 * are a manager's (`hospitality.manage`). Every input is validated first.
 */

import { z } from "zod";
import { ownVenue } from "../lib/audit";
import { openVenueShelf, venueShelfWhere } from "../lib/shelf";
import * as loyalty from "../lib/loyalty";
import * as customers from "../lib/customers";
import { resolveVenue } from "../lib/catalog";
import { orderOnly } from "../model/till-schemas";
import { venueOnly } from "../model/order-schemas";
import { invalid, outcome, type Outcome } from "../lib/outcome";
import { scoped } from "../lib/reach";
import type { LoyaltyProgram, LoyaltyUnit } from "../model/loyalty";
import { attachInput, customerInput, customerListInput, customerOnly, customerSearchInput, groupInput, programInput, redeemInput } from "../model/customer-schemas";

export async function searchCustomersAction(raw: unknown): Promise<Outcome<{ customers: customers.CustomerCard[] }>> {
    const input = customerSearchInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.customers.read", async (user) => ({ customers: await customers.searchCustomers(input.data, user) }), "service");
}

/** A new customer made at the till, or one edited there. */
export async function saveCustomerAction(raw: unknown): Promise<Outcome<{ customer: customers.CustomerCard }>> {
    const input = customerInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.customers.write", async (user) => ({ customer: await customers.saveCustomer(input.data, user) }), "service");
}

export async function attachCustomerAction(raw: unknown): Promise<Outcome<object>> {
    const input = attachInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.customers.write", async (user) => (await customers.attachCustomer(input.data, user), {}), "service");
}

export async function readCheckCustomerAction(raw: unknown): Promise<Outcome<{ check: customers.CheckCustomer }>> {
    const input = orderOnly.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.customers.read", async (user) => ({ check: await customers.readCheckCustomer(input.data.orderId, user) }), "service");
}

export async function redeemAction(raw: unknown): Promise<Outcome<{ value: number; units: number }>> {
    const input = redeemInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.customers.write", async (user) => loyalty.redeem(input.data, user), "pay");
}

const cancelInput = z.object({ orderId: z.string().uuid(), version: z.number().int().min(0).optional() });

export async function cancelRewardAction(raw: unknown): Promise<Outcome<object>> {
    const input = cancelInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.customers.write", async (user) => (await loyalty.cancelReward(input.data.orderId, user, input.data.version), {}), "pay");
}

export interface CustomersPage {
    readonly customers: customers.CustomerRow[];
    readonly more: boolean;
    readonly unit: LoyaltyUnit | null;
}

/** The customers screen's load: which venue, and the first page of its group's customers. */
export async function readCustomersAction(raw: unknown): Promise<Outcome<{ venue: { id: string; currency: string } | null } & CustomersPage>> {
    const input = customerListInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.customers.manage", scoped(input.data, async (user) => {
        const venue = await resolveVenue(input.data.venueId, user);
        if (!venue) return { venue: null, customers: [], more: false, unit: null };
        const { venueId: _venueId, ...page } = input.data;
        return { venue: { id: venue.id, currency: venue.currency }, ...(await customers.readCustomers(venue.id, page)) };
    }));
}

export async function customerHistoryAction(raw: unknown): Promise<Outcome<{ history: customers.CustomerHistory; cardLink: string | null }>> {
    const input = customerOnly.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.customers.manage", scoped(input.data, async (user) => {
        const history = await customers.customerHistory(input.data, user);
        return { history, cardLink: history.cardToken ? await customers.cardLink(history.cardToken) : null };
    }));
}

export async function eraseCustomerAction(raw: unknown): Promise<Outcome<object>> {
    const input = customerOnly.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.customers.manage", scoped(input.data, async (user) => (await customers.eraseCustomer(input.data, user), {})));
}

export async function exportCustomersAction(raw: unknown): Promise<Outcome<{ csv: string; count: number }>> {
    const input = venueOnly.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.customers.manage", scoped(input.data, async (user) => customers.exportCustomers(input.data.venueId, user)));
}

export async function readLoyaltyAction(raw: unknown): Promise<Outcome<{ settings: loyalty.LoyaltySettings }>> {
    const input = venueOnly.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.customers.manage", async (user) => (ownVenue(user, input.data.venueId), { settings: await loyalty.readLoyaltySettings(input.data.venueId, venueShelfWhere(await openVenueShelf(user))) }));
}

export async function saveProgramAction(raw: unknown): Promise<Outcome<{ program: LoyaltyProgram }>> {
    const input = programInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.customers.manage", scoped(input.data, async (user) => ({ program: await loyalty.saveProgram(input.data, user) })));
}

export async function setLoyaltyGroupAction(raw: unknown): Promise<Outcome<object>> {
    const input = groupInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.customers.manage", scoped(input.data, async (user) => (await loyalty.setLoyaltyGroup(input.data, user), {})));
}
