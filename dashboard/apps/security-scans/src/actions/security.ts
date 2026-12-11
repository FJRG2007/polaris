"use server";

/**
 * Security scans' actions. Every one checks the session first and its input
 * against a schema, and answers a message key rather than throwing at the
 * screen: what reaches the browser never names a host path or a daemon error.
 */

import { host } from "@polaris/app-host";
import * as schemas from "../model/schemas";
import { ScanFailure } from "../lib/runner";
import { requireSecurityUser } from "../lib/access";

export type Result<T> =
    { readonly ok: true; readonly data: T } | { readonly ok: false; readonly error: string };

async function run<T>(work: () => Promise<T>): Promise<Result<T>> {
    try {
        return { ok: true, data: await work() };
    } catch (caught) {
        if (caught instanceof ScanFailure) return { ok: false, error: caught.code };
        console.error("polaris: security scans action:", caught);
        return { ok: false, error: "failed" };
    }
}

const service = () => import("../lib/service");

/** A page of the servers scans run on, or the ones named by id. */
export async function serversAction(input: unknown) {
    await requireSecurityUser();
    const parsed = schemas.serverOptionsInput.safeParse(input ?? {});
    if (!parsed.success) return { ok: false, error: "invalid" } as const;
    return run(async () => (await service()).listServers(parsed.data));
}

/** The same page in the shape a paged picker reads. */
export async function serverOptionsAction(input: unknown) {
    const result = await serversAction(input);
    return result.ok ? result.data : { error: "failed" };
}

export async function overviewAction(input: unknown) {
    await requireSecurityUser();
    const parsed = schemas.targetInput.safeParse(input);
    if (!parsed.success) return { ok: false, error: "invalid" } as const;
    return run(async () => (await service()).serverOverview(parsed.data.targetId));
}

export async function findingsAction(input: unknown) {
    await requireSecurityUser();
    const parsed = schemas.scanInput.safeParse(input);
    if (!parsed.success) return { ok: false, error: "invalid" } as const;
    return run(async () => (await service()).scanFindings(parsed.data.scanId));
}

export async function scanMalwareAction(input: unknown) {
    const user = await requireSecurityUser();
    const parsed = schemas.malwareInput.safeParse(input);
    if (!parsed.success) return { ok: false, error: "invalid" } as const;
    return run(async () =>
        (await service()).queueMalware(parsed.data.targetId, parsed.data.volumes, user.id)
    );
}

export async function scanFilesAction(input: unknown) {
    const user = await requireSecurityUser();
    const parsed = schemas.filesInput.safeParse(input);
    if (!parsed.success) return { ok: false, error: "invalid" } as const;
    const { targetId, volumeId, subpath, mode } = parsed.data;
    return run(async () =>
        (await service()).queueFiles(targetId, volumeId, subpath, mode, user.id)
    );
}

export async function auditAction(input: unknown) {
    const user = await requireSecurityUser();
    const parsed = schemas.targetInput.safeParse(input);
    if (!parsed.success) return { ok: false, error: "invalid" } as const;
    return run(async () =>
        (await service()).enqueue(parsed.data.targetId, "audit", "host", {}, user.id)
    );
}

/** Check the server's own installed packages for known vulnerabilities. */
export async function packagesAction(input: unknown) {
    const user = await requireSecurityUser();
    const parsed = schemas.targetInput.safeParse(input);
    if (!parsed.success) return { ok: false, error: "invalid" } as const;
    return run(async () => (await service()).queuePackages(parsed.data.targetId, user.id));
}

/** Apply the security updates a host package scan found, now. */
export async function fixPackagesAction(input: unknown) {
    await requireSecurityUser();
    const parsed = schemas.scanInput.safeParse(input);
    if (!parsed.success) return { ok: false, error: "invalid" } as const;
    return run(async () => {
        const fix = await (await service()).fixPackages(parsed.data.scanId);
        if (fix === "unsupported") throw new ScanFailure("fixUnsupported");
        if (fix !== "done") throw new ScanFailure("fixFailed");
        return fix;
    });
}

