/**
 * What each deployed site looks like, for its project's card: its front page as a
 * visitor who is not signed in gets it, taken once a new release is up and again
 * every few weeks.
 *
 * Taken on the server the service runs on, by a browser in a container of its own
 * that is there for the seconds it takes. It asks the service directly under the
 * site's own name, so a home network that cannot reach its own public address, and
 * a check the firewall puts in front of robots, are not what ends up on the card.
 *
 * Decoration, so it never costs a service anything: one at a time, on a memory and
 * processor limit, not on a disk that is filling up, and a site that will not have
 * its picture taken is asked again a day later and its card stays as it was.
 *
 * Server-only.
 */

import { Prisma, prisma } from "@polaris/db";
import { currentReleaseRef } from "./releases";
import { getPorts } from "./runtime";
import { polarisProjectIds } from "./managed-projects";
import { SHOOT_SCRIPT } from "./page-preview-script";
import { connectorNetworks } from "./service-networks";
import { getSetting, setSetting } from "@/lib/setting-store";
import { shortHash, type ComposeSpec, type RuntimePorts } from "@polaris/deploy";

/** Named by its digest alone, so once unused it is given back with every other spare image. */
export const BROWSER_IMAGE =
    "chromedp/headless-shell@sha256:4e0b5aa7371da0f37d5aec4287254ee074753ad220a25206332a11459ae2e0b0";

export const PREVIEW_WIDTH = 640;
export const PREVIEW_HEIGHT = 400;
const SCREEN = { width: 1280, height: 800 };
const SHOT = "/tmp/preview.jpg";
const SETTING = "deploy.pagePreviews";

/** How many are taken in one pass. */
const PER_PASS = 4;
const DAY = 24 * 60 * 60 * 1000;
/** Taken again after this long, for a page that changes without a deploy. */
const STALE_MS = 21 * DAY;
/** A release is left to warm up before its picture is taken. */
const SETTLE_MS = 30_000;
/** Above this, the disk has better uses than a browser. */
const FULLEST_DISK = 0.85;
/** The largest picture read out of the container. */
const SHOT_MOST = 12 * 1024 * 1024;

export async function pagePreviewsOn(): Promise<boolean> {
    return (await getSetting(SETTING)) !== "off";
}

/** Turned off, the pictures already taken go too. */
export async function setPagePreviews(on: boolean): Promise<void> {
    await setSetting(SETTING, on ? "on" : "off");
    if (!on) await prisma.servicePreview.deleteMany({});
}

/** The container a picture is taken in. It ends by itself should nobody remove it. */
export function browserSpec(project: string, networks: readonly string[]): ComposeSpec {
    return {
        project,
        services: [
            {
                name: project,
                image: BROWSER_IMAGE,
                entrypoint: ["/bin/sh", "-c"],
                command: ["trap 'exit 0' TERM; sleep 300 & wait"],
                env: {},
                ports: [],
                volumes: [],
                labels: {},
                networks: [...networks],
                restart: "no",
                cpus: 1,
                memoryMb: 768
            }
        ],
        volumes: [],
        networks: [...networks]
    };
}

export interface PreviewSubject {
    readonly hostname: string;
    readonly path: string;
    /** The service's own container and port. */
    readonly container: string;
    readonly port: number;
}

/**
 * The addresses to try, in order: the site under its own name with plain requests
 * for it going to its container, then the container itself, for a site that sends
 * everybody to its secure address and cannot be reached there from its own server.
 */
