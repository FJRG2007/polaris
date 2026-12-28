/**
 * Groups of lights: made, read and operated as one.
 *
 * A group is not a second kind of thing next to rooms and labels: it is a label
 * (`labels`) read for the lights that carry it, so the name an automation uses
 * for "the living room lights" and the group on the devices screen are the same
 * row. What a group adds is the one switch, the one slider and the option to
 * keep its lights in sync (`light-sync`). Each light stays what it was: it can
 * still be pressed on its own, and it keeps every other label it has.
 *
 * A group command goes through `operateDevice` once per light, so each light is
 * checked, counted and written to the audit trail exactly as if it had been
 * pressed - a light the person was not lent is skipped, never forced.
 *
 * Server-only.
 */

import * as devices from "./devices";
import { host } from "@polaris/app-host";
import { HomeError } from "./home-error";
import type * as core from "@polaris/core";
import { Prisma, prisma } from "@polaris/db";
import { operateDevice } from "./device-operation";
import { onlyReachable, placesReach } from "./sharing";
import { seenBy } from "./reach-view";
import type { AppHostTypes } from "@polaris/app-host";
import type { DeviceCommand, DeviceView } from "./device-kinds";
import {
    GROUP_MEMBER_LIMIT,
    isLight,
    planGroupCommand,
    type GroupAction,
    type GroupSkip,
    type LightGroupInput,
    type LightGroupView
} from "./light-group-kinds";

type SessionUser = AppHostTypes["SessionUser"];

/** The most groups one place keeps: they are labels, and share their limit. */
const GROUP_FIELDS = {
    id: true,
    placeId: true,
    name: true,
    keepInSync: true,
    devices: {
        where: { device: { kind: "light" } },
        select: { deviceId: true },
        take: GROUP_MEMBER_LIMIT
    }
} as const;

type GroupRow = {
    id: string;
    placeId: string;
    name: string;
    keepInSync: boolean;
    devices: { deviceId: string }[];
};

function toGroup(row: GroupRow): LightGroupView {
    return {
        id: row.id,
        placeId: row.placeId,
        name: row.name,
        keepInSync: row.keepInSync,
        memberIds: row.devices.map((member) => member.deviceId)
    };
}

/** The groups at a place, or at several: the labels that have a light on them. */
export async function listLightGroups(
    installedAppId: string,
    placeId?: string | readonly string[]
): Promise<LightGroupView[]> {
    const ids = placeId === undefined ? null : typeof placeId === "string" ? [placeId] : [...placeId];
    if (ids && ids.length === 0) return [];
    const rows = await prisma.placeLabel.findMany({
        where: {
            installedAppId,
            ...(ids ? { placeId: { in: ids } } : {}),
            devices: { some: { device: { kind: "light" } } }
        },
        orderBy: { name: "asc" },
        select: GROUP_FIELDS,
        take: 200
    });
    return rows.map(toGroup);
}

async function requireGroup(installedAppId: string, id: string): Promise<LightGroupView> {
    const row = await prisma.placeLabel.findFirst({
        where: { id, installedAppId },
        select: GROUP_FIELDS
    });
    if (!row) throw new HomeError("Light group not found");
    return toGroup(row);
}

/** A group by id or by name at its place - the way a person or a model says it. */
export async function findLightGroup(
    installedAppId: string,
    ref: { id?: string; name?: string }
): Promise<LightGroupView> {
    if (ref.id) return requireGroup(installedAppId, ref.id);
    const wanted = (ref.name ?? "").trim().toLowerCase();
    const all = await listLightGroups(installedAppId);
    const found = all.filter((group) => group.name.toLowerCase() === wanted);
    if (found.length !== 1) throw new HomeError("Light group not found");
    return found[0]!;
}

/** The lights of a group, as they read now. */
export async function groupMembers(
    installedAppId: string,
    group: LightGroupView
): Promise<DeviceView[]> {
    return (await devices.getDevices(installedAppId, group.memberIds)).filter(isLight);
}

/**
 * Make a group (no id) or change one: its name, whether it keeps its lights in
 * sync, and which lights carry it. The lights must be at its place, or at none
 * yet. Only the lights are replaced - any other device that carries the label
 * keeps it.
 */
