"use server";

/** The administrator's choice of who may join a game by its link or code. */

import { host } from "@polaris/app-host";
import { guestPolicySchema, readGuestPolicy, writeGuestPolicy, type GuestPolicy } from "../lib/guest-policy";

async function canManage(): Promise<boolean> {
    const user = await host.session.requireUser().catch(() => null);
    return Boolean(user && (user.isAdmin || (await host.session.sessionCan(user, "settings.manage"))));
}

/** What it is, and whether this reader may change it. */
export async function loadGuestPolicyAction(): Promise<{ policy: GuestPolicy; canManage: boolean }> {
    return { policy: await readGuestPolicy(), canManage: await canManage() };
}

export async function saveGuestPolicyAction(input: unknown): Promise<{ ok: boolean; policy: GuestPolicy }> {
    const parsed = guestPolicySchema.safeParse(input);
    if (!parsed.success || !(await canManage())) return { ok: false, policy: await readGuestPolicy() };
    await writeGuestPolicy(parsed.data);
    return { ok: true, policy: parsed.data };
}
