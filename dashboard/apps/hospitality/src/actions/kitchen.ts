"use server";

/**
 * The pass and the station messages. Anyone on the floor (`hospitality.use`)
 * may run the pass and send a message; a linked device only when its role
 * includes the work (`model/device-roles`). Every input is validated first.
 */

import { ownVenue } from "../lib/audit";
import * as pass from "../lib/kitchen-pass";
import { resolveVenue } from "../lib/catalog";
import * as messages from "../lib/kitchen-messages";
import { HospitalityRefusal, invalid, outcome, type Outcome } from "../lib/outcome";
import { ackInput, messageInput, messagesInput, passScreenInput, serveInput } from "../model/kitchen-schemas";

/** The pass in one request: which venue, its checks at the stations, and the messages of the floor. */
export async function readPassScreenAction(raw: unknown): Promise<Outcome<{ venueId: string | null; tickets: pass.PassTicket[]; messages: messages.StationMessage[] }>> {
    const input = passScreenInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.use", async (user) => {
        const venue = await resolveVenue(user.device ? (user.venueId ?? null) : input.data.venueId);
        if (!venue) return { venueId: null, tickets: [], messages: [] };
        ownVenue(user, venue.id);
        const [tickets, said] = await Promise.all([pass.readPass(venue.id), messages.readMessages(venue.id, "floor")]);
        return { venueId: venue.id, tickets, messages: said };
    }, "pass");
}

export async function serveLinesAction(raw: unknown): Promise<Outcome<object>> {
    const input = serveInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.use", async (user) => (await pass.serveLines(input.data.lineIds, input.data.served, user), {}), "pass");
}

/** The messages of one place (the floor, a station), for a screen that has no other read to carry them. */
export async function readMessagesAction(raw: unknown): Promise<Outcome<{ venueId: string | null; messages: messages.StationMessage[] }>> {
    const input = messagesInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.use", async (user) => {
        const venue = await resolveVenue(user.device ? (user.venueId ?? null) : input.data.venueId);
        if (!venue) return { venueId: null, messages: [] };
        ownVenue(user, venue.id);
        return { venueId: venue.id, messages: await messages.readMessages(venue.id, input.data.at) };
    }, "messages");
}

export async function sendMessageAction(raw: unknown): Promise<Outcome<object>> {
    const input = messageInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.use", async (user) => {
        const venue = await resolveVenue(user.device ? (user.venueId ?? null) : input.data.venueId);
        if (!venue) throw new HospitalityRefusal("messages.gone");
        await messages.sendMessage(venue.id, input.data, user);
        return {};
    }, "messages");
}

export async function ackMessageAction(raw: unknown): Promise<Outcome<object>> {
    const input = ackInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.use", async (user) => (await messages.ackMessage(input.data.id, user), {}), "messages");
}
