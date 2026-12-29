"use server";

/**
 * What the RouterOS DNS, IP Cloud, UPnP and Connections panels ask for and change.
 * An administrator's alone, like the rest of the Router app: these decide what
 * every device on the network can resolve, open and reach.
 */

import { z } from "zod";
import { requireAdmin } from "@/lib/session";
import { recordAudit } from "@/lib/audit-service";
import { getTranslations } from "@/lib/i18n/request";
import { refusalFrom } from "@/lib/router/equipment/service";
import { editSettings } from "@/lib/dns-blocker/service";
import * as ip from "@/lib/router/equipment/ros-ip-service";
import type { CachePage } from "@/lib/router/equipment/ros-dns";
import type { ConnectionPage } from "@/lib/router/equipment/ros-internet";

type Result<T = object> = { error: string } | ({ error?: undefined } & T);

const routerSchema = z.object({ routerId: z.string().uuid() });
const entrySchema = z.object({ id: z.string().regex(/^\*[0-9A-F]+$/) });

async function failed(error: unknown): Promise<{ error: string }> {
    const t = await getTranslations("router");
    if (error instanceof z.ZodError) return { error: t("ipServices.errors.invalid") };
    if (error instanceof ip.IpRefusal) return { error: t(`ipServices.errors.${error.code}`) };
    try {
        const refusal = refusalFrom(error);
        return { error: t(`equipment.errors.${refusal.code}`) };
    } catch {
        console.error("polaris: a router DNS, UPnP or connections action failed:", error);
        return { error: t("errors.generic") };
    }
}

/** Runs a change, keeps the trail of who made it, and says what went wrong in words. */
async function change(
    action: string,
    routerId: unknown,
    run: () => Promise<void>
): Promise<Result> {
    const user = await requireAdmin();
    try {
        await run();
        await recordAudit({
            actorId: user.id,
            action,
            targetType: "network-equipment",
            targetId: routerSchema.shape.routerId.parse(routerId)
        });
        return {};
    } catch (error) {
        return failed(error);
    }
}

const idOf = (input: unknown) => (input as { routerId?: unknown } | null)?.routerId;

export async function readDnsAction(input: unknown): Promise<Result<{ view: ip.DnsView }>> {
    await requireAdmin();
    try {
        return { view: await ip.readDns(routerSchema.parse(input).routerId) };
    } catch (error) {
        return failed(error);
    }
}

export async function saveDnsSettingsAction(input: unknown): Promise<Result> {
    return change("router.equipment.dns", idOf(input), () => ip.saveDnsSettings(input));
}

/** `id` null adds an entry; otherwise it changes the one it names. */
export async function saveStaticEntryAction(input: unknown, id: string | null): Promise<Result> {
    return change("router.equipment.dns-entry", idOf(input), () =>
        ip.saveStaticEntry(input, id === null ? null : entrySchema.parse({ id }).id)
    );
}

export async function removeStaticEntryAction(input: unknown): Promise<Result> {
    return change("router.equipment.dns-entry", idOf(input), () => {
        const parsed = routerSchema.merge(entrySchema).parse(input);
        return ip.removeStaticEntry(parsed.routerId, parsed.id);
    });
}

export async function installAuthoritiesAction(input: unknown): Promise<Result> {
    return change("router.equipment.dns-authorities", idOf(input), () =>
        ip.installAuthorities(routerSchema.parse(input).routerId)
    );
}

export async function readDnsCacheAction(input: unknown): Promise<Result<{ cache: CachePage }>> {
    await requireAdmin();
    try {
        return { cache: await ip.readDnsCache(input) };
    } catch (error) {
        return failed(error);
    }
}

export async function flushDnsCacheAction(input: unknown): Promise<Result> {
    return change("router.equipment.dns-flush", idOf(input), () =>
        ip.flushDnsCache(routerSchema.parse(input).routerId)
    );
}

export async function forceDnsAction(input: unknown): Promise<Result> {
    const user = await requireAdmin();
    return change("router.equipment.dns-force", idOf(input), async () => {
        // Taking a network off the filter by hand is a choice Polaris keeps: the
        // automatic send would otherwise put it back.
        if (!(await ip.setForceDns(input))) return;
        await editSettings((current) => ({ ...current, keepNetworkDns: true }), user.id).catch(
            (error: unknown) =>
                console.error("polaris: the choice to leave network DNS was not saved:", error)
        );
    });
}

export async function readInternetAction(
    input: unknown
): Promise<Result<{ view: ip.InternetView }>> {
    await requireAdmin();
    try {
        return { view: await ip.readInternet(routerSchema.parse(input).routerId) };
    } catch (error) {
        return failed(error);
    }
}

export async function setCloudAction(input: unknown): Promise<Result> {
    return change("router.equipment.cloud", idOf(input), () => ip.setCloud(input));
}

export async function setUpnpAction(input: unknown): Promise<Result> {
    return change("router.equipment.upnp", idOf(input), () => ip.setUpnp(input));
}

export async function readConnectionsAction(
    input: unknown
): Promise<Result<{ page: ConnectionPage }>> {
    await requireAdmin();
    try {
        return { page: await ip.readConnections(input) };
    } catch (error) {
        return failed(error);
    }
}

export async function killConnectionAction(input: unknown): Promise<Result> {
    return change("router.equipment.connection-kill", idOf(input), () => ip.killConnection(input));
}
