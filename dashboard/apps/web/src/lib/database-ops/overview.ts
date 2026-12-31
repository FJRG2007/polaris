/**
 * What a database's Manage panel shows: its version and the ones it can move
 * to, an upgrade scheduled or last run, the settings its engine has, its
 * point-in-time window, and the operations run on it. One read, no secrets.
 */

import { pitrWindow } from "./pitr";
import { provisionFailure } from "../data-cloud/errors";
import { prisma } from "@polaris/db";
import { listOperations, DatabaseOperationError } from "./ops";
import {
    isStorageEngine,
    resolveTopology,
    topologyLabel,
    topologyMembers,
    upgradeTargets,
    type ManagedEngine
} from "@polaris/core";

export async function databaseOverview(databaseId: string, ownerId: string) {
    const row = await prisma.managedDatabase.findFirst({
        where: { id: databaseId, environment: { project: { ownerId } } },
        include: {
            parent: { select: { name: true } },
            target: { select: { kind: true, hostId: true, host: { select: { name: true } } } }
        }
    });
    if (!row) throw new DatabaseOperationError("That database is not there any more.");
    const engine = row.engine as ManagedEngine;
    const hosted = row.parentId !== null;
    // In a cloud: no container, so nothing below that acts on one applies.
    const cloud = row.provider !== "";
    const dedicated = !hosted && !cloud && !row.recoveryBase;
    // Moved by a dump and a reload, which a cluster cannot take (`upgradable`).
    const upgradable = dedicated && !row.clusterMasters;
    const topology = resolveTopology(row);
    const members = hosted ? [] : topologyMembers(topology, row.containerName || row.slug);
    const recoveredFrom = row.recoveredFromId
        ? await prisma.managedDatabase.findUnique({
              where: { id: row.recoveredFromId },
              select: { name: true }
          })
        : null;
    const lastDeploy = await prisma.deployment.findFirst({
        where: { deployableType: "database", deployableId: row.id },
        orderBy: { createdAt: "desc" },
        select: { id: true, status: true }
    });
    return {
        id: row.id,
        name: row.name,
        engine,
        version: row.version,
        status: row.status,
        deployed: cloud ? row.status === "running" : Boolean(row.containerName),
        // Where it lives when that is a cloud, and why creating it there failed.
        cloud: cloud
            ? {
                  provider: row.provider,
                  failure: row.status === "failed" ? provisionFailure(row.providerError) : null
              }
            : null,
        // The last provision, when it failed, so the panel can say why.
        failedDeploymentId: lastDeploy?.status === "failed" ? lastDeploy.id : null,
        hosted,
        hostName: row.parent?.name ?? null,
        storage: isStorageEngine(engine),
        // A sharded cluster's version is not changed here yet, and a Redis
        // Cluster cannot take the dump and reload an upgrade is; each says so
        // in its own section instead of offering a button that would refuse.
        upgrade:
            upgradable && topology.kind !== "sharded"
                ? {
                      versions: upgradeTargets(engine, row.version),
                      state: row.upgradeState,
                      to: row.upgradeTo,
                      at: row.upgradeAt?.toISOString() ?? null,
                      error: row.upgradeError,
                      previousVersion: row.previousVolumeName ? row.previousVersion : null,
                      previousVolume: row.previousVolumeName
                  }
                : null,
        redis:
            engine === "redis" && !hosted && !cloud
                ? {
                      mode: row.mode,
                      maxMemoryMb: row.maxMemoryMb,
                      clusterMasters: row.clusterMasters
                  }
                : null,
        mongo:
            engine === "mongo" && !hosted && topology.kind === "single"
                ? { replicaSet: row.replicaSet }
                : null,
        // Laid out over several containers: what it is, and each member by name
        // and role. How each is doing is read on demand (`databaseMembers`).
        topology:
            !hosted && !cloud && topology.kind !== "single"
                ? {
                      kind: topology.kind,
                      label: topologyLabel(topology),
                      members: members.map((member) => ({
                          name: member.name,
                          role: member.role,
                          set: member.set
                      }))
                  }
                : null,
        // A hosted database runs in its parent's container, so the parent's limits are its own.
        // Where it runs, and may be moved from.
        server:
            hosted || cloud
                ? null
                : {
                      id: row.target.kind === "local" ? "local" : (row.target.hostId ?? "local"),
                      name: row.target.host?.name ?? "",
                      environmentId: row.environmentId,
                      openPort: row.exposePort,
                      keptVersion: row.previousVolumeName ? row.previousVersion : null
                  },
        limits: hosted || cloud ? null : { cpus: row.cpuLimit, memoryMb: row.memoryLimitMb },
        pitr: engine === "postgres" && dedicated ? await pitrWindow(databaseId, ownerId) : null,
        recovery: row.recoveryTarget
            ? { from: recoveredFrom?.name ?? null, target: row.recoveryTarget.toISOString() }
            : null,
        operations: await listOperations(databaseId, ownerId)
    };
}