export async function scanImageAction(input: unknown) {
    const user = await requireSecurityUser();
    const parsed = schemas.imageInput.safeParse(input);
    if (!parsed.success) return { ok: false, error: "invalid" } as const;
    return run(async () =>
        (await service()).queueImage(parsed.data.targetId, parsed.data.applicationId, user.id)
    );
}

export async function serverImagesAction(input: unknown) {
    await requireSecurityUser();
    const parsed = schemas.targetInput.safeParse(input);
    if (!parsed.success) return { ok: false, error: "invalid" } as const;
    return run(async () => {
        const found = await (await service()).serverImages(parsed.data.targetId);
        const allowed = new Set(
            await host.sidecarSwitch
                .turnOffAllowed(found.images.flatMap((image) => image.sidecars))
                .catch(() => [])
        );
        return {
            ...found,
            images: found.images.map((image) => ({
                ...image,
                sidecars: image.sidecars.map((sidecar) => ({
                    ...sidecar,
                    canTurnOff: allowed.has(sidecar.project)
                }))
            }))
        };
    });
}

/** Turn off the Polaris feature that started a sidecar, through that feature's
 *  own switch - which checks, again, that the caller may. */
export async function turnOffSidecarAction(input: unknown) {
    await requireSecurityUser();
    const parsed = schemas.sidecarInput.safeParse(input);
    if (!parsed.success) return { ok: false, error: "invalid" } as const;
    const result = await host.sidecarSwitch
        .turnOffSidecar(parsed.data.feature, parsed.data.project)
        .catch(() => ({ ok: false }));
    return result.ok
        ? ({ ok: true, data: null } as const)
        : ({ ok: false, error: "sidecarRefused" } as const);
}

export async function scanServerImageAction(input: unknown) {
    const user = await requireSecurityUser();
    const parsed = schemas.serverImageInput.safeParse(input);
    if (!parsed.success) return { ok: false, error: "invalid" } as const;
    return run(async () =>
        (await service()).queueServerImage(parsed.data.targetId, parsed.data.imageId, user.id)
    );
}

export async function quarantineAction(input: unknown) {
    await requireSecurityUser();
    const parsed = schemas.findingInput.safeParse(input);
    if (!parsed.success) return { ok: false, error: "invalid" } as const;
    return run(async () => (await service()).quarantineFinding(parsed.data.findingId));
}

export async function settleQuarantineAction(input: unknown) {
    await requireSecurityUser();
    const parsed = schemas.quarantineInput.safeParse(input);
    if (!parsed.success) return { ok: false, error: "invalid" } as const;
    return run(async () =>
        (await service()).settleQuarantine(parsed.data.quarantineId, parsed.data.op)
    );
}

export async function updatesAction(input: unknown) {
    await requireSecurityUser();
    const parsed = schemas.updatesInput.safeParse(input);
    if (!parsed.success) return { ok: false, error: "invalid" } as const;
    return run(async () =>
        (await service()).automaticUpdates(parsed.data.targetId, parsed.data.enabled)
    );
}

export async function updatesStatusAction(input: unknown) {
    await requireSecurityUser();
    const parsed = schemas.targetInput.safeParse(input);
    if (!parsed.success) return { ok: false, error: "invalid" } as const;
    return run(async () => (await service()).automaticUpdates(parsed.data.targetId));
}

export async function restartAction(input: unknown) {
    await requireSecurityUser();
    const parsed = schemas.restartInput.safeParse(input);
    if (!parsed.success) return { ok: false, error: "invalid" } as const;
    return run(async () =>
        (await service()).scheduleRestart(
            parsed.data.targetId,
            parsed.data.schedule,
            parsed.data.now === true
        )
    );
}

export async function packageVersionsAction(input: unknown) {
    await requireSecurityUser();
    const parsed = schemas.packageInput.safeParse(input);
    if (!parsed.success) return { ok: false, error: "invalid" } as const;
    return run(async () =>
        (await service()).packageVersions(parsed.data.targetId, parsed.data.package)
    );
}

