"use server";

/**
 * What the network equipment screen asks for and changes. An administrator's
 * alone, like the rest of the Router app: the router decides what every device
 * on the network can reach.
 */

import { detectedStarlinkPorts } from "@/lib/router/starlink/detect";
import { forgetSends, sendDevicesToFilter } from "@/lib/dns-blocker/auto-send";
import type { Outage } from "@/lib/router/alerts/rules";
import { recentOutages } from "@/lib/router/alerts/line-store";
import { labelDishOutages } from "@/lib/router/starlink/service";
import { starlinkPorts, type DishOutageLabel } from "@/lib/router/starlink/rules";
import { z } from "zod";
import { requireAdmin } from "@/lib/session";
import { recordAudit } from "@/lib/audit-service";
import { getTranslations } from "@/lib/i18n/request";
import * as service from "@/lib/router/equipment/service";
import * as networks from "@/lib/router/equipment/network-service";
import * as controller from "@/lib/router/equipment/controller-service";
import * as native from "@/lib/router/equipment/inform/service";
import { normalizeAddressInput } from "@/lib/router/equipment/inform/adopt-input";
import type { WanPlan } from "@/lib/router/equipment/wan";
import type { EquipmentSummary } from "@/lib/router/equipment/schema";
import { readJoinChoices, reportApplyFailure, setJoinChoice } from "@/lib/router/alerts/service";
import * as discovery from "@/lib/router/discovery/service";
import { placeNewRouter } from "@/lib/router/sites-service";
import { equipmentRef } from "@/lib/router/sites";
import { starlinkView, type StarlinkView } from "@/lib/router/starlink/service";

type Result<T = object> =
    { error: string; code?: service.EquipmentRefusalCode } | ({ error?: undefined } & T);

const idSchema = z.object({ id: z.string().uuid() });

async function failed(
    error: unknown
): Promise<{ error: string; code?: service.EquipmentRefusalCode }> {
    const t = await getTranslations("router");
    if (error instanceof z.ZodError) return { error: t("equipment.errors.invalid") };
    try {
        const refusal = service.refusalFrom(error);
        return { error: t(`equipment.errors.${refusal.code}`), code: refusal.code };
    } catch {
        console.error("polaris: a network equipment action failed:", error);
        return { error: t("errors.generic") };
    }
}

/** A router's refusal of a change, told to the people who run it as well as shown here. */
async function refused(error: unknown, routerId: unknown): Promise<void> {
    const id = z.string().uuid().safeParse(routerId);
    if (!id.success) return;
    try {
        await reportApplyFailure(id.data, service.refusalFrom(error).code);
    } catch {
        // Not a refusal from a router: nothing to announce.
    }
}

export async function listEquipmentAction(): Promise<Result<{ items: EquipmentSummary[] }>> {
    await requireAdmin();
    try {
        return { items: await service.listEquipment() };
    } catch (error) {
        return failed(error);
    }
}

export async function probeEquipmentAction(
    input: unknown
): Promise<Result<{ fingerprint: string; port: number }>> {
    await requireAdmin();
    try {
        return await service.probeCertificate(input);
    } catch (error) {
        return failed(error);
    }
}

/** The site the screen had chosen, read apart from the equipment so neither schema bends. */
const placeSchema = z.object({ siteId: z.string().uuid().nullable().optional() });

export async function addEquipmentAction(
    input: unknown
): Promise<Result<{ item: EquipmentSummary }>> {
    const user = await requireAdmin();
    try {
        const item = await service.addEquipment(input);
        const place = placeSchema.safeParse(input);
        const t = await getTranslations("router");
        await placeNewRouter(
            user.id,
            t("sites.home"),
            equipmentRef(item.id),
            place.success ? (place.data.siteId ?? null) : null
        );
        await recordAudit({
            actorId: user.id,
            action: "router.equipment.add",
            targetType: "network-equipment",
            targetId: item.id
        });
        return { item };
    } catch (error) {
        return failed(error);
    }
}

const discoverSchema = z.object({ fresh: z.boolean().default(false) });

/** UniFi devices, controllers and the router on this server's network: nothing to type. */
export async function discoverNetworkAction(
    input: unknown
): Promise<Result<{ result: discovery.DiscoveryResult }>> {
    await requireAdmin();
    try {
        const { fresh } = discoverSchema.parse(input ?? {});
        return { result: await discovery.discoverShared(fresh) };
    } catch (error) {
        return failed(error);
    }
}