export type DatabaseOverview = Awaited<ReturnType<typeof databaseOverview>>;

/** The managed databases whose data could be copied into this one: the same
 *  engine (MySQL and MariaDB load each other's dumps), deployed, not itself. */
export async function copySources(
    databaseId: string,
    ownerId: string,
    environmentIds: readonly string[] | null = null
) {
    const row = await prisma.managedDatabase.findFirst({
        where: { id: databaseId, environment: { project: { ownerId } } },
        select: { engine: true, environment: { select: { projectId: true } } }
    });
    if (!row) throw new DatabaseOperationError("That database is not there any more.");
    const engines =
        row.engine === "mysql" || row.engine === "mariadb" ? ["mysql", "mariadb"] : [row.engine];
    // The same project, and only the environments the reader can reach in it:
    // access was checked for those, and for nothing wider.
    const rows = await prisma.managedDatabase.findMany({
        where: {
            id: { not: databaseId },
            ...(environmentIds ? { environmentId: { in: [...environmentIds] } } : {}),
            engine: { in: engines },
            // A cluster cannot be dumped as one database (see `copyInto`).
            clusterMasters: null,
            NOT: [{ topology: "sharded" }, { parent: { topology: "sharded" } }],
            environment: { projectId: row.environment.projectId, project: { ownerId } },
            OR: [{ containerName: { not: "" } }, { parent: { containerName: { not: "" } } }]
        },
        orderBy: { name: "asc" },
        take: 200,
        select: {
            id: true,
            name: true,
            environment: { select: { name: true, project: { select: { name: true } } } }
        }
    });
    return rows.map((source) => ({
        id: source.id,
        name: source.name,
        where: `${source.environment.project.name} / ${source.environment.name}`
    }));
}

/**
 * The connections the reader saved in Databases that a copy can come from: the
 * same engine, and not one of Polaris' own databases (those are the list
 * above). Whether each goes through SSH is said, because only a destination on
 * this machine can take one that does.
 */
export async function copyConnections(databaseId: string, ownerId: string, userId: string) {
    const row = await prisma.managedDatabase.findFirst({
        where: { id: databaseId, environment: { project: { ownerId } } },
        select: { engine: true, target: { select: { kind: true } } }
    });
    if (!row) throw new DatabaseOperationError("That database is not there any more.");
    const local = row.target.kind === "local";
    const engines =
        row.engine === "mysql" || row.engine === "mariadb" ? ["mysql", "mariadb"] : [row.engine];
    const rows = await prisma.dataConnection.findMany({
        where: { ownerId: userId, managedDatabaseId: null, engine: { in: engines } },
        orderBy: [{ lastUsedAt: "desc" }, { name: "asc" }],
        take: 200,
        select: {
            id: true,
            name: true,
            host: true,
            port: true,
            sshMode: true,
            sshHost: true,
            sshServer: { select: { name: true } }
        }
    });
    return rows.map((connection) => ({
        id: connection.id,
        name: connection.name,
        where: `${connection.host ?? ""}${connection.port ? `:${connection.port}` : ""}`,
        viaSsh: Boolean(connection.sshMode),
        usable: local || !connection.sshMode,
        sshName: connection.sshServer?.name ?? connection.sshHost ?? null
    }));
}
