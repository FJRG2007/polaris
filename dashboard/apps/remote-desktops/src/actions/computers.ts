"use server";

/**
 * What the Remote desktops screens ask the server. Every action validates its
 * input before any work and answers for the caller: the list and connecting
 * need `remote-desktops.use` (and, for one computer, a share or the manage
 * permission); everything else needs `remote-desktops.manage`.
 */

import { z } from "zod";
import * as computers from "../lib/computers";
import { outcome, RemoteRefusal, type Outcome } from "../lib/outcome";
import { computerSchema, normalizeComputer, type ComputerCard, type ComputerDraft, type ComputerSettings, type SessionRow, type SessionStart } from "../model/computers";

const idInput = z.object({ id: z.string().uuid() });
const cursorInput = z.object({ cursor: z.string().uuid().nullable().default(null) });

function parse<T>(schema: z.ZodType<T>, raw: unknown): T {
    const parsed = schema.safeParse(raw);
    if (!parsed.success) throw new RemoteRefusal("errors.checkInput");
    return parsed.data;
}

export async function listComputersAction(): Promise<Outcome<{ computers: ComputerCard[]; manager: boolean }>> {
    return outcome("remote-desktops.use", (user) => computers.listComputers(user));
}

export async function computerSettingsAction(raw: unknown): Promise<Outcome<{ computer: ComputerSettings }>> {
    return outcome("remote-desktops.manage", async () => ({ computer: await computers.computerSettings(parse(idInput, raw).id) }));
}

export async function saveComputerAction(raw: unknown): Promise<Outcome<{ computer: ComputerCard }>> {
    return outcome("remote-desktops.manage", async (user) => {
        if (!raw || typeof raw !== "object") throw new RemoteRefusal("errors.checkInput");
        const input = parse(computerSchema, normalizeComputer(raw as ComputerDraft));
        return { computer: await computers.saveComputer(user, input) };
    });
}

export async function removeComputerAction(raw: unknown): Promise<Outcome<{ removed: true }>> {
    return outcome("remote-desktops.manage", async (user) => {
        await computers.removeComputer(user, parse(idInput, raw).id);
        return { removed: true as const };
    });
}

export async function connectAction(raw: unknown): Promise<Outcome<{ session: SessionStart }>> {
    return outcome("remote-desktops.use", async (user) => ({ session: await computers.startSession(user, parse(idInput, raw).id) }));
}

export async function sessionFailedAction(raw: unknown): Promise<Outcome<{ settled: true }>> {
    return outcome("remote-desktops.use", async (user) => {
        await computers.settleSession(user, parse(idInput, raw).id, "failed");
        return { settled: true as const };
    });
}

export async function listSessionsAction(raw: unknown): Promise<Outcome<{ rows: SessionRow[]; next: string | null }>> {
    return outcome("remote-desktops.manage", async () => computers.listSessions(parse(cursorInput, raw ?? {}).cursor));
}