/** The router this server reaches the internet through, read without a search. */
export async function hostGatewayAction(): Promise<Result<{ gateway: string | null }>> {
    await requireAdmin();
    try {
        return { gateway: await discovery.hostGateway() };
    } catch (error) {
        return failed(error);
    }
}

export async function removeEquipmentAction(input: unknown): Promise<Result> {
    const user = await requireAdmin();
    try {
        const { id } = idSchema.parse(input);
        await controller.removeAnyEquipment(id);
        await recordAudit({
            actorId: user.id,
            action: "router.equipment.remove",
            targetType: "network-equipment",
            targetId: id
        });
        return {};
    } catch (error) {
        return failed(error);
    }
}

export async function readNetworkPlanAction(
    input: unknown
): Promise<Result<networks.NetworkPlanView>> {
    await requireAdmin();
    try {
        const { id } = idSchema.parse(input);
        return await networks.readNetworkPlan(id);
    } catch (error) {
        return failed(error);
    }
}

export async function listApGroupsAction(): Promise<
    Result<{ groups: networks.ApGroup[]; missed: boolean }>
> {
    await requireAdmin();
    try {
        return await networks.listApGroups();
    } catch (error) {
        return failed(error);
    }
}

export async function applyNetworkPlanAction(
    input: unknown
): Promise<Result<{ result: networks.ApplyResult }>> {
    const user = await requireAdmin();
    try {
        const result = await networks.applyNetworkPlan(input);
        const { routerId } = networks.applyInputSchema.parse(input);
        await recordAudit({
            actorId: user.id,
            action: "router.equipment.networks",
            targetType: "network-equipment",
            targetId: routerId
        });
        // A network added here goes to the filter too. Not awaited: the apply is done.
        void forgetSends(routerId)
            .then(() => sendDevicesToFilter())
            .catch((error: unknown) =>
                console.error("polaris: a new network was not sent to the filter:", error)
            );
        return { result };
    } catch (error) {
        await refused(error, (input as { routerId?: unknown } | null)?.routerId);
        return failed(error);
    }
}

export async function guessServerPortAction(
    routerId: string
): Promise<Result<{ guess: Awaited<ReturnType<typeof networks.guessServerPort>> }>> {
    await requireAdmin();
    try {
        return { guess: await networks.guessServerPort(z.string().uuid().parse(routerId)) };
    } catch (error) {
        return failed(error);
    }
}

export async function guessTrunkPortsAction(
    routerId: string
): Promise<Result<{ ports: string[] }>> {
    await requireAdmin();
    try {
        return { ports: await networks.guessTrunkPorts(z.string().uuid().parse(routerId)) };
    } catch (error) {
        return failed(error);
    }
}

/** The Starlink dish, from what Polaris last read off it; null where there is none. */
export async function readStarlinkAction(): Promise<Result<{ starlink: StarlinkView | null }>> {
    await requireAdmin();
    try {
        return { starlink: await starlinkView() };
    } catch (error) {
        return failed(error);
    }
}

/** The outages of the lines through a Starlink dish, beside what it recorded. */
async function withDish(
    ports: ReadonlySet<string>,
    outages: Outage[]
): Promise<(Outage & { dish?: DishOutageLabel })[]> {
    const through = outages.filter((one) => ports.has(one.line));
    // A dish that cannot be read leaves the outages as they were.
    const labels = await labelDishOutages(through).catch(() => []);
    const found = new Map(through.map((one, index) => [one, labels[index]]));
    return outages.map((one) => {
        const dish = found.get(one);
        return dish ? { ...one, dish } : one;
    });
}

export async function readWanPlanAction(
    input: unknown
): Promise<Result<{ wan: WanPlan; pppoeKept: string[]; starlink: string[]; outages: (Outage & { dish?: DishOutageLabel })[] }>> {
    await requireAdmin();
    try {
        const { id } = idSchema.parse(input);
        const view = await networks.readWanView(id);
        const outages = await recentOutages(id);
        const ports = starlinkPorts(
            view.wan.lines.map((line) => ({
                port: line.interface,
                name: line.name,
                address: line.gateway
            })),
            await detectedStarlinkPorts(id)
        );
        return { ...view, starlink: [...ports], outages: await withDish(ports, outages) };
    } catch (error) {
        return failed(error);
    }
}

