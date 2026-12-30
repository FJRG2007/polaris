/**
 * A published page as a feed: one entry per incident update and per
 * maintenance window, newest first. Server-only.
 */

import { prisma } from "@polaris/db";
import { pageAddress } from "./deliver";
import { publicStatusPage } from "./public";
import type { StatusTranslator } from "./i18n";
import type { Feed, FeedEntry } from "../model/feed";

const ENTRIES = 50;

export async function pageFeed(slug: string, t: StatusTranslator): Promise<Feed | null> {
    const [view, page] = await Promise.all([
        publicStatusPage(slug),
        prisma.statusPage.findUnique({
            where: { slug },
            select: { slug: true, customDomain: true, updatedAt: true }
        })
    ]);
    if (!view || !page) return null;
    const entries: FeedEntry[] = [
        ...view.incidents.flatMap((incident) =>
            incident.updates.map((update) => ({
                id: update.id,
                title: `${t(`incidentState.${update.state}`)}: ${incident.title}`,
                body: update.body,
                at: update.at
            }))
        ),
        ...view.maintenance.map((window) => ({
            id: window.id,
            title: `${t("public.maintenance")}: ${window.title}`,
            body: `${window.startsAt} - ${window.endsAt}\n${window.body}`.trim(),
            at: window.createdAt
        }))
    ]
        .sort((a, b) => b.at.localeCompare(a.at))
        .slice(0, ENTRIES);
    return {
        title: view.title,
        url: await pageAddress(page),
        updated: entries[0]?.at ?? page.updatedAt.toISOString(),
        entries
    };
}