export async function holdPackageAction(input: unknown) {
    await requireSecurityUser();
    const parsed = schemas.holdInput.safeParse(input);
    if (!parsed.success) return { ok: false, error: "invalid" } as const;
    return run(async () =>
        (await service()).holdPackage(parsed.data.targetId, parsed.data.package, parsed.data.hold)
    );
}

export async function rollbackPackageAction(input: unknown) {
    await requireSecurityUser();
    const parsed = schemas.rollbackInput.safeParse(input);
    if (!parsed.success) return { ok: false, error: "invalid" } as const;
    return run(async () =>
        (await service()).rollbackPackage(
            parsed.data.targetId,
            parsed.data.package,
            parsed.data.version
        )
    );
}

const firewall = () => import("../lib/firewall-service");

/** The server's firewall, and what turning it on would leave open and close. */
export async function firewallAction(input: unknown) {
    await requireSecurityUser();
    const parsed = schemas.firewallInput.safeParse(input);
    if (!parsed.success) return { ok: false, error: "invalid" } as const;
    return run(async () => (await firewall()).readFirewall(parsed.data.targetId));
}

/** Turn it on (or bring it in step), keeping open the ports the person chose. */
export async function applyFirewallAction(input: unknown) {
    await requireSecurityUser();
    const parsed = schemas.firewallApplyInput.safeParse(input);
    if (!parsed.success) return { ok: false, error: "invalid" } as const;
    return run(async () =>
        (await firewall()).applyFirewall(parsed.data.targetId, parsed.data.keep)
    );
}

export async function firewallOffAction(input: unknown) {
    await requireSecurityUser();
    const parsed = schemas.firewallInput.safeParse(input);
    if (!parsed.success) return { ok: false, error: "invalid" } as const;
    return run(async () => (await firewall()).firewallOff(parsed.data.targetId));
}

/** The provider firewall in front of the server: kept in step, or the rules to add there. */
export async function providerFirewallAction(input: unknown) {
    await requireSecurityUser();
    const parsed = schemas.firewallInput.safeParse(input);
    if (!parsed.success) return { ok: false, error: "invalid" } as const;
    return run(async () => (await firewall()).providerFirewall(parsed.data.targetId));
}

/** Try the provider firewall again now. */
export async function retryProviderFirewallAction(input: unknown) {
    await requireSecurityUser();
    const parsed = schemas.firewallInput.safeParse(input);
    if (!parsed.success) return { ok: false, error: "invalid" } as const;
    return run(async () => (await firewall()).retryProviderFirewall(parsed.data.targetId));
}

export async function scheduleAction(input: unknown) {
    await requireSecurityUser();
    const parsed = schemas.scheduleInput.safeParse(input);
    if (!parsed.success) return { ok: false, error: "invalid" } as const;
    return run(async () =>
        (await service()).setSchedule(parsed.data.targetId, parsed.data.everyHours)
    );
}

export async function focusAction(input: unknown) {
    await requireSecurityUser();
    const parsed = schemas.focusInput.safeParse(input);
    if (!parsed.success) return { ok: false, error: "invalid" } as const;
    return run(async () => (await service()).focusScan(parsed.data.scanId));
}

const ssh = () => import("../lib/ssh-service");

/** The server's SSH sign-in, and who turning passwords off would shut out. */
export async function sshAction(input: unknown) {
    await requireSecurityUser();
    const parsed = schemas.sshInput.safeParse(input);
    if (!parsed.success) return { ok: false, error: "invalid" } as const;
    return run(async () => (await ssh()).readSsh(parsed.data.targetId));
}

/** Turn password sign-in off; kept only once a fresh key login confirms it. */
export async function applySshAction(input: unknown) {
    await requireSecurityUser();
    const parsed = schemas.sshInput.safeParse(input);
    if (!parsed.success) return { ok: false, error: "invalid" } as const;
    return run(async () => (await ssh()).applySsh(parsed.data.targetId));
}

export async function sshOffAction(input: unknown) {
    await requireSecurityUser();
    const parsed = schemas.sshInput.safeParse(input);
    if (!parsed.success) return { ok: false, error: "invalid" } as const;
    return run(async () => (await ssh()).sshOff(parsed.data.targetId));
}
