/**
 * The sign-in tickets for a server's other addresses, kept across a restart.
 *
 * The dashboard page hands the app one single-use ticket per other address of its
 * Polaris while the usual address answers (`keepHandoffTickets`); a window that
 * moves to a proven address redeems it and arrives signed in. Held only in memory,
 * they were gone by the time an app opened after the server changed address found
 * the usual one dead, and every window then landed on the sign-in page of the
 * address it moved to. A ticket is origin-bound, session-bound, single-use and
 * expires on its own, so keeping it is no more than the cookie that session already
 * has on this machine; like the API key it is encrypted with `safeStorage`, and
 * where that cannot be done it is not kept at all.
 */

import { join } from "node:path";
import { app, safeStorage } from "electron";
import { canKeepApiKey } from "./api-key-store";
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { readHandoffTickets, type HandoffTickets } from "./window-failover";

function file(): string {
    return join(app.getPath("userData"), "handoff-tickets.bin");
}

/** The tickets still in date, for one server, out of what the file said. Pure. */
export function ticketsInDate(text: string, server: string, now: number = Date.now()): HandoffTickets | null {
    let raw: unknown;
    try {
        raw = JSON.parse(text);
    } catch {
        return null;
    }
    const held = (raw as { server?: unknown; tickets?: unknown } | null) ?? {};
    if (held.server !== server) return null;
    const tickets = readHandoffTickets(JSON.stringify({ tickets: held.tickets }));
    if (!tickets) return null;
    const live = Object.fromEntries(Object.entries(tickets).filter(([, one]) => one.expiresAt > now));
    return Object.keys(live).length > 0 ? live : null;
}

/** What was kept for this server, or null. Never throws. */
export function loadHandoffTickets(server: string): HandoffTickets | null {
    if (!canKeepApiKey()) return null;
    try {
        return ticketsInDate(safeStorage.decryptString(readFileSync(file())), server);
    } catch {
        return null;
    }
}

/** Keep the tickets the page just gave, replacing what was kept. */
export function keepHandoffTickets(server: string, tickets: HandoffTickets): void {
    if (!canKeepApiKey()) return;
    try {
        if (Object.keys(tickets).length === 0) {
            rmSync(file(), { force: true });
            return;
        }
        const temp = `${file()}.${process.pid}.tmp`;
        writeFileSync(temp, safeStorage.encryptString(JSON.stringify({ server, tickets })), { mode: 0o600 });
        renameSync(temp, file());
    } catch {
        // Not kept: the move then lands on the sign-in page, as it did.
    }
}

/** Forget what was kept, for a server removed. A sign-out needs nothing here: a
 *  ticket is bound to the session it was made for, which then no longer exists. */
export function forgetHandoffTickets(): void {
    try {
        rmSync(file(), { force: true });
    } catch {
        // Nothing kept.
    }
}
