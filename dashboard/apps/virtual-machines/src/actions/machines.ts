"use server";

/** Everything the Virtual machines screen asks of the server. Each input is
 *  validated here before anything reads it; each service call checks the
 *  caller's permission itself. */

import { z } from "zod";
import * as service from "../lib/service";
import { invalid, outcome, type Outcome } from "../lib/outcome";
import {
    commandSchema,
    connectServerSchema,
    connectTokenSchema,
    copySchema,
    movePlanSchema,
    moveSchema,
    createSchema,
    idleSchema,
    instanceRef,
    isoImportSchema,
    licenseSchema,
    operationsSchema,
    pathSchema,
    portCloseSchema,
    portShareSchema,
    powerSchema,
    resizeSchema,
    scheduleSchema,
    snapshotSchema,
    writeFileSchema
} from "../model/catalog";

const id = z.string().uuid();

export async function overviewAction(): Promise<Outcome<Awaited<ReturnType<typeof service.listConnections>>>> {
    return outcome(() => service.listConnections());
}

export async function serversAction(): Promise<Outcome<{ servers: Awaited<ReturnType<typeof service.listOwnServers>> }>> {
    return outcome(async () => ({ servers: await service.listOwnServers() }));
}

export async function connectTokenAction(input: unknown): Promise<Outcome<{ connection: service.ConnectionView }>> {
    const parsed = connectTokenSchema.safeParse(input);
    if (!parsed.success) return invalid();
    return outcome(async () => ({ connection: await service.connectWithToken(parsed.data.name, parsed.data.token) }));
}

export async function connectServerAction(input: unknown): Promise<Outcome<{ connection: service.ConnectionView }>> {
    const parsed = connectServerSchema.safeParse(input);
    if (!parsed.success) return invalid();
    return outcome(async () => ({ connection: await service.connectServer(parsed.data.name, parsed.data.hostId, parsed.data.install) }));
}

export async function updateIncusAction(connectionId: unknown): Promise<Outcome<object>> {
    const parsed = id.safeParse(connectionId);
    if (!parsed.success) return invalid();
    return outcome(async () => {
        await service.updateIncus(parsed.data);
        return {};
    });
}

export async function removeConnectionAction(connectionId: unknown): Promise<Outcome<object>> {
    const parsed = id.safeParse(connectionId);
    if (!parsed.success) return invalid();
    return outcome(async () => {
        await service.removeConnection(parsed.data);
        return {};
    });
}

export async function instancesAction(connectionId: unknown): Promise<Outcome<{ instances: Awaited<ReturnType<typeof service.listInstances>> }>> {
    const parsed = id.safeParse(connectionId);
    if (!parsed.success) return invalid();
    return outcome(async () => ({ instances: await service.listInstances(parsed.data) }));
}

export async function createAction(input: unknown): Promise<Outcome<object>> {
    const parsed = createSchema.safeParse(input);
    if (!parsed.success) return invalid();
    return outcome(async () => {
        await service.createInstance(parsed.data);
        return {};
    });
}

export async function powerAction(input: unknown): Promise<Outcome<object>> {
    const parsed = powerSchema.safeParse(input);
    if (!parsed.success) return invalid();
    return outcome(async () => {
        await service.power(parsed.data.connectionId, parsed.data.name, parsed.data.action, parsed.data.force);
        return {};
    });
}

export async function copyAction(input: unknown): Promise<Outcome<object>> {
    const parsed = copySchema.safeParse(input);
    if (!parsed.success) return invalid();
    return outcome(async () => {
        await service.copyInstance(parsed.data, parsed.data.to, parsed.data.snapshot);
        return {};
    });
}

export async function movePlanAction(input: unknown): Promise<Outcome<{ plan: Awaited<ReturnType<typeof service.planMove>> }>> {
    const parsed = movePlanSchema.safeParse(input);
    if (!parsed.success) return invalid();
    return outcome(async () => ({ plan: await service.planMove(parsed.data, parsed.data.toConnectionId) }));
}

export async function moveAction(input: unknown): Promise<Outcome<object>> {
    const parsed = moveSchema.safeParse(input);
    if (!parsed.success) return invalid();
    return outcome(async () => {
        await service.moveInstance(parsed.data, parsed.data.toConnectionId, parsed.data.mode);
        return {};
    });
}

export async function resizeAction(input: unknown): Promise<Outcome<object>> {
    const parsed = resizeSchema.safeParse(input);
    if (!parsed.success) return invalid();
    return outcome(async () => {
        await service.resizeInstance(parsed.data);
        return {};
    });
}

export async function idleAction(input: unknown): Promise<Outcome<object>> {
    const parsed = idleSchema.safeParse(input);
    if (!parsed.success) return invalid();
    return outcome(async () => {
        await service.setIdle(parsed.data, parsed.data.minutes);
        return {};
    });
}

export async function scheduleAction(input: unknown): Promise<Outcome<object>> {
    const parsed = scheduleSchema.safeParse(input);
    if (!parsed.success) return invalid();
    return outcome(async () => {
        await service.scheduleSnapshots(parsed.data);
        return {};
    });
}

export async function commandAction(input: unknown): Promise<Outcome<{ result: Awaited<ReturnType<typeof service.runCommand>> }>> {
    const parsed = commandSchema.safeParse(input);
    if (!parsed.success) return invalid();
    return outcome(async () => ({ result: await service.runCommand(parsed.data, parsed.data.command) }));
}

