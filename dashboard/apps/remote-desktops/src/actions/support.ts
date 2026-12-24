"use server";

/**
 * What remote support asks the server: issue a code, redeem one, get a fresh
 * ticket, end a session, and the instance switch. Every action needs
 * `remote-desktops.use`; giving help also needs `remote-desktops.help`, checked
 * inside (lib/support.ts). Every input is checked against its schema first.
 */

import { z } from "zod";
import * as support from "../lib/support";
import { outcome, RemoteRefusal, type Outcome } from "../lib/outcome";
import {
    createSupportCodeSchema,
    redeemSupportCodeSchema,
    supportSessionIdSchema,
    supportSwitchSchema,
    type IssuedSupportCode,
    type RedeemedSupportCode,
    type SupportTicket
} from "../model/support";

function parse<S extends z.ZodTypeAny>(schema: S, raw: unknown): z.output<S> {
    const parsed = schema.safeParse(raw);
    if (!parsed.success) throw new RemoteRefusal("errors.checkInput");
    return parsed.data;
}

export async function createSupportCodeAction(
    raw: unknown
): Promise<Outcome<{ code: IssuedSupportCode }>> {
    return outcome("remote-desktops.use", async (user) => ({
        code: await support.createSupportCode(user, parse(createSupportCodeSchema, raw))
    }));
}

export async function redeemSupportCodeAction(
    raw: unknown
): Promise<Outcome<{ session: RedeemedSupportCode }>> {
    return outcome("remote-desktops.use", async (user) => ({
        session: await support.redeemSupportCode(user, parse(redeemSupportCodeSchema, raw))
    }));
}

export async function rejoinSupportSessionAction(
    raw: unknown
): Promise<Outcome<{ ticket: SupportTicket }>> {
    return outcome("remote-desktops.use", (user) =>
        support.rejoinSupportSession(user, parse(supportSessionIdSchema, raw).id)
    );
}

export async function endSupportSessionAction(raw: unknown): Promise<Outcome<{ ended: true }>> {
    return outcome("remote-desktops.use", async (user) => {
        await support.endSupportSession(user, parse(supportSessionIdSchema, raw).id);
        return { ended: true as const };
    });
}

export async function supportSwitchAction(): Promise<Outcome<{ on: boolean }>> {
    return outcome("remote-desktops.use", async () => ({ on: await support.supportEnabled() }));
}

export async function setSupportSwitchAction(raw: unknown): Promise<Outcome<{ on: boolean }>> {
    return outcome("remote-desktops.manage", (user) =>
        support.setSupportEnabled(user, parse(supportSwitchSchema, raw).on)
    );
}
