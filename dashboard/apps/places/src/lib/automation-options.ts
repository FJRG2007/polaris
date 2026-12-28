/**
 * The pages of the automation pickers that are not of devices.
 *
 * Server-only.
 */

import * as rooms from "./rooms";
import * as places from "./places";
import { prisma } from "@polaris/db";
import * as cameras from "./cameras";
import * as cameraSets from "./camera-sets";
import { privacyGroups } from "./privacy-kinds";
import type { AutomationOption } from "../screens/automations/actions";

const PAGE = 50;

/** The first page of a list and, where the screen already names one further
 *  down, that one too: enough to draw it without holding the list. */
export function firstAndNamed<T>(
    rows: readonly T[],
    keyOf: (row: T) => string,
    named: readonly string[]
): T[] {
    return rows.filter((row, index) => index < PAGE || named.includes(keyOf(row)));
}

export interface OptionSearch {
    readonly placeId: string;
    readonly list: "room" | "label" | "camera" | "automation" | "privacy";
    readonly query: string;
    readonly cursor: string | null;
}

export async function searchOptions(
    installedAppId: string,
    ask: OptionSearch
): Promise<{ items: AutomationOption[]; next: string | null }> {
    const paged = {
        where: {
            installedAppId,
            placeId: ask.placeId,
            ...(ask.query
                ? { name: { contains: ask.query, mode: "insensitive" as const } }
                : {})
        },
        orderBy: [{ name: "asc" as const }, { id: "asc" as const }],
        take: PAGE + 1,
        ...(ask.cursor ? { cursor: { id: ask.cursor }, skip: 1 } : {})
    };
    const page = <T extends { id: string }>(rows: T[], as: (row: T) => AutomationOption) => ({
        items: rows.slice(0, PAGE).map(as),
        next: rows.length > PAGE ? rows[PAGE - 1]!.id : null
    });
    const named = (row: { id: string; name: string }) => ({ value: row.id, label: row.name });
    const select = { id: true, name: true } as const;
    if (ask.list === "label") {
        return page(await prisma.placeLabel.findMany({ ...paged, select }), named);
    }
    if (ask.list === "camera") {
        return page(await prisma.camera.findMany({ ...paged, select }), named);
    }
    if (ask.list === "automation") {
        return page(await prisma.placeAutomation.findMany({ ...paged, select }), named);
    }
    if (ask.list === "room") {
        const rows = await prisma.placeRoom.findMany({
            ...paged,
            select: { ...select, floor: true }
        });
        return page(rows, (row) => ({ ...named(row), floor: row.floor ?? "" }));
    }
    // A privacy target is composed from the cameras, so it is paged after they
    // are put together, by position.
    const [cameraList, roomList, setList, place] = await Promise.all([
        cameras.listCameras(installedAppId, ask.placeId),
        rooms.listRooms(installedAppId, ask.placeId),
        cameraSets.listCameraSets(installedAppId, ask.placeId),
        places.getPlace(installedAppId, ask.placeId)
    ]);
    const needle = ask.query.toLowerCase();
    const found = privacyGroups(cameraList, {
        places: new Map(place ? [[place.id, place.name]] : []),
        rooms: new Map(roomList.map((room) => [room.id, room.name])),
        sets: setList
    }).filter((group) => group.label.toLowerCase().includes(needle));
    const from = Math.max(0, Number.parseInt(ask.cursor ?? "0", 10) || 0);
    return {
        items: found
            .slice(from, from + PAGE)
            .map((group) => ({ value: group.target, label: group.label })),
        next: found.length > from + PAGE ? String(from + PAGE) : null
    };
}
