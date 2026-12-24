"use server";

/**
 * The connect-time options a person keeps for a computer. Both need
 * `remote-desktops.use` and the right to connect to that computer.
 */

import { z } from "zod";
import * as stored from "../lib/session-options";
import { sessionOptionsSchema } from "../model/session-options";
import { outcome, RemoteRefusal, type Outcome } from "../lib/outcome";

const loadInput = z.object({ computerId: z.string().uuid() });
const saveInput = z.object({ computerId: z.string().uuid(), scope: z.enum(["computer", "default"]), options: sessionOptionsSchema });

function parse<S extends z.ZodTypeAny>(schema: S, raw: unknown): z.output<S> {
    const parsed = schema.safeParse(raw);
    if (!parsed.success) throw new RemoteRefusal("errors.checkInput");
    return parsed.data;
}

export async function loadSessionOptionsAction(raw: unknown): Promise<Outcome<stored.StoredSessionOptions>> {
    return outcome("remote-desktops.use", (user) => stored.loadSessionOptions(user, parse(loadInput, raw).computerId));
}

export async function saveSessionOptionsAction(raw: unknown): Promise<Outcome<stored.StoredSessionOptions>> {
    return outcome("remote-desktops.use", (user) => stored.saveSessionOptions(user, parse(saveInput, raw)));
}
