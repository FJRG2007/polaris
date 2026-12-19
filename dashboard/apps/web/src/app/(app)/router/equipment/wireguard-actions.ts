"use server";

/**
 * What the WireGuard panel reads and changes on a RouterOS router. An
 * administrator's alone: an interface and its peers decide who may reach the
 * network from outside. The interface's private key never reaches this layer;
 * the config of a new device is returned once and kept nowhere.
 */

import { z } from "zod";
import { requireAdmin } from "@/lib/session";
import { recordAudit } from "@/lib/audit-service";
import { getTranslations } from "@/lib/i18n/request";
import * as service from "@/lib/router/equipment/service";
import * as wireguard from "@/lib/router/equipment/wireguard-service";
import type { WireguardInterface } from "@/lib/router/equipment/wireguard";

type Failure = { error: string; code?: service.EquipmentRefusalCode };
type Result<T = object> = Failure | ({ error?: undefined } & T);

const idSchema = z.object({ id: z.string().uuid() });

async function failed(error: unknown): Promise<Failure> {
    const t = await getTranslations("router");
    if (error instanceof z.ZodError) return { error: t("equipment.errors.invalid") };
    try {
        const refusal = service.refusalFrom(error);
        return { error: t(`equipment.errors.${refusal.code}`), code: refusal.code };
    } catch {
        console.error("polaris: a WireGuard action failed:", error);
        return { error: t("errors.generic") };
    }
}

async function audited(action: string, input: unknown, key: string): Promise<void> {
    const user = await requireAdmin();
    const fields = (input ?? {}) as Record<string, unknown>;
    await recordAudit({
        actorId: user.id,
        action,
        targetType: "network-equipment",
        targetId: String(fields.routerId ?? ""),
        metadata: { name: String(fields[key] ?? "") }
    });
}

export async function readWireguardAction(
    input: unknown
): Promise<Result<{ interfaces: WireguardInterface[] }>> {
    await requireAdmin();
    try {
        const { id } = idSchema.parse(input);
        return { interfaces: await wireguard.readInterfaces(id) };
    } catch (error) {
        return failed(error);
    }
}

export async function createWireguardInterfaceAction(input: unknown): Promise<Result> {
    await requireAdmin();
    try {
        await wireguard.createInterface(input);
        await audited("router.equipment.wireguard.create", input, "name");
        return {};
    } catch (error) {
        return failed(error);
    }
}

export async function removeWireguardInterfaceAction(input: unknown): Promise<Result> {
    await requireAdmin();
    try {
        await wireguard.removeInterface(input);
        await audited("router.equipment.wireguard.remove", input, "name");
        return {};
    } catch (error) {
        return failed(error);
    }
}

export async function addWireguardPeerAction(input: unknown): Promise<Result> {
    await requireAdmin();
    try {
        await wireguard.addPeer(input);
        await audited("router.equipment.wireguard.peer.add", input, "label");
        return {};
    } catch (error) {
        return failed(error);
    }
}

export async function removeWireguardPeerAction(input: unknown): Promise<Result> {
    await requireAdmin();
    try {
        await wireguard.removePeer(input);
        await audited("router.equipment.wireguard.peer.remove", input, "id");
        return {};
    } catch (error) {
        return failed(error);
    }
}

/** The config comes back once, with the device's private key, and is kept nowhere. */
export async function addWireguardDeviceAction(
    input: unknown
): Promise<Result<{ config: string; address: string }>> {
    await requireAdmin();
    try {
        const made = await wireguard.addRoadWarrior(input);
        await audited("router.equipment.wireguard.peer.add", input, "label");
        return made;
    } catch (error) {
        return failed(error);
    }
}