/** A directory's names, or a file's bytes in base64. */
export async function readPathAction(input: unknown): Promise<Outcome<{ entries: string[] | null; content: string | null }>> {
    const parsed = pathSchema.safeParse(input);
    if (!parsed.success) return invalid();
    return outcome(async () => {
        const found = await service.readPath(parsed.data, parsed.data.path);
        return found.kind === "directory" ? { entries: [...found.entries], content: null } : { entries: null, content: Buffer.from(found.content).toString("base64") };
    });
}

export async function writeFileAction(input: unknown): Promise<Outcome<object>> {
    const parsed = writeFileSchema.safeParse(input);
    if (!parsed.success) return invalid();
    return outcome(async () => {
        await service.writeFile(parsed.data, parsed.data.path, Buffer.from(parsed.data.content, "base64"));
        return {};
    });
}

export async function deleteFileAction(input: unknown): Promise<Outcome<object>> {
    const parsed = pathSchema.safeParse(input);
    if (!parsed.success) return invalid();
    return outcome(async () => {
        await service.deleteFile(parsed.data, parsed.data.path);
        return {};
    });
}

export async function stayAwakeAction(input: unknown): Promise<Outcome<object>> {
    const parsed = instanceRef.safeParse(input);
    if (!parsed.success) return invalid();
    return outcome(async () => {
        await service.stayAwake(parsed.data);
        return {};
    });
}

export async function operationsAction(input: unknown): Promise<Outcome<Awaited<ReturnType<typeof service.operations>>>> {
    const parsed = operationsSchema.safeParse(input);
    if (!parsed.success) return invalid();
    const { before, ...filter } = parsed.data;
    return outcome(() => service.operations({ ...filter, ...(before ? { before: { at: new Date(before.at), id: before.id } } : {}) }));
}

export async function deleteAction(input: unknown): Promise<Outcome<object>> {
    const parsed = instanceRef.safeParse(input);
    if (!parsed.success) return invalid();
    return outcome(async () => {
        await service.deleteInstance(parsed.data.connectionId, parsed.data.name);
        return {};
    });
}

export async function detailAction(input: unknown) {
    const parsed = instanceRef.safeParse(input);
    if (!parsed.success) return invalid();
    return outcome(async () => {
        const [usage, snapshots] = await Promise.all([
            service.usage(parsed.data.connectionId, parsed.data.name),
            service.snapshots(parsed.data.connectionId, parsed.data.name)
        ]);
        return { usage, snapshots };
    });
}

export async function snapshotAction(input: unknown, action: unknown): Promise<Outcome<object>> {
    const parsed = snapshotSchema.safeParse(input);
    const verb = z.enum(["create", "restore", "delete"]).safeParse(action);
    if (!parsed.success || !verb.success) return invalid();
    return outcome(async () => {
        await service.snapshotAction(parsed.data.connectionId, parsed.data.name, parsed.data.snapshot, verb.data);
        return {};
    });
}

export async function portsAction(input: unknown): Promise<Outcome<{ ports: Awaited<ReturnType<typeof service.ports>> }>> {
    const parsed = instanceRef.safeParse(input);
    if (!parsed.success) return invalid();
    return outcome(async () => ({ ports: await service.ports(parsed.data) }));
}

export async function openPortAction(input: unknown): Promise<Outcome<{ refused: string | null }>> {
    const parsed = portShareSchema.safeParse(input);
    if (!parsed.success) return invalid();
    return outcome(async () => ({ refused: (await service.openPort(parsed.data, parsed.data.share)).error }));
}

export async function closePortAction(input: unknown): Promise<Outcome<{ refused: string | null }>> {
    const parsed = portCloseSchema.safeParse(input);
    if (!parsed.success) return invalid();
    return outcome(async () => ({ refused: (await service.closePort(parsed.data, parsed.data.shareId)).error }));
}

export async function consoleLogAction(input: unknown): Promise<Outcome<{ log: string }>> {
    const parsed = instanceRef.safeParse(input);
    if (!parsed.success) return invalid();
    return outcome(async () => ({ log: await service.consoleLog(parsed.data.connectionId, parsed.data.name) }));
}

export async function screenAction(input: unknown): Promise<Outcome<{ image: string | null }>> {
    const parsed = instanceRef.safeParse(input);
    if (!parsed.success) return invalid();
    return outcome(async () => ({ image: await service.screen(parsed.data.connectionId, parsed.data.name) }));
}

export async function consoleTicketAction(input: unknown): Promise<Outcome<{ token: string }>> {
    const parsed = instanceRef.safeParse(input);
    if (!parsed.success) return invalid();
    return outcome(async () => ({ token: await service.consoleTicket(parsed.data.connectionId, parsed.data.name) }));
}

export async function isoAction(connectionId: unknown) {
    const parsed = id.safeParse(connectionId);
    if (!parsed.success) return invalid();
    return outcome(() => service.isoVolumes(parsed.data));
}

export async function importIsoAction(input: unknown): Promise<Outcome<object>> {
    const parsed = isoImportSchema.safeParse(input);
    if (!parsed.success) return invalid();
    return outcome(async () => {
        await service.importIso(parsed.data.connectionId, parsed.data.name, parsed.data.url);
        return {};
    });
}

export async function licenseAction(input: unknown) {
    const parsed = instanceRef.safeParse(input);
    if (!parsed.success) return invalid();
    return outcome(() => service.license(parsed.data.connectionId, parsed.data.name));
}

export async function saveLicenseAction(input: unknown): Promise<Outcome<object>> {
    const parsed = licenseSchema.safeParse(input);
    if (!parsed.success) return invalid();
    return outcome(async () => {
        await service.saveLicense(parsed.data.connectionId, parsed.data.name, parsed.data.productKey, parsed.data.kmsHost);
        return {};
    });
}
