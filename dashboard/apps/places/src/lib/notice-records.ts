/**
 * The devices, cameras and wall panels an automation's notice may open, for one
 * account: what it reaches, searched and paged in the database.
 */

import { prisma } from "@polaris/db";
import { homeInstall } from "./access";
import { mayAt } from "./limit";
import { placesReach } from "./sharing";
import type { AppHostTypes } from "@polaris/app-host";

type Hook = NonNullable<AppHostTypes["AppExtension"]["noticeRecords"]>;

const PAGE = 30;

export const noticeRecords: Hook = async (user, ask) => {
    const install = await homeInstall();
    if (!install) return { items: [], next: null };
    const reach = await placesReach(user);
    // Somebody lent a few things is offered those; a limit keeps to its places.
    const lent =
        ask.type === "device" ? reach.devices : ask.type === "camera" ? reach.cameras : null;
    const only: string[][] = [];
    if (ask.ids) only.push([...ask.ids]);
    if (!reach.everything) only.push(lent ? [...lent.keys()] : []);
    const within =
        ask.type === "device"
            ? reach.within?.devices
            : ask.type === "camera"
              ? reach.within?.cameras
              : undefined;
    if (within) only.push([...within.keys()]);
    const args = {
        where: {
            installedAppId: install.id,
            AND: only.map((ids) => ({ id: { in: ids } })),
            ...(ask.query ? { name: { contains: ask.query, mode: "insensitive" as const } } : {})
        },
        orderBy: [{ name: "asc" as const }, { id: "asc" as const }],
        select: { id: true, name: true, placeId: true },
        take: PAGE + 1,
        ...(ask.cursor ? { cursor: { id: ask.cursor }, skip: 1 } : {})
    };
    const rows =
        ask.type === "device"
            ? await prisma.placeDevice.findMany(args)
            : ask.type === "camera"
              ? await prisma.camera.findMany(args)
              : await prisma.placePanel.findMany(args);
    let page = rows.slice(0, PAGE);
    // A wall panel has no grant of its own: each one is asked by its page's rule.
    if (ask.type === "panel") {
        const seen = await Promise.all(page.map((row) => mayAt(user.id, "view", { panel: row.id })));
        page = page.filter((_, index) => seen[index]);
    }
    const placeIds = [...new Set(page.flatMap((row) => (row.placeId ? [row.placeId] : [])))];
    const places = await prisma.place.findMany({
        where: { id: { in: placeIds } },
        select: { id: true, name: true }
    });
    const placeName = new Map(places.map((place) => [place.id, place.name]));
    return {
        items: page.map((row) => ({
            id: row.id,
            name: row.name,
            detail: (row.placeId && placeName.get(row.placeId)) || null,
            href: hrefOf(ask.type, row.id, row.placeId)
        })),
        next: rows.length > PAGE ? rows[PAGE - 1]!.id : null
    };
};

function hrefOf(type: "device" | "camera" | "panel", id: string, placeId: string | null): string {
    if (type === "panel") return `/places/panels/${id}`;
    const place = placeId ? `&place=${placeId}` : "";
    return type === "device"
        ? `/places/devices?device=${id}${place}`
        : `/places/cameras?open=${id}${place}`;
}