export async function saveLightGroup(
    installedAppId: string,
    id: string | null,
    input: LightGroupInput & { placeId?: string }
): Promise<LightGroupView> {
    const existing = id ? await requireGroup(installedAppId, id) : null;
    const placeId = existing?.placeId ?? input.placeId;
    const place = placeId
        ? await prisma.place.findFirst({ where: { id: placeId, installedAppId }, select: { id: true } })
        : null;
    if (!place) throw new HomeError("Place not found");
    const wanted = [...new Set(input.deviceIds)];
    const lights = await prisma.placeDevice.findMany({
        where: {
            installedAppId,
            id: { in: wanted },
            kind: "light",
            OR: [{ placeId: place.id }, { placeId: null }]
        },
        select: { id: true }
    });
    if (lights.length !== wanted.length) throw new HomeError("Choose lights at this place");
    try {
        const saved = await prisma.$transaction(async (tx) => {
            const label = existing
                ? await tx.placeLabel.update({
                      where: { id: existing.id },
                      data: { name: input.name, keepInSync: input.keepInSync },
                      select: { id: true }
                  })
                : await tx.placeLabel.create({
                      data: {
                          installedAppId,
                          placeId: place.id,
                          name: input.name,
                          keepInSync: input.keepInSync
                      },
                      select: { id: true }
                  });
            // The lights that carried it and no longer do; other devices keep it.
            await tx.placeDeviceLabel.deleteMany({
                where: {
                    labelId: label.id,
                    deviceId: { notIn: wanted },
                    device: { kind: "light" }
                }
            });
            await tx.placeDeviceLabel.createMany({
                data: wanted.map((deviceId) => ({ deviceId, labelId: label.id })),
                skipDuplicates: true
            });
            return label.id;
        });
        return requireGroup(installedAppId, saved);
    } catch (caught) {
        if (caught instanceof Prisma.PrismaClientKnownRequestError && caught.code === "P2002")
            throw new HomeError("A label with that name is already here");
        throw caught;
    }
}

/** What a group command did, light by light. */
export interface GroupResult {
    readonly group: LightGroupView;
    readonly done: readonly DeviceView[];
    readonly skipped: readonly GroupSkip[];
    readonly failed: readonly GroupSkip[];
}

/**
 * Tell every light of a group to do something, as `user`. A light that cannot
 * (off the network, watch-only, no color, not lent to this person) is named in
 * `skipped` or `failed` and the rest still go; only when not one light took it
 * does this refuse, in a sentence.
 */
export async function controlLightGroup(
    user: SessionUser,
    installedAppId: string,
    ref: { id?: string; name?: string },
    action: GroupAction,
    command?: DeviceCommand,
    where: core.ReportedLocation | null = null
): Promise<GroupResult> {
    const group = await findLightGroup(installedAppId, ref);
    // Only the lights this person may see: the rest are neither moved nor named.
    const reach = await placesReach(user);
    const members = onlyReachable(
        await groupMembers(installedAppId, group),
        seenBy(reach, "devices")
    );
    if (members.length === 0) throw new HomeError("This group has no lights yet");
    const plan = planGroupCommand(members, action, command);
    if (plan.targets.length === 0)
        throw new HomeError(
            plan.skipped.length > 0 ? "None of the lights could do that" : "This group has no lights yet"
        );
    const failed: GroupSkip[] = [];
    const done: DeviceView[] = [];
    // The lights are told together: a room should not light up one bulb at a time.
    // A group that keeps itself in sync is sent to as a whole, so its lights are not
    // also told to follow each other; lights of another synced group still follow.
    const results = await Promise.allSettled(
        plan.targets.map(async (light) => {
            return operateDevice(user, installedAppId, light.id, action, command, where, { mirror: !group.keepInSync });
        })
    );
    results.forEach((result, index) => {
        const light = plan.targets[index]!;
        if (result.status === "fulfilled") done.push(result.value);
        else
            failed.push({
                id: light.id,
                name: light.name,
                reason:
                    result.reason instanceof HomeError || result.reason instanceof Error
                        ? result.reason.message
                        : "did not answer"
            });
    });
    if (done.length === 0) throw new HomeError("None of the lights could do that");
    await host.auditService.recordAudit({
        actorId: user.id,
        action: `places.lightGroup.${action}`,
        targetType: "placeLabel",
        targetId: group.id,
        metadata: { name: group.name, lights: done.length, ...(command ? { setting: command } : {}) }
    });
    return { group, done, skipped: plan.skipped, failed };
}
