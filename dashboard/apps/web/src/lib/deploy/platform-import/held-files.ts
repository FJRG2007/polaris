/**
 * Bringing the files of a container that runs on the same server into the
 * volumes of the service made from it, before that service first starts.
 *
 * The new volumes are created here under the project name the service's own
 * deploy will use, so the deploy mounts these rather than fresh ones, and filled
 * from a small container of ours. A volume of the engine is mounted beside its
 * copy; a folder of the machine is read through the container that has it, as
 * this may not mount a path of the machine it did not make.
 *
 * What is there is only read. It keeps running meanwhile, so the copy is of its
 * files as they are.
 *
 * Server-only.
 */

import { join } from "node:path";
import { prisma } from "@polaris/db";
import { getPorts } from "../runtime";
import { Readable } from "node:stream";
import type { HeldFiles } from "./plan";
import { serviceRef } from "../releases";
import { pipeline } from "node:stream/promises";
import { COPIER_IMAGE } from "@/lib/storage-moves/plan";
import { copyFits } from "@/lib/apps/install-duplicate";
import { createReadStream, createWriteStream } from "node:fs";
import { holdWhileCopying } from "@/lib/apps/install-copy-hold";
import { stageDir, stagedFrom } from "@/lib/backups/sources/types";
import { shortHash, type ComposeSpec, type RuntimePorts } from "@polaris/deploy";

const FROM_ROOT = "/polaris-from";
const TO_ROOT = "/polaris-to";
const ARCHIVE = "/tmp/polaris-files.tar";

/** Copies one mounted volume into another, unless it would not fit: the same
 *  margin `copyFits` keeps, in the kilobytes `du` and `df` answer. */
const COPY_ONE =
    'need=$(du -sk "$1" | cut -f1); free=$(df -Pk "$2" | tail -n 1 | awk \'{print $4}\'); if [ $((need + need / 20 + 262144)) -gt "$free" ]; then exit 3; fi; cp -a "$1/." "$2/"';

/** The container that copies: every new volume, and the engine's own beside it. */
export function copierSpec(
    project: string,
    name: string,
    volumes: readonly { readonly source: string; readonly from: string | null }[]
): ComposeSpec {
    return {
        project,
        services: [
            {
                name,
                image: COPIER_IMAGE,
                entrypoint: ["/bin/sh", "-c"],
                command: ["trap 'exit 0' TERM; sleep 86400 & wait"],
                env: {},
                ports: [],
                volumes: volumes.flatMap((volume, index) => [
                    { kind: "volume" as const, source: volume.source, target: `${TO_ROOT}/${index}` },
                    ...(volume.from === null
                        ? []
                        : [{ kind: "volume" as const, source: volume.from, target: `${FROM_ROOT}/${index}` }])
                ]),
                labels: {},
                networks: [],
                restart: "no"
            }
        ],
        volumes: volumes.map((volume) => volume.source),
        networks: [],
        externalVolumes: [...new Set(volumes.flatMap((volume) => volume.from ?? []))]
    };
}

async function run(ports: RuntimePorts, container: string, argv: readonly string[]): Promise<void> {
    const result = await ports.runIn(container, argv, { long: true });
    if (result.code !== 0)
        throw new Error(result.code === 3 ? "there is not enough room" : result.output.trim().slice(-400));
}

/** One folder of the machine, read through the container that has it. */
async function copyFolder(
    ports: RuntimePorts,
    held: string,
    path: string,
    copier: string,
    into: string
): Promise<void> {
    if (!ports.readCommand || !ports.writeFile) throw new Error("this server cannot hand its files over");
    const dir = await stageDir();
    const staged = join(dir, "files.tar");
    const source = await ports.readCommand(held, ["tar", "-cf", "-", "-C", path, "."]);
    const archive = await pipeline(
        Readable.fromWeb(source as import("node:stream/web").ReadableStream),
        createWriteStream(staged)
    )
        .then(() => stagedFrom(dir, staged, "files.tar", {}))
        .catch(async (error: unknown) => {
            const { rm } = await import("node:fs/promises");
            await rm(dir, { recursive: true, force: true });
            throw error;
        });
    try {
        // Even an empty folder is an archive with an end; nothing at all is a
        // container with no way to make one.
        if (archive.sizeBytes < 1024) throw new Error("its files could not be read");
        const room = await ports.runIn(copier, ["df", "-Pk", into]);
        const free = Number(room.output.trim().split("\n").at(-1)?.split(/\s+/)[3]) * 1024;
        // Twice: the archive and what comes out of it are both there for a moment.
        if (Number.isFinite(free) && !copyFits(archive.sizeBytes * 2, free)) throw new Error("there is not enough room");
        await ports.writeFile(copier, ARCHIVE, createReadStream(staged), archive.sizeBytes);
        await run(ports, copier, ["tar", "-xpf", ARCHIVE, "-C", into]);
        await run(ports, copier, ["rm", "-f", "--", ARCHIVE]);
    } finally {
        await archive.cleanup();
    }
}

/** Fill the volumes of a service that has not started yet. Throws when any of
 *  them could not be filled whole. */
export async function bringFiles(applicationId: string, ownerId: string, held: HeldFiles): Promise<void> {
    const app = await prisma.application.findFirst({
        where: { id: applicationId, environment: { project: { ownerId } } },
        select: {
            id: true,
            slug: true,
            environment: { select: { project: { select: { slug: true } } } },
            volumes: { where: { kind: "volume" }, select: { name: true, source: true, mountPath: true } },
            target: { select: { id: true, kind: true, hostId: true, runtime: true, proxyNetwork: true } }
        }
    });
    if (!app) throw new Error("the service is not there");
    const wanted = app.volumes
        .filter((volume) => Object.hasOwn(held.volumes, volume.mountPath))
        .map((volume) => ({
            source: volume.source ?? volume.name,
            mountPath: volume.mountPath,
            from: held.volumes[volume.mountPath] ?? null
        }));
    if (wanted.length === 0) return;
    const { project } = serviceRef(app.environment.project.slug, app.slug, app.id);
    const copier = `polaris-adopt-${shortHash(app.id, 8)}`;
    await holdWhileCopying([app.id], async () => {
        const ports = await getPorts(app.target, ownerId);
        try {
            await ports.composeUp(copierSpec(project, copier, wanted));
            for (const [index, volume] of wanted.entries())
                if (volume.from === null)
                    await copyFolder(ports, held.container, volume.mountPath, copier, `${TO_ROOT}/${index}`);
                else
                    await run(ports, copier, [
                        "sh",
                        "-c",
                        COPY_ONE,
                        "polaris",
                        `${FROM_ROOT}/${index}`,
                        `${TO_ROOT}/${index}`
                    ]);
        } finally {
            await ports.composeDown(project).catch(() => undefined);
            await ports.dispose();
        }
    });
}