export async function applyWanPlanAction(input: unknown): Promise<Result> {
    const user = await requireAdmin();
    try {
        await networks.applyWanPlan(input);
        await recordAudit({
            actorId: user.id,
            action: "router.equipment.wan",
            targetType: "network-equipment",
            targetId: networks.applyWanSchema.parse(input).routerId
        });
        return {};
    } catch (error) {
        await refused(error, (input as { routerId?: unknown } | null)?.routerId);
        return failed(error);
    }
}

export async function controllerViewAction(): Promise<Result<{ view: controller.ControllerView }>> {
    await requireAdmin();
    try {
        return { view: await controller.controllerView() };
    } catch (error) {
        return failed(error);
    }
}

export async function startControllerAction(): Promise<
    Result<{ view: controller.ControllerView }>
> {
    const user = await requireAdmin();
    try {
        await controller.startController();
        await recordAudit({
            actorId: user.id,
            action: "router.equipment.controller.start",
            targetType: "network-equipment",
            targetId: "unifi-controller"
        });
        return { view: await controller.controllerView() };
    } catch (error) {
        return failed(error);
    }
}

export async function stopControllerAction(): Promise<Result> {
    const user = await requireAdmin();
    try {
        await controller.stopController();
        await recordAudit({
            actorId: user.id,
            action: "router.equipment.controller.stop",
            targetType: "network-equipment",
            targetId: "unifi-controller"
        });
        return {};
    } catch (error) {
        return failed(error);
    }
}

export async function revealControllerPasswordAction(): Promise<
    Result<{ username: string; password: string }>
> {
    const user = await requireAdmin();
    try {
        const found = await controller.controllerPassword();
        if (!found) return failed(new service.EquipmentRefusal("missing"));
        await recordAudit({
            actorId: user.id,
            action: "router.equipment.controller.reveal",
            targetType: "network-equipment",
            targetId: "unifi-controller"
        });
        return found;
    } catch (error) {
        return failed(error);
    }
}

export async function nativeViewAction(): Promise<Result<{ view: native.NativeView }>> {
    await requireAdmin();
    try {
        return { view: await native.nativeView() };
    } catch (error) {
        return failed(error);
    }
}

export async function checkInformAction(): Promise<Result<{ check: native.InformCheck }>> {
    await requireAdmin();
    try {
        return { check: await native.checkInformRoute() };
    } catch (error) {
        return failed(error);
    }
}

export async function adoptWaitingAction(input: unknown): Promise<Result> {
    const user = await requireAdmin();
    try {
        await native.adoptWaiting(input);
        await recordAudit({
            actorId: user.id,
            action: "router.equipment.ap.adopt",
            targetType: "network-equipment",
            targetId: native.macSchema.parse(input).mac
        });
        return {};
    } catch (error) {
        return failed(error);
    }
}

export async function adoptByAddressAction(input: unknown): Promise<Result> {
    const user = await requireAdmin();
    try {
        await native.adoptByAddress(input);
        await recordAudit({
            actorId: user.id,
            action: "router.equipment.ap.adopt",
            targetType: "network-equipment",
            targetId: normalizeAddressInput((input ?? {}) as object).address
        });
        return {};
    } catch (error) {
        return failed(error);
    }
}

export async function deviceCommandAction(input: unknown): Promise<Result> {
    const user = await requireAdmin();
    try {
        await native.queueCommand(input);
        const parsed = native.commandSchema.parse(input);
        await recordAudit({
            actorId: user.id,
            action: `router.equipment.ap.${parsed.command}`,
            targetType: "network-equipment",
            targetId: parsed.mac
        });
        return {};
    } catch (error) {
        return failed(error);
    }
}

const joinChoiceSchema = z.object({
    routerId: z.string().uuid(),
    networkId: z.string().trim().min(1).max(64),
    on: z.boolean()
});

export async function readJoinAlertsAction(
    input: unknown
): Promise<Result<{ choices: Record<string, boolean> }>> {
    await requireAdmin();
    try {
        const { id } = idSchema.parse(input);
        return { choices: await readJoinChoices(id) };
    } catch (error) {
        return failed(error);
    }
}

export async function setJoinAlertAction(input: unknown): Promise<Result> {
    await requireAdmin();
    try {
        const { routerId, networkId, on } = joinChoiceSchema.parse(input);
        await setJoinChoice(routerId, networkId, on);
        return {};
    } catch (error) {
        return failed(error);
    }
}
