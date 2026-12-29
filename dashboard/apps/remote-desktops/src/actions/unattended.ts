"use server";

/**
 * Unattended access's actions. An action that needs a fresh proof of identity
 * answers `stepUp: true`, which the screen's gate turns into the dialog and a
 * second try. Every input is checked against its schema first.
 */

import { z } from "zod";
import { remoteDesktopsT } from "../lib/i18n";
import * as unattended from "../lib/unattended";
import { outcome, RemoteRefusal, type Outcome } from "../lib/outcome";
import {
    approvePairingSchema,
    deviceIdSchema,
    pairingLookupSchema,
    updateDeviceSchema,
    type UnattendedConnection,
    type UnattendedDevice
} from "../model/unattended";

type Proved<T extends object> = Outcome<T> | { ok: false; error: string; stepUp: true };
type Session = Parameters<Parameters<typeof outcome>[1]>[0];

function parse<S extends z.ZodTypeAny>(schema: S, raw: unknown): z.output<S> {
    const parsed = schema.safeParse(raw);
    if (!parsed.success) throw new RemoteRefusal("errors.checkInput");
    return parsed.data;
}

async function proved<T extends object>(work: (user: Session) => Promise<T>): Promise<Proved<T>> {
    let needed = false;
    const answer = await outcome<T>("remote-desktops.use", async (user) => {
        try {
            return await work(user);
        } catch (caught) {
            if (!(caught instanceof unattended.StepUpNeeded)) throw caught;
            needed = true;
            throw new RemoteRefusal("unattended.errors.confirm");
        }
    });
    if (!needed) return answer;
    return {
        ok: false,
        stepUp: true,
        error: (await remoteDesktopsT())("unattended.errors.confirm")
    };
}

export async function listDevicesAction(): Promise<Outcome<{ devices: UnattendedDevice[] }>> {
    return outcome("remote-desktops.use", async (user) => ({
        devices: await unattended.listDevices(user)
    }));
}

export async function lookupPairingAction(
    raw: unknown
): Promise<Outcome<{ computer: { name: string; platform: string } }>> {
    return outcome("remote-desktops.use", async (user) => ({
        computer: await unattended.lookupPairing(user, parse(pairingLookupSchema, raw).code)
    }));
}

export async function approvePairingAction(raw: unknown): Promise<Proved<{ id: string }>> {
    return proved((user) => unattended.approvePairing(user, parse(approvePairingSchema, raw)));
}

export async function updateDeviceAction(raw: unknown): Promise<Proved<{ saved: true }>> {
    return proved(async (user) => {
        await unattended.updateDevice(user, parse(updateDeviceSchema, raw));
        return { saved: true as const };
    });
}

export async function revokeDeviceAction(raw: unknown): Promise<Outcome<{ revoked: true }>> {
    return outcome("remote-desktops.use", async (user) => {
        await unattended.revokeDevice(user, parse(deviceIdSchema, raw).id);
        return { revoked: true as const };
    });
}

export async function connectDeviceAction(
    raw: unknown
): Promise<Proved<{ connection: UnattendedConnection }>> {
    return proved(async (user) => ({
        connection: await unattended.connectDevice(user, parse(deviceIdSchema, raw).id)
    }));
}