export function previewAttempts(subject: PreviewSubject): string[][] {
    const path = subject.path.startsWith("/") ? subject.path : `/${subject.path}`;
    const to = `${subject.container}:${subject.port}`;
    const browser = [
        "timeout",
        "-k",
        "5",
        "60",
        "/bin/bash",
        "-c",
        SHOOT_SCRIPT,
        "polaris",
        SHOT,
        "/headless-shell/headless-shell",
        // The container is the boundary here: it holds nothing and lives for seconds.
        "--no-sandbox",
        "--disable-gpu",
        "--disable-dev-shm-usage",
        "--hide-scrollbars",
        "--mute-audio",
        `--window-size=${SCREEN.width},${SCREEN.height}`
    ];
    return [
        [
            ...browser,
            "--user-data-dir=/tmp/profile-1",
            `--host-resolver-rules=MAP ${subject.hostname}:80 ${to}`,
            new URL(`http://${subject.hostname}${path}`).href
        ],
        [...browser, "--user-data-dir=/tmp/profile-2", new URL(`http://${to}${path}`).href]
    ];
}

async function readShot(ports: RuntimePorts, container: string): Promise<Uint8Array> {
    const reader = (await ports.readFile(container, SHOT)).getReader();
    const parts: Uint8Array[] = [];
    let size = 0;
    for (;;) {
        const { done, value } = await reader.read();
        if (done) return Buffer.concat(parts);
        size += value.byteLength;
        if (size > SHOT_MOST) {
            await reader.cancel().catch(() => undefined);
            throw new Error("the picture is too large");
        }
        parts.push(value);
    }
}

/** The card's picture, or null for a blank page: what a browser draws when a site
 *  did not answer it. */
export async function previewImage(shot: Uint8Array): Promise<Uint8Array | null> {
    const { default: sharp } = await import("sharp");
    const { channels } = await sharp(shot).removeAlpha().stats();
    if (channels.every((channel) => channel.min === channel.max)) return null;
    return await sharp(shot)
        .resize(PREVIEW_WIDTH, PREVIEW_HEIGHT, { fit: "cover", position: "top" })
        .webp({ quality: 78 })
        .toBuffer();
}

/** A service's picture as its server's browser takes it, or null when none came out. */
export async function takePreview(
    ports: RuntimePorts,
    applicationId: string,
    networks: readonly string[],
    subject: PreviewSubject
): Promise<Uint8Array | null> {
    const project = `polaris-preview-${shortHash(applicationId, 10)}`;
    try {
        await ports.composeDown(project).catch(() => undefined);
        await ports.composeUp(browserSpec(project, networks));
        for (const argv of previewAttempts(subject)) {
            await ports.runIn(project, ["rm", "-f", SHOT]);
            const { code } = await ports.runIn(project, argv);
            if (code !== 0) {
                console.warn(`polaris: no picture of ${subject.hostname}: the browser ended with ${code}`);
                continue;
            }
            const image = await previewImage(await readShot(ports, project)).catch(() => null);
            if (image) return image;
        }
        return null;
    } finally {
        await ports.composeDown(project).catch(() => undefined);
    }
}

/** Services with an address of their own whose serving release has no picture yet,
 *  or whose picture is old, the newest release first. */
async function due(now: number): Promise<string[]> {
    const hidden = [...(await polarisProjectIds())];
    const rows = await prisma.$queryRaw<{ id: string }[]>`
        SELECT a."id"::text AS "id"
        FROM "Application" a
        JOIN "Environment" e ON e."id" = a."environmentId"
        JOIN "Deployment" d ON d."id" = a."currentDeploymentId"
        LEFT JOIN "ServicePreview" p ON p."applicationId" = a."id"
        WHERE a."binnedAt" IS NULL
          AND a."desiredState" = 'running'
          AND a."asleepSince" IS NULL
          AND d."status" = 'running'
          AND COALESCE(d."finishedAt", d."createdAt") < (${new Date(now - SETTLE_MS).toISOString()}::timestamptz AT TIME ZONE 'UTC')
          AND EXISTS (
              SELECT 1 FROM "Domain" o
              WHERE o."applicationId" = a."id" AND o."enabled" AND o."kind" <> 'release'
          )
          ${hidden.length > 0 ? Prisma.sql`AND NOT (e."projectId" = ANY(${hidden}::uuid[]))` : Prisma.empty}
          AND (
              p."applicationId" IS NULL
              OR p."triedDeploymentId" <> d."id"
              OR (
                  p."triedAt" < (${new Date(now - DAY).toISOString()}::timestamptz AT TIME ZONE 'UTC')
                  AND (
                      p."deploymentId" IS DISTINCT FROM d."id"
                      OR p."takenAt" < (${new Date(now - STALE_MS).toISOString()}::timestamptz AT TIME ZONE 'UTC')
                  )
              )
          )
        ORDER BY COALESCE(d."finishedAt", d."createdAt") DESC
        LIMIT ${PER_PASS}`;
    return rows.map((row) => row.id);
}

