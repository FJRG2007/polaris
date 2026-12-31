"use server";

/**
 * "Send it to my devices" under a sign-in code. The device code is the waiting
 * screen's own secret, so nobody else can send its request anywhere.
 *
 * enigma:allow-unlimited-auth limited per address and per account in
 * `sendCodeToDevices`, identically whether or not the account exists.
 */

import { resolveSession } from "@/lib/session";
import { clientIp } from "@/lib/request-context";
import { signInCodeEmailField, signInDeviceCodeField } from "@polaris/core";
import { sendCodeToDevices, type SendCodeResult, type SendTarget } from "@/lib/device-code-notify";

async function send(deviceCode: unknown, target: SendTarget): Promise<SendCodeResult> {
    const code = signInDeviceCodeField.safeParse(deviceCode);
    if (!code.success) return { ok: false, reason: "expired" };
    return sendCodeToDevices({ deviceCode: code.data, target, ip: (await clientIp()) ?? null });
}

export async function sendCodeByEmailAction(deviceCode: unknown, email: unknown): Promise<SendCodeResult> {
    const parsed = signInCodeEmailField.safeParse(email);
    if (!parsed.success) return { ok: false, reason: "invalid" };
    return send(deviceCode, { email: parsed.data });
}

/** For a screen that already knows who is on it (the security-key step). */
export async function sendCodeToMyDevicesAction(deviceCode: unknown): Promise<SendCodeResult> {
    const session = await resolveSession();
    if (!session) return { ok: false, reason: "unavailable" };
    return send(deviceCode, { userId: session.id });
}