async function previewOne(id: string): Promise<boolean> {
    const app = await prisma.application.findUnique({
        where: { id },
        select: {
            id: true,
            slug: true,
            currentDeploymentId: true,
            target: true,
            environment: { select: { project: { select: { slug: true, ownerId: true } } } },
            domains: {
                where: { enabled: true, kind: { not: "release" } },
                orderBy: { createdAt: "asc" },
                select: { hostname: true, targetPort: true, pathPrefix: true, kind: true }
            }
        }
    });
    // A wildcard is a rule for names, not a page of its own.
    const domains = app?.domains.filter((domain) => !domain.hostname.includes("*")) ?? [];
    const domain = domains.find((one) => one.kind !== "auto") ?? domains[0];
    if (!app?.currentDeploymentId) return false;
    const deploymentId = app.currentDeploymentId;
    // Said before it starts: one that brings Polaris down with it is not tried again at once.
    const triedAt = new Date();
    await prisma.servicePreview.upsert({
        where: { applicationId: id },
        create: { applicationId: id, triedDeploymentId: deploymentId, triedAt },
        update: { triedDeploymentId: deploymentId, triedAt }
    });
    if (!domain) return false;
    const ports = await getPorts(app.target, app.environment.project.ownerId);
    try {
        if (((await ports.diskFullness?.()) ?? 0) > FULLEST_DISK) return false;
        const release = await currentReleaseRef(app);
        const image = await takePreview(
            ports,
            id,
            await connectorNetworks(id, app.target.proxyNetwork),
            {
                hostname: domain.hostname,
                path: domain.pathPrefix ?? "/",
                container: release.name,
                port: domain.targetPort
            }
        );
        if (!image) return false;
        // Turned off meanwhile, there is no row left to put it in.
        const { count } = await prisma.servicePreview.updateMany({
            where: { applicationId: id },
            data: { image: Buffer.from(image), deploymentId, takenAt: new Date() }
        });
        return count > 0;
    } finally {
        await ports.dispose();
    }
}

/** Take the pictures that are due. Returns how many came out. */
export async function sweepPagePreviews(now = Date.now()): Promise<{ taken: number; failed: number }> {
    const result = { taken: 0, failed: 0 };
    if (!(await pagePreviewsOn())) return result;
    for (const id of await due(now)) {
        const taken = await previewOne(id).catch((error) => {
            console.error("polaris: no page preview:", error instanceof Error ? error.message : error);
            return false;
        });
        result[taken ? "taken" : "failed"] += 1;
    }
    return result;
}

/** When each of these services last had its picture taken, for those that have one. */
export async function previewsOf(applicationIds: readonly string[]): Promise<Map<string, number>> {
    if (applicationIds.length === 0) return new Map();
    const rows = await prisma.servicePreview.findMany({
        where: { applicationId: { in: [...applicationIds] }, takenAt: { not: null } },
        select: { applicationId: true, takenAt: true }
    });
    return new Map(rows.flatMap((row) => (row.takenAt ? [[row.applicationId, row.takenAt.getTime()] as const] : [])));
}

export async function previewBytes(applicationId: string): Promise<Uint8Array | null> {
    const row = await prisma.servicePreview.findUnique({
        where: { applicationId },
        select: { image: true }
    });
    return row?.image ?? null;
}
