/**
 * Deploy orchestration: projects, environments, applications, and the pipeline
 * that turns an application into a running container. A deployment is a database
 * row plus a log file; the runtime driver streams build/deploy output into that
 * file, which the UI tails. Deployments are serialized per target by a small
 * in-memory queue - no external broker - so two deploys of one app never race.
 */

import { otlpEndpointFor } from "@/lib/telemetry/traces";
import { otlpEnv, withoutOurOtlp } from "@/lib/telemetry/otlp-env";
import { flagEnv, withoutOurFlagKey } from "@/lib/deploy/app-flag-serve";
import { deployServicesChanged } from "@/lib/deploy/live";
import { hardeningPlan } from "@/lib/deploy/hardening";
import { restartPolicyOf } from "@/lib/deploy/restart-policy";
import { canDeployAnyway, checkReleaseImage, parseStoredWarning } from "@/lib/security/deploy-gate";
import { queueDependencyScan } from "@/lib/security/lockfiles";
import {
    parsePrivateAccess,
    storePrivateAccess,
    withPrivateAccess,
    type PrivateAccess
} from "@/lib/deploy/private-domain";
import * as restorePoints from "@/lib/restore-points/service";
import type { Front } from "@/lib/private-paths/service";
import { prisma, type Prisma } from "@polaris/db";
import { polarisProjectIds } from "@/lib/deploy/managed-projects";
import * as dnsCutover from "./deploy/dns-cutover";
import { copyGroupLinks, groupLayers } from "@/lib/deploy/variable-groups";
import * as follow from "./follow/follow";
import { isIP } from "node:net";
import { createWriteStream } from "node:fs";
import { localDialHost } from "./deploy/dial";
import { stagingDir } from "./deploy/staging";
import * as activity from "./activity/activity";
import * as comments from "./comments/comments";
import { commitUrl } from "./deploy/commit-url";
import { ensureLocalCa } from "./local-ca-service";
import type { DomainOwner } from "./owner-domains";
import { resolveAutoDomain } from "./network-service";
import { mkdir, readFile, rm } from "node:fs/promises";
import { resolveMountTarget } from "./storage-service";
import { DeviceNotConfirmed } from "./storage-whereabouts/follow";
import { translate } from "./i18n/translate";
import { getUserLocale } from "./i18n/locale-service";
import { NO_WAF_PROTECTIONS, wafProtectionsNeedGuard, type Locale, type ResolvedWaf } from "@polaris/core";
import * as sourceUpload from "./deploy/source-upload";
import { edgeLoginKeys } from "@/lib/edge-signing-key";
import { hostPortForApp } from "@/lib/deploy/host-port";
import { closingInFlight, mustCloseDirectPort } from "@/lib/deploy/direct-port";
import { appBaseUrl, getPublicIp } from "./domain-service";
import { balancedOver, copiesEntryName, copiesOf } from "./deploy/replicas";
import { resolveWaf, resolveWafBatch } from "./waf-service";
import { loadSiteRoutes } from "./firewall/site-routes";
import { passthroughWaf } from "./vpn/edge";
import { VPN_ENGINE_APP } from "./vpn/settings";
import {
    projectEntryWhere,
    limitedProjectIds
} from "./deploy-project-access";
import { releaseEnvFor, releaseImageFor } from "./app-extensions/registry";
import { findApp } from "@/lib/apps/catalog";
import { hostNetworkImageFor } from "@/lib/deploy/host-network";
import { holdToServiceRules } from "@/lib/deploy/service-rules";
import * as outgoingRules from "@/lib/deploy/outgoing";
import { dropGrantsOfGoneDomains } from "@/lib/access/grants";
import { forgetSubject } from "@/lib/access/forget";
import { speaksHttp } from "@/lib/deploy/portless";
import { holdsOnTailnet } from "@/lib/tailscale/tailscale-model";
import { removeHostVolume } from "@/lib/deploy/host-volumes";
import { appDataVolumeNames, noteAppDeleted } from "@/lib/deploy/host-resources";
import { LocalRouter, type AppRoute } from "./deploy/router";
import { memberOrgIds, orgIdsWhere } from "./orgs/org-service";
import { resolveServiceReferences } from "./deploy/references";
import { deployLogDir, deployLogPath, noteOnDeploy } from "./deploy/log-file";
import {
    CANCELED_REASON,
    NO_REASON,
    RESTARTED_REASON,
    timedOutReason
} from "./deploy/failure-reason";
import { getFlagsForEnvironment } from "./deploy-project-service";
import { resolveRegistryLogin } from "./registry-credential-service";
import { notifyDeployFinished, notifyDeployStarted } from "./notifications/deploy-events";
import { dropSubjectHooks, projectSubject } from "./notifications/outbound-hooks";
import { copyScopeValues, decryptedValue } from "./deploy/env-values";
import { filesForPlan } from "./deploy/service-files";
import { challengeActive, floodedServices } from "./deploy/edge-state";
import { hasTunnel, networksForService } from "./deploy/service-networks";
import {
    answeringLabels,
    carryLiveNames,
    namesOn,
    prepareDeployNames,
    privateNameOf,
    promoteStagedNames,
    stageNames
} from "./deploy/private-names";
import { EDGE_LOG_WINDOW_BYTES, readEdgeLogTail } from "./edge-access-log";
import { resolveBuildMachine, type BuildMachine } from "./deploy/build-machine";
import { getDriver, getPorts, toTargetInfo, type TargetRow } from "./deploy/runtime";
import { IN_FLIGHT_DEPLOY_STATUSES, TERMINAL_DEPLOY_STATUSES } from "./deploy/status";
import { getOrCreateHostTarget, getOrCreateLocalTarget } from "./deploy-target-service";
import { externalNetworkPlan, storedExternalNetworks } from "./deploy/external-networks";
import { gitBuildContext, type BuildCommands, type GitSource } from "./git-build-service";
import { bindSourceClaimed, volumeMountSource, wipeVolume } from "./deploy-volume-service";
import {
    quickTunnelAppIds,
    tunnelHostForApp,
    stopQuickTunnel
} from "./deploy/quick-tunnel-service";
import {
    deployHostname,
    deployZoneHosts,
    isBaseZoneKey,
    type ZoneMintFailure
} from "./domain-zones";
import {
    announceDeployFinished,
    announceDeployQueued,
    announceDeployStarted
} from "./deploy/github-deployment";
import { sourceRepository } from "./deploy/source-repository";
import { cloneAccess, repoReach } from "./deploy/repository-access";
import { RepoFileError } from "./deploy/repo-file";
import { applyRepoFile, promoteFileJobs, storedJobs } from "./deploy/repo-config";
import * as deployReleases from "./deploy/releases";
import { downSupersededReleases } from "./deploy/release-sweep";
import {
    ROLLBACK_WINDOW,
    machineOfTarget,
    sweepReleaseImages,
    sweepReleaseImagesFor
} from "./deploy/release-retention";
import { forgetVolumeNotice } from "./deploy/volume-watch";
import { refuseWhileCopying } from "./apps/install-copy-hold";
import * as serverMoves from "./server-moves/hooks";
import * as serviceServers from "./service-servers/hooks";
import { notifyVolumeHealth } from "./notifications/volume-events";
import { nasBinding } from "./deploy/nas-binding";
import * as quotas from "@/lib/orgs/quotas";
import * as quota from "@/lib/orgs/quota-service";
import { commitEnv } from "./deploy/commit-env";
import { trackedBranch } from "./deploy/branches";
import { newestTag, trackedTags } from "./deploy/tags";
import { startingMark, taggedMessage } from "./deploy/tag-deploys";
import { storedBuildLimits } from "./deploy/build-limits";
import { TargetQueue, type Beside } from "./deploy/target-queue";
import { lanesOn } from "./deploy/lanes";
import { storedBuildOptions } from "./deploy/build-options-schema";
import { refreshFileAccess, takeDownFileAccess } from "./deploy/file-access";
import {
    appEdgeConfigSchema,
    applicationDefaultWafPresets,
    type AppEdgeConfig,
    edgeConfigForCopy,
    guardMaintenance,
    guardPassword,
    hostnameCovers,
    isTunnelHostname,
    isWildcardHostname,
    normalizeDeployHostname,
    parseAppEdgeConfig,
    type EnvironmentNetworkMode
} from "@polaris/core";
import {
    bucketHttpMetrics,
    summarizeRoutes,
    type HttpRouteStats,
    isReleaseImage,
    normalizeRoot,
    releaseImage,
    removalPlan,
    supersededContainers,
    normalizeZoneName,
    parseHttpLogs,
    privateDomain,
    releaseDomain,
    resolveDockerfilePath,
    serviceName,
    shortHash,
    slugify,
    type AppDeployPlan,
    hostNetworkPlan,
    type DeployResult,
    type HttpLogEntry,
    type HttpMetricPoint,
    type RuntimeContext,
    type RuntimeDriver,
    type RuntimePorts,
    isRoutelessNetwork
} from "@polaris/deploy";

/** Re-exported: a deploy is a row plus this file, and callers of this module ask
 *  it where the file is rather than knowing about the directory themselves. */
export { deployLogPath };

/** Read a deployment's status and current log, ownership-checked. Returns null if
 *  the deployment does not belong to the owner. */
export async function readDeployment(
    deploymentId: string,
    ownerId: string
): Promise<{ status: string; error: string | null; log: string } | null> {
    const deployment = await prisma.deployment.findFirst({
        where: { id: deploymentId, target: { ownerId } },
        select: { id: true, status: true, error: true }
    });
    if (!deployment) return null;
    const log = await readFile(deployLogPath(deploymentId), "utf8").catch(() => "");
    return { status: deployment.status, error: deployment.error, log };
}

// --- projects / environments / applications --------------------------------

/**
 * Every project a user may at least read: their own, the ones they were added
 * to, the ones the instance shares internally, and the ones belonging to an
 * organization whose services they run. Read paths take this so a member sees the
 * project at all; write paths still resolve a role first (see
 * deploy-project-access) and then act as the owner.
 *
 * `internal` means two different things and the difference matters. On a personal
 * project it is "anybody on this instance", which is what a household wants. On an
 * organization's project it is "anybody on that roster" - an organization sharing
 * a project internally has said so about its own people, not about every account
 * the Polaris happens to have, and reading it the loose way would publish a
 * company's services to strangers on a shared instance.
 */
export async function visibleProjectWhere(userId: string) {
    const limited = await limitedProjectIds(userId);
    if (limited) return { id: { in: limited } };
    const [belongsTo, runs, entries] = await Promise.all([
        memberOrgIds(userId),
        orgIdsWhere({ id: userId, isAdmin: false }, "deploy.manage"),
        projectEntryWhere(userId)
    ]);
    return {
        OR: [
            { ownerId: userId },
            { members: entries },
            { visibility: "internal", orgId: null },
            ...(belongsTo.length > 0 ? [{ visibility: "internal", orgId: { in: belongsTo } }] : []),
            ...(runs.length > 0 ? [{ orgId: { in: runs } }] : [])
        ]
    };
}

/**
 * The ids of those projects, as a set.
 *
 * For a screen that lists things across the whole deployment and has to decide,
 * row by row, whether this reader may open the one in front of them. A link into
 * a project they cannot read is worse than no link: it looks like the way in and
 * ends on "not found".
 */
export async function visibleProjectIds(userId: string): Promise<Set<string>> {
    const projects = await prisma.project.findMany({
        where: await visibleProjectWhere(userId),
        select: { id: true }
    });
    return new Set(projects.map((project) => project.id));
}

/**
 * The same, narrowed to one shelf.
 *
 * Two clauses rather than one because they answer different questions: the first
 * is "may this account see it at all", the second is "is it on the shelf they are
 * working from". A project of theirs made for a client is still theirs when they
 * switch back to their own shelf - it is simply not what they are looking at.
 */
export async function scopedProjectWhere(userId: string, orgId: string | null) {
    return { AND: [await visibleProjectWhere(userId), { orgId }] };
}

/**
 * One service, if this user may read it at all. Same rule as the lists above, so a
 * screen never offers a service in its picker and then refuses to show it - which is
 * what happens whenever a read path authorizes more narrowly than the list that fed
 * it.
 */
export async function visibleApplication(
    applicationId: string,
    userId: string
): Promise<{ id: string; name: string; environmentId: string } | null> {
    return prisma.application.findFirst({
        where: { id: applicationId, environment: { project: await visibleProjectWhere(userId) } },
        select: { id: true, name: true, environmentId: true }
    });
}

/**
 * The projects on one shelf.
 *
 * `orgId` is the shelf: null for the reader's own, an id for an organization's.
 * Deliberately a required argument rather than a defaulted one - a listing that
 * silently fell back to "everything" would put a client's services in front of
 * somebody who had switched away from them, and the mistake would look like a
 * feature until it did not.
 */
export async function listProjects(userId: string, orgId: string | null) {
    // Deploy lists what people deployed. The projects Polaris runs for its own apps
    // stay as they are and are reached from those apps' settings instead.
    const [scoped, hidden] = await Promise.all([
        scopedProjectWhere(userId, orgId),
        polarisProjectIds()
    ]);
    return prisma.project.findMany({
        where: hidden.size > 0 ? { AND: [scoped, { id: { notIn: [...hidden] } }] } : scoped,
        orderBy: { createdAt: "asc" },
        include: {
            environments: {
                include: {
                    applications: { where: { binnedAt: null }, include: { domains: true } },
                    databases: { where: { binnedAt: null } }
                },
                orderBy: { createdAt: "asc" }
            }
        }
    });
}

/** Project, environment and service names only - what the firewall's scope selector
 *  needs, without dragging every domain, volume and deployment along for a list of
 *  labels. */
/**
 * The projects and services somebody can pick from, outside Deploy. Like Deploy's
 * own list it leaves out the projects Polaris runs for its own apps (the
 * Marketplace one, the mail server's): those are parts of Polaris, not sites of
 * the reader's.
 */
export async function listProjectScopes(ownerId: string) {
    const [visible, hidden] = await Promise.all([
        visibleProjectWhere(ownerId),
        polarisProjectIds()
    ]);
    return prisma.project.findMany({
        where: hidden.size > 0 ? { AND: [visible, { id: { notIn: [...hidden] } }] } : visible,
        orderBy: { createdAt: "asc" },
        select: {
            id: true,
            name: true,
            environments: {
                select: {
                    id: true,
                    name: true,
                    applications: {
                        where: { binnedAt: null },
                        select: { id: true, name: true },
                        orderBy: { createdAt: "asc" }
                    }
                },
                orderBy: { createdAt: "asc" }
            }
        }
    });
}

export async function getProject(projectId: string, ownerId: string) {
    return prisma.project.findFirst({
        where: { id: projectId, ...(await visibleProjectWhere(ownerId)) },
        include: {
            environments: {
                include: {
                    applications: { where: { binnedAt: null } },
                    databases: { where: { binnedAt: null } }
                },
                orderBy: { createdAt: "asc" }
            }
        }
    });
}

/** One project with the full environment/service tree the detail view renders. */
export async function getProjectFull(projectId: string, ownerId: string) {
    return prisma.project.findFirst({
        where: { id: projectId, ...(await visibleProjectWhere(ownerId)) },
        include: {
            environments: {
                include: {
                    applications: {
                        where: { binnedAt: null },
                        include: {
                            domains: true,
                            target: true,
                            volumes: { include: { connection: { select: { name: true } } } }
                        }
                    },
                    // The child count comes along so the screen can say, before an
                    // instance is removed, that the databases hosted inside it go
                    // with it - the one thing about this that is not recoverable.
                    databases: {
                        where: { binnedAt: null },
                        include: { _count: { select: { children: true } } }
                    }
                },
                orderBy: { createdAt: "asc" }
            }
        }
    });
}

/** Add an environment (e.g. "Development") to a project the owner owns. With a
 *  branch, every repository-built service added to it builds from that branch. */
export async function createEnvironment(
    projectId: string,
    ownerId: string,
    name: string,
    branch?: string | null,
    /** How its services see each other; the column's default when absent. */
    networkMode?: string
) {
    const project = await prisma.project.findFirst({ where: { id: projectId, ownerId } });
    if (!project) throw new Error("Project not found");
    const slug = slugify(name);
    if (!slug) throw new Error("Environment name must contain letters or digits");
    const existing = await prisma.environment.findFirst({ where: { projectId, slug } });
    if (existing) throw new Error("An environment with that name already exists");
    return prisma.environment.create({
        data: {
            projectId,
            name,
            slug,
            isDefault: false,
            branch: branch?.trim() || null,
            ...(networkMode ? { networkMode } : {})
        }
    });
}

/** Persist an environment's canvas layout (node positions + links) as JSON. */
export async function saveEnvironmentLayout(
    environmentId: string,
    ownerId: string,
    layout: string
): Promise<void> {
    const environment = await prisma.environment.findFirst({
        where: { id: environmentId, project: { ownerId } }
    });
    if (!environment) throw new Error("Environment not found");
    // Guard against unbounded blobs; a layout is small even for large projects.
    if (layout.length > 100_000) throw new Error("Layout is too large");
    await prisma.environment.update({ where: { id: environmentId }, data: { layout } });
}

/** Rename an environment, keeping its slug in step with the new name. A slug
 *  already taken in this project is left alone rather than blocking the rename;
 *  the name is what the operator asked to change. */
export async function renameEnvironment(
    environmentId: string,
    ownerId: string,
    name: string
): Promise<void> {
    const environment = await prisma.environment.findFirst({
        where: { id: environmentId, project: { ownerId } },
        select: { id: true, projectId: true }
    });
    if (!environment) throw new Error("Environment not found");
    const slug = slugify(name);
    if (!slug) throw new Error("Environment name must contain letters or digits");
    const taken = await prisma.environment.findFirst({
        where: { projectId: environment.projectId, slug, id: { not: environmentId } },
        select: { id: true }
    });
    await prisma.environment.update({
        where: { id: environmentId },
        data: { name, slug: taken ? undefined : slug }
    });
}

/**
 * Choose how an environment's services see each other. Stored only: a running
 * container keeps the networks it was started on, so the choice reaches each
 * service on its next deploy - or all of them at once when the caller deploys the
 * environment straight after, which is what the settings screen offers.
 */
export async function setEnvironmentNetworkMode(
    environmentId: string,
    ownerId: string,
    networkMode: EnvironmentNetworkMode,
    /** The addresses a "limited" one may connect to; left out keeps the list. */
    outgoingHosts?: readonly string[]
): Promise<{ previous: string }> {
    const environment = await prisma.environment.findFirst({
        where: { id: environmentId, project: { ownerId } },
        select: { id: true, networkMode: true }
    });
    if (!environment) throw new Error("Environment not found");
    const enters = networkMode === "limited" && environment.networkMode !== "limited";
    if (enters) await outgoingRules.assertCanLimit(environmentId);
    await prisma.environment.update({
        where: { id: environmentId },
        data: {
            networkMode,
            ...(outgoingHosts ? { outgoingHosts: JSON.stringify(outgoingHosts) } : {})
        }
    });
    if (environment.networkMode === "limited" && networkMode !== "limited")
        await outgoingRules.leaveOutgoing(environmentId);
    return { previous: environment.networkMode };
}

/** Make one environment the project's default - the one a link with no
 *  environment lands on. Exactly one is default at a time. */
export async function setDefaultEnvironment(environmentId: string, ownerId: string): Promise<void> {
    const environment = await prisma.environment.findFirst({
        where: { id: environmentId, project: { ownerId } },
        select: { id: true, projectId: true }
    });
    if (!environment) throw new Error("Environment not found");
    await prisma.environment.updateMany({
        where: { projectId: environment.projectId },
        data: { isDefault: false }
    });
    await prisma.environment.update({ where: { id: environmentId }, data: { isDefault: true } });
}

/** Just enough of a service to name it in a confirmation or a changeset. */
export async function getApplicationSummary(
    applicationId: string,
    ownerId: string
): Promise<{ id: string; name: string; environmentId: string } | null> {
    return prisma.application.findFirst({
        where: { id: applicationId, environment: { project: { ownerId } } },
        select: { id: true, name: true, environmentId: true }
    });
}

/** The same for a managed database, plus the project it sits in - resolved
 *  without an owner filter because the caller authorizes on the project id it
 *  gets back, rather than assuming who owns it. */
export async function getDatabaseSummary(
    databaseId: string
): Promise<{ id: string; name: string; environmentId: string; projectId: string } | null> {
    const row = await prisma.managedDatabase.findUnique({
        where: { id: databaseId },
        select: {
            id: true,
            name: true,
            environmentId: true,
            environment: { select: { projectId: true } }
        }
    });
    return row
        ? {
              id: row.id,
              name: row.name,
              environmentId: row.environmentId,
              projectId: row.environment.projectId
          }
        : null;
}

/** Who a volume's resources belong to, and the service it hangs off. The caller
 *  authorizes against that service and then acts as the owner. */
export async function getVolumeOwner(
    volumeId: string
): Promise<{ ownerId: string; applicationId: string | null } | null> {
    const row = await prisma.volume.findUnique({
        where: { id: volumeId },
        select: { applicationId: true, target: { select: { ownerId: true } } }
    });
    return row ? { ownerId: row.target.ownerId, applicationId: row.applicationId } : null;
}

/**
 * Take everything an environment runs off its servers, before the row that
 * describes it goes.
 *
 * Deleting the record only ever deleted the record: the containers stayed up on
 * the host, still serving, still listed under Containers, with nothing left in
 * Polaris able to stop them. Cascading a row is not the same as stopping a
 * process, and this is the difference.
 *
 * Databases go first, children before instances: a logical database is dropped
 * by reaching into its parent's container, so the parent has to still be
 * running when its turn comes. Each service is torn down on its own and a
 * failure is logged rather than thrown - a server that is unreachable must not
 * leave the project undeletable, and an operator who is told nothing about a
 * container that outlived its project is exactly where this started.
 */
async function tearDownEnvironment(environmentId: string, ownerId: string): Promise<void> {
    // Whatever of it sits in the recycle bin goes too: its data is on the same
    // servers, and the rows are about to cascade away with the environment.
    await prisma.application.updateMany({
        where: { environmentId },
        data: { binnedAt: null, binnedById: null }
    });
    await prisma.managedDatabase.updateMany({
        where: { environmentId },
        data: { binnedAt: null, binnedById: null }
    });
    const [databases, applications] = await Promise.all([
        prisma.managedDatabase.findMany({
            where: { environmentId },
            // Non-null parents first: a child is dropped inside its instance.
            orderBy: { parentId: "desc" },
            select: { id: true }
        }),
        prisma.application.findMany({ where: { environmentId }, select: { id: true } })
    ]);
    // Cycle: database-service reaches this module for the deploy queue, so the
    // teardown it owns is resolved at call time rather than at load.
    const { deleteDatabase } = await import("./database-service");
    for (const database of databases) {
        await deleteDatabase(database.id, ownerId).catch((error: unknown) => {
            console.error(`deploy: could not remove database ${database.id}:`, error);
        });
    }
    for (const application of applications) {
        await deleteApplication(application.id, ownerId).catch((error: unknown) => {
            console.error(`deploy: could not remove service ${application.id}:`, error);
        });
    }
}

/** Take down everything a project runs, without removing the project itself.
 *  Exported for the cascades that reach a project sideways - deleting the
 *  organization it sits in takes the row with it either way, and the containers
 *  have to come down on that path too. */
export async function tearDownProject(projectId: string, ownerId: string): Promise<void> {
    const environments = await prisma.environment.findMany({
        where: { projectId },
        select: { id: true }
    });
    for (const environment of environments) {
        await tearDownEnvironment(environment.id, ownerId);
    }
}

/** Delete a non-default environment (and everything in it) the owner owns. */
export async function deleteEnvironment(environmentId: string, ownerId: string) {
    const environment = await prisma.environment.findFirst({
        where: { id: environmentId, project: { ownerId } }
    });
    if (!environment) throw new Error("Environment not found");
    if (environment.isDefault) throw new Error("The default environment cannot be deleted");
    await tearDownEnvironment(environmentId, ownerId);
    await prisma.environment.delete({ where: { id: environmentId } });
    await dropGrantsOfGoneDomains().catch(() => undefined);
}

/**
 * Create a project with a default "production" environment.
 *
 * `orgId` is the shelf it lands on, taken from whichever one was open. It is set
 * once and never moved: a project that could change shelves would take its
 * services, its domains and its certificates with it, and the people who could
 * reach it would change underneath a running deployment.
 */
export async function createProject(
    ownerId: string,
    name: string,
    orgId: string | null = null,
    /** How its first environment's services see each other; the column's
     *  default when absent. */
    networkMode?: string
) {
    const slug = slugify(name);
    if (!slug) throw new Error("Project name must contain letters or digits");
    await quota.assertOrgRoom(orgId, "projects");
    return prisma.project.create({
        data: {
            ownerId,
            orgId,
            name,
            slug,
            environments: {
                create: {
                    name: "Production",
                    slug: "production",
                    isDefault: true,
                    ...(networkMode ? { networkMode } : {})
                }
            }
        },
        include: { environments: true }
    });
}

/** Delete a project the caller owns, and take down everything it was running.
 *  Being an admin on somebody else's project is enough to change everything in it
 *  and deliberately not enough to remove it, so a non-owner is told plainly
 *  rather than getting a silent no-op. */
export async function deleteProject(projectId: string, ownerId: string) {
    const project = await prisma.project.findFirst({
        where: { id: projectId, ownerId },
        select: { id: true }
    });
    if (!project) throw new Error("Only the project's owner can delete it");
    await tearDownProject(projectId, ownerId);
    await prisma.project.delete({ where: { id: projectId } });
    await dropSubjectHooks(projectSubject(projectId)).catch(() => undefined);
    await dropGrantsOfGoneDomains().catch(() => undefined);
}

export interface CreateApplicationInput {
    environmentId: string;
    targetId: string;
    name: string;
    sourceType: string;
    sourceConfig: Record<string, unknown>;
    /** Track the branch and redeploy on new commits (default for git sources). */
    autoDeploy?: boolean;
    deployBranch?: string | null;
    /** Keep earlier builds running beside the current one, Railway-style. Comes
     *  from the project's flags, so a project can set the house style once. */
    keepReleases?: boolean;
    /** Publish the container port on the host's interfaces. Required, with no
     *  default, so every way a service is made says which it is: closed is what a
     *  firewall should start from, and only a caller that reaches the service by
     *  its host port - a catalog install, a game server, the mail server Polaris
     *  manages over it - opens it. A default of "open" is how a cloned or migrated
     *  service came up exposed when the one it copied was not. */
    publishPort: boolean;
    /** Start with the security headers that go in front of any app without
     *  breaking it (HSTS, no sniffing, a sane referrer, same-site framing - see
     *  `recommended` in core's edge config). For what somebody deploys; a catalog
     *  app or a template another page may embed starts with none, as every
     *  service made before this did. */
    safeHeaders?: boolean;
    /** How it builds: commands and settings picked up from the repository. */
    buildConfig?: Record<string, unknown>;
    /** How many copies run, from a config file that said. */
    replicas?: number;
}

export async function createApplication(ownerId: string, input: CreateApplicationInput) {
    // Confirm the environment and target belong to the owner before creating.
    const environment = await prisma.environment.findFirst({
        where: { id: input.environmentId, project: { ownerId } }
    });
    if (!environment) throw new Error("Environment not found");
    const target = await prisma.deployTarget.findFirst({ where: { id: input.targetId, ownerId } });
    if (!target) throw new Error("Deploy target not found");
    const slug = slugify(input.name);
    if (!slug) throw new Error("Application name must contain letters or digits");
    await quota.assertEnvironmentRoom(input.environmentId, "services");
    const application = await prisma.application.create({
        data: {
            environmentId: input.environmentId,
            targetId: input.targetId,
            name: input.name,
            slug,
            sourceType: input.sourceType,
            sourceConfig: JSON.stringify(input.sourceConfig),
            autoDeploy: input.autoDeploy ?? false,
            deployBranch: input.deployBranch ?? null,
            keepReleases: input.keepReleases ?? false,
            publishPort: input.publishPort,
            ...(input.safeHeaders
                ? { edgeConfig: JSON.stringify({ headers: { preset: "recommended" } }) }
                : {}),
            ...(input.buildConfig ? { buildConfig: JSON.stringify(input.buildConfig) } : {}),
            ...(input.replicas ? { replicas: input.replicas } : {})
        }
    });
    // Stack-specific rule packs are decided here, at the one moment the stack is
    // known. Blocking /wp-login.php is a judgment call in general and an obvious one
    // against a Node service, so the pack goes on where that is true rather than
    // instance-wide, where a PHP app would have no way to be exempted from it.
    const presets = applicationDefaultWafPresets(stackHint(input));
    if (presets.length > 0) {
        await prisma.wafRule
            .create({
                data: {
                    scopeType: "application",
                    scopeId: application.id,
                    presets: JSON.stringify(presets)
                }
            })
            // A service that deploys without its default packs is worse than one that
            // does not deploy at all only if nobody says so - the packs are visible
            // and re-enablable on the firewall page either way.
            .catch((error: unknown) => {
                console.warn(
                    `polaris: default firewall packs for ${application.id} were not applied:`,
                    error instanceof Error ? error.message : error
                );
            });
    }
    return application;
}

/** What a service is built from, as a free-form hint for pack selection: the image
 *  reference for an image deploy, the builder/provider for a repo one. */
function stackHint(input: CreateApplicationInput): string {
    const config = input.sourceConfig as Record<string, unknown> | undefined;
    const parts = [
        input.sourceType,
        config?.imageRef,
        config?.provider,
        config?.builder,
        config?.repoUrl
    ];
    return parts.filter((part): part is string => typeof part === "string").join(" ");
}

/**
 * The random hostname this app already holds directly inside a zone, if any. The
 * match is exact by construction - one label under the zone host - because a suffix
 * test alone would treat `app.plr.example.com` as living in the base-domain zone
 * `example.com` and hand back a hostname from a different zone entirely.
 */
async function findRandomDomain(
    applicationId: string,
    zoneHost: string
): Promise<{ id: string; hostname: string; targetPort: number; certResolver: string } | null> {
    const rows = await prisma.domain.findMany({
        where: { applicationId, kind: "random", hostname: { endsWith: `.${zoneHost}` } },
        select: { id: true, hostname: true, targetPort: true, certResolver: true }
    });
    const depth = zoneHost.split(".").length + 1;
    return rows.find((row) => row.hostname.split(".").length === depth) ?? null;
}

/**
 * The free subdomain this app was already given, if any. "auto" and "lan" are the
 * two shapes the generator produces (public name vs LAN-only name), and an app
 * holds at most one - it is the address the service is known by.
 */
async function findAutoDomain(
    applicationId: string
): Promise<{ id: string; hostname: string; targetPort: number; certResolver: string } | null> {
    return prisma.domain.findFirst({
        where: { applicationId, kind: { in: ["auto", "lan"] } },
        orderBy: { createdAt: "asc" },
        select: { id: true, hostname: true, targetPort: true, certResolver: true }
    });
}

/** Whether a hostname is already routed somewhere - including to this same service,
 *  which holds it just as firmly. A zone subdomain is first come, first served. */
async function hostnameTaken(hostname: string): Promise<boolean> {
    const [domains, tunnels] = await Promise.all([
        prisma.domain.count({ where: { hostname } }),
        prisma.wireguardTunnel.count({ where: { hostname } })
    ]);
    return domains + tunnels > 0;
}

/** Why a zone hostname could not be minted at all: no such zone, or one not
 *  verified yet. */
export type ZoneHostnameFailure = ZoneMintFailure;

/**
 * Whether `subdomain` of a zone is free, before any service exists to hold it -
 * the check `checkZoneSubdomain` makes for one name, for a caller (the VPN's
 * control server) that picks its hostname before it is created. `owner` is
 * whose domains it may be taken under.
 */
export async function checkZoneHostname(
    owner: DomainOwner,
    opts: { zoneLabel?: string; subdomain: string }
): Promise<ZoneSubdomainCheck | ZoneMintFailure> {
    const typed = opts.subdomain.trim();
    const minted = await deployHostname(typed, {
        zoneLabel: opts.zoneLabel,
        subdomain: typed,
        owner
    });
    if (minted === "bad-name")
        return { subdomain: typed, hostname: "", available: false, invalid: true };
    if (typeof minted === "string") return minted;
    return {
        subdomain: normalizeZoneName(typed),
        hostname: minted.hostname,
        available: !(await hostnameTaken(minted.hostname))
    };
}

export interface ZoneSubdomainCheck {
    /** The label the field should hold: what was asked for, or a free default. */
    subdomain: string;
    /** The hostname it produces, so the operator sees the whole name. */
    hostname: string;
    available: boolean;
    /** Set when what was typed leaves no usable DNS label. */
    invalid?: boolean;
}

/**
 * Resolve the subdomain of a zone hostname before it is created. With nothing typed
 * it proposes the service's own name - the address people would guess - and falls
 * back to a disambiguated one when that is already answering, so the default offered
 * is always free. With something typed it reports whether that name is still
 * available, which is what lets the field say so while the operator types.
 *
 * A release keeps adding its commit to the right of whichever name is chosen here
 * (see `releaseDomain`), so per-build URLs follow the service's address rather than
 * competing with it.
 */
/**
 * Whose domains a project may take hostnames under.
 *
 * The project's shelf, not the person deploying: a service on an organization's
 * project answers on that organization's domain even when somebody's personal
 * account pressed deploy, and a personal project never reaches a company's names.
 * Read from the project row so it cannot drift from what the shelf actually says.
 */
function domainOwnerOf(project: { ownerId: string; orgId: string | null }): DomainOwner {
    return project.orgId
        ? { kind: "org", id: project.orgId }
        : { kind: "user", id: project.ownerId };
}

export async function checkZoneSubdomain(
    applicationId: string,
    ownerId: string,
    opts: { zoneLabel?: string; subdomain?: string }
): Promise<ZoneSubdomainCheck | ZoneMintFailure> {
    const app = await prisma.application.findFirst({
        where: { id: applicationId, environment: { project: { ownerId } } },
        select: {
            slug: true,
            environment: { select: { project: { select: { ownerId: true, orgId: true } } } }
        }
    });
    if (!app) throw new Error("Application not found");
    const owner = domainOwnerOf(app.environment.project);
    const typed = opts.subdomain?.trim() ?? "";
    const base = slugify(app.slug) || "app";
    // The id suffix, not a counter: two services can slug to the same thing, and the
    // fallback has to stay the same name every time this is asked.
    const candidates = typed ? [typed] : [base, `${base}-${shortHash(applicationId, 4)}`];
    let result: ZoneSubdomainCheck = { subdomain: base, hostname: "", available: false };
    for (const candidate of candidates) {
        const minted = await deployHostname(app.slug, {
            zoneLabel: opts.zoneLabel,
            subdomain: candidate,
            owner
        });
        if (minted === "bad-name")
            return { subdomain: typed, hostname: "", available: false, invalid: true };
        if (typeof minted === "string") return minted;
        const taken = await hostnameTaken(minted.hostname);
        result = {
            subdomain: normalizeZoneName(candidate),
            hostname: minted.hostname,
            available: !taken
        };
        if (!taken) break;
    }
    return result;
}

/**
 * Attach a domain to an application. With no hostname the app's free auto
 * subdomain is used - minted the first time and reused unchanged after that, so a
 * redeploy never moves the service to a different address (Traefik + Let's Encrypt
 * serves it); the routing labels take effect on the next deploy. Returns the
 * hostname.
 */
export async function addApplicationDomain(
    applicationId: string,
    ownerId: string,
    opts: {
        hostname?: string;
        targetPort: number;
        cert?: "internal" | "le" | "none";
        /** Mint the hostname in this deploy zone instead of the default one. */
        zoneLabel?: string;
        /** Mint an unguessable hostname rather than one derived from the name. */
        random?: boolean;
        /** The subdomain to take in the zone, instead of one derived from the name. */
        subdomain?: string;
    }
): Promise<string> {
    const app = await prisma.application.findFirst({
        where: { id: applicationId, environment: { project: { ownerId } } },
        include: {
            target: { include: { host: true } },
            environment: { select: { project: { select: { ownerId: true, orgId: true } } } }
        }
    });
    if (!app) throw new Error("Application not found");
    await restorePoints.capture("routes", restorePoints.restoreKeys.routes(applicationId));
    const owner = domainOwnerOf(app.environment.project);
    // A remote-server app's auto domain comes from THAT server - its own wildcard
    // domain, or failing that its IP - and is served by its own edge, never from the
    // Polaris host's, which would point the name at the wrong box.
    const remoteHost = app.target.kind !== "local" ? app.target.host : null;
    const remoteIp = remoteHost?.address?.trim();
    // A typed hostname is written straight into the edge's rule strings, so it is
    // normalized and refused here if it is not one - a stray quote or backtick in a
    // domain was a routing file the edge would refuse to load, for every service.
    let hostname: string | undefined;
    if (opts.hostname?.trim()) {
        const normalized = normalizeDeployHostname(opts.hostname);
        if (!normalized) {
            throw new Error(
                "Use a domain like app.example.com, or *.example.com for every subdomain of it."
            );
        }
        hostname = normalized;
    }
    let kind = "custom";
    // Cert/exposure resolution: a caller-chosen mode wins (e.g. "none" for a domain
    // fronted by a tunnel/proxy that terminates TLS). Otherwise a custom domain gets
    // automatic HTTPS from Let's Encrypt, and a free/LAN subdomain (sslip.io on a
    // private IP, where ACME cannot validate) is served with Caddy's internal CA.
    let certResolver: string = opts.cert ?? "le";
    // A zone hostname is only for services on the Polaris host: the zone's wildcard
    // record points at this box, so a remote server's app would get a name that
    // resolves to the wrong machine. Those take their own server's domain below - and
    // are told so, rather than being handed a different hostname than they asked for
    // (a "random" one that is neither random nor in the zone they named).
    if (!hostname && remoteHost && (opts.zoneLabel !== undefined || opts.random)) {
        throw new Error(
            "This service runs on another server, so it takes that server's own wildcard domain rather than a zone hostname. Set one on the server, or enter a custom domain."
        );
    }
    if (!hostname && (opts.zoneLabel !== undefined || opts.random)) {
        const minted = await deployHostname(app.slug, {
            zoneLabel: opts.zoneLabel,
            random: opts.random,
            subdomain: opts.subdomain,
            owner
        });
        if (minted === "bad-name") {
            throw new Error("Use letters, digits and dashes for the subdomain.");
        }
        if (minted === "no-domain") {
            throw new Error(
                "No domain is configured yet. Run the guided setup under Domains first."
            );
        }
        if (minted === "unverified") {
            throw new Error(
                "That domain has not been seen working yet. Run the DNS check under Domains, then add the domain."
            );
        }
        if (minted === "unknown-zone") {
            throw new Error(
                "That zone no longer exists. Pick another one, or add it back under Domains."
            );
        }
        // A random name is meant to be unguessable, not new on every click: minting a
        // fresh one each time would pile up a Domain row, an edge route and a
        // certificate request per press, with nothing saying which is the real URL.
        const existing = opts.random
            ? await findRandomDomain(applicationId, minted.zoneHost)
            : null;
        if (existing) {
            // The operator may have changed the port since; the reused name should
            // serve what they just asked for rather than silently keeping the old one.
            if (
                existing.targetPort !== opts.targetPort ||
                existing.certResolver !== (opts.cert ?? "le")
            ) {
                await prisma.domain.update({
                    where: { id: existing.id },
                    data: { targetPort: opts.targetPort, certResolver: opts.cert ?? "le" }
                });
                await syncAppRoutes().catch(() => undefined);
            }
            return existing.hostname;
        }
        hostname = minted.hostname;
        // Marked distinctly so the next random request finds exactly this row, and
        // never a name derived from the service (which must keep its own hostname).
        // A name straight on the base domain gets a kind of its own: it rides no
        // wildcard, so its record was written for this exact hostname and nothing
        // may derive another name from it - a per-release variant would be a
        // hostname that resolves nowhere and an ACME order that cannot complete,
        // once per build.
        kind = opts.random ? "random" : isBaseZoneKey(opts.zoneLabel) ? "base" : "auto";
        if (!opts.cert) certResolver = "le";
    }
    if (!hostname) {
        // The free subdomain an app already holds is the address people have saved,
        // linked and bookmarked, so it is minted ONCE and reused from then on. The
        // resolution below reads live network state (public IP, mode, whether a zone
        // has been proven), all of which move over an install's life - re-deriving it
        // on a later deploy would hand the same service a second, different name and
        // quietly change what it answers on. Port and certificate still follow what
        // the caller asked for, as when a random name is reused.
        const pinned = await findAutoDomain(applicationId);
        if (pinned) {
            const wantedCert = opts.cert ?? pinned.certResolver;
            if (pinned.targetPort !== opts.targetPort || pinned.certResolver !== wantedCert) {
                await prisma.domain.update({
                    where: { id: pinned.id },
                    data: { targetPort: opts.targetPort, certResolver: wantedCert }
                });
                await syncAppRoutes().catch(() => undefined);
            }
            return pinned.hostname;
        }
        // The network mode decides the auto domain: a wildcard/public setup mints a
        // real internet-reachable name with Let's Encrypt; otherwise a LAN-only
        // sslip.io name (kind "lan") - so the app never gets a subdomain that
        // silently fails off the network; the UI labels it and offers public setup.
        const plan = await resolveAutoDomain(
            app.slug,
            remoteHost ? { ip: remoteIp ?? "", wildcard: remoteHost.wildcardDomain } : undefined,
            async (candidate) => !(await hostnameTaken(candidate))
        );
        if (!plan) {
            throw new Error(
                remoteHost
                    ? "This server is reached by name and has no wildcard domain, so there is no subdomain to generate. Set one on the server, or enter a custom domain."
                    : "No public IP is configured for free subdomains. Set one in Domains settings, or enter a custom domain."
            );
        }
        hostname = plan.hostname;
        kind = plan.kind;
        if (!opts.cert) certResolver = plan.cert;
    }
    // A tunnel URL (Cloudflare quick tunnel, ngrok) is already exposed by its own
    // tunnel; adding it as a domain only creates an inert edge route (inbound traffic
    // reaches the tunnel provider, not this edge) and, with Let's Encrypt, a failing
    // ACME loop - and it shows up as a duplicate of the live tunnel link. Reject it.
    if (isTunnelHostname(hostname)) {
        throw new Error(
            "That is a tunnel URL - it is already exposed by its tunnel, so it can't be added as a domain."
        );
    }
    // Idempotent: re-adding the same domain to the same app is a no-op, not an error
    // (the auto free subdomain is deterministic, so "Add domain" would hit this).
    // "No-op" is about the row, not its settings, though: re-adding after changing the
    // target port is how an operator re-points a domain, and returning the hostname
    // with the old port still routed reports success for something that did not happen.
    const existing = await prisma.domain.findFirst({
        where: { hostname, applicationId },
        select: { id: true, targetPort: true, certResolver: true }
    });
    if (existing) {
        if (existing.targetPort !== opts.targetPort || existing.certResolver !== certResolver) {
            await prisma.domain.update({
                where: { id: existing.id },
                data: { targetPort: opts.targetPort, certResolver }
            });
        }
        await syncAppRoutes().catch(() => undefined);
        return hostname;
    }
    if (await prisma.wireguardTunnel.findUnique({ where: { hostname }, select: { id: true } })) {
        throw new Error(`${hostname} is already in use by another service.`);
    }
    try {
        await prisma.domain.create({
            data: { applicationId, hostname, kind, targetPort: opts.targetPort, certResolver }
        });
    } catch (caught) {
        // Never surface a raw Prisma error to the UI. The only expected failure is a
        // duplicate hostname (the unique constraint), which gets a plain message.
        if (caught && typeof caught === "object" && "code" in caught && caught.code === "P2002") {
            throw new Error(`${hostname} is already in use by another service.`);
        }
        throw new Error("Could not add the domain.");
    }
    await syncAppRoutes().catch(() => undefined);
    // A LAN name served by the internal CA needs the leaf to cover it, so reissue the
    // cert to include the new hostname (best-effort; ACME/public domains are unaffected).
    if (certResolver === "internal") void ensureLocalCa().catch(() => undefined);
    return hostname;
}

/**
 * Regenerate every edge's dynamic routing config from the enabled application
 * domains, grouped by the server each app runs on (its own edge). The Polaris
 * host's local edge is written through LocalRouter; each hostname routes to the
 * app's published host port, so the edge needs no per-container labels and
 * reflects a domain being added, removed, enabled, or disabled the instant this
 * runs (Traefik watches the file). HTTPS is automatic: Let's Encrypt for a custom
 * domain, the edge's default cert for a free/LAN subdomain, plain HTTP for a
 * domain fronted by a tunnel. Best-effort - no address for the host just leaves
 * routing unchanged.
 *
 * That address is the host as the edge container reaches it, not the LAN address
 * the box holds (see `localDialHost`): a route written against a lease is a route
 * that 502s every time the lease moves or the interface carrying it drops.
 *
 * A remote-server app is served by that server's OWN edge (so the control plane is
 * never in its request path); pushing config to a remote edge over SSH is the
 * next phase, so those domains are not routed through the local edge here - they
 * are logged instead of being silently funneled through Polaris (a SPOF).
 */
/**
 * What a hostname's port is derived from. A release hostname keeps pointing at the
 * build it names, for as long as that build is kept. The service's own domains
 * follow whichever release is current - which is how the address stays put while
 * what answers on it moves - and fall back to the service itself for a service
 * that does not keep its releases side by side.
 */
function dialTarget(
    domain: {
        applicationId: string;
        deploymentId: string | null;
        application: { currentDeploymentId: string | null };
    },
    isolated: ReadonlySet<string>
): string {
    if (domain.deploymentId) return domain.deploymentId;
    const current = domain.application.currentDeploymentId;
    return deployReleases.portSubject(
        domain.applicationId,
        current ? { id: current, isolated: isolated.has(current) } : null
    );
}

/**
 * Choose who answers a service's addresses, and re-route the edges at once.
 *
 * Set on every domain of the service together: they all point at one service on
 * one machine, and a service half-served here and half-served there is a puzzle
 * rather than a configuration.
 *
 * The sync afterwards is the whole of the change taking effect - one edge stops
 * holding the hostname and the other starts - so it runs here rather than being
 * left to the next deploy.
 */
export async function setApplicationServedBy(
    applicationId: string,
    ownerId: string,
    servedBy: "server" | "polaris"
): Promise<void> {
    const app = await prisma.application.findFirst({
        where: { id: applicationId, environment: { project: { ownerId } } },
        select: { id: true, publishPort: true, target: { select: { kind: true } } }
    });
    if (!app) throw new Error("Application not found");
    // This edge reaches another server's service on the port that server publishes
    // for it; a service kept off its host's interfaces has none to reach.
    if (servedBy === "polaris" && app.target.kind !== "local" && !app.publishPort) {
        throw new Error(
            "This service is kept off its server's own address, so Polaris cannot reach it to serve it. Open its port under Networking first."
        );
    }
    await prisma.domain.updateMany({ where: { applicationId: app.id }, data: { servedBy } });
    await syncAppRoutes();
}

/** What a service's edge settings screen needs: the settings, and the facts that
 *  decide which of them can be changed. */
export interface EdgeSettingsView {
    readonly config: AppEdgeConfig;
    readonly publishPort: boolean;
    /** Whether the flood check has the service marked right now, for "auto". */
    readonly flooded: boolean;
    /** Installed from the catalog: Polaris itself reaches those on their port. */
    readonly catalog: boolean;
    /** Runs on another server whose domains are served through this edge. */
    readonly servedThroughPolaris: boolean;
    /** Runs on the machine Polaris runs on. */
    readonly local: boolean;
}

export async function getApplicationEdgeSettings(
    applicationId: string,
    ownerId: string
): Promise<EdgeSettingsView> {
    const app = await prisma.application.findFirst({
        where: { id: applicationId, environment: { project: { ownerId } } },
        select: {
            id: true,
            edgeConfig: true,
            publishPort: true,
            target: { select: { kind: true } },
            domains: { where: { servedBy: "polaris" }, select: { id: true }, take: 1 }
        }
    });
    if (!app) throw new Error("Application not found");
    const catalog = await prisma.installedApp.findFirst({
        where: { applicationId, status: { not: "removed" } },
        select: { id: true }
    });
    return {
        // The passwords have a card of their own, and their hashes stay here.
        config: { ...parseAppEdgeConfig(app.edgeConfig), password: null, reserve: null },
        // Closed already when the release that closes it is on its way.
        publishPort: app.publishPort && !(await closingInFlight(app.id)),
        flooded: (await floodedServices()).has(app.id),
        catalog: Boolean(catalog),
        servedThroughPolaris: app.target.kind !== "local" && app.domains.length > 0,
        local: app.target.kind === "local"
    };
}

/**
 * Save what the edge does in front of a service, and put it in force at once.
 *
 * Both edges take it without a deploy: the local one from the file this rewrites, and a
 * remote server's from the routes pushed to it in the same pass. A remote server's
 * container labels catch up on its next deploy, which only matters if Polaris is never
 * reachable from it again.
 */
export async function setApplicationEdgeConfig(
    applicationId: string,
    ownerId: string,
    config: AppEdgeConfig
): Promise<void> {
    const app = await prisma.application.findFirst({
        where: { id: applicationId, environment: { project: { ownerId } } },
        select: { id: true, edgeConfig: true }
    });
    if (!app) throw new Error("Application not found");
    // How traffic is spread over copies and releases is set from Scaling and from
    // the deployments, and what visitors read from its own cards, not from this
    // screen, so what those saved is kept.
    const stored = parseAppEdgeConfig(app.edgeConfig);
    const next = {
        ...appEdgeConfigSchema.parse(config),
        balancing: stored.balancing,
        canary: stored.canary,
        maintenance: stored.maintenance,
        downPage: stored.downPage,
        password: stored.password,
        reserve: stored.reserve
    };
    await prisma.application.update({
        where: { id: app.id },
        data: { edgeConfig: JSON.stringify(next) }
    });
    await syncAppRoutes();
}

/**
 * Open or close a service's port on the host's own interfaces.
 *
 * Closed, the service is reached through the edge and nothing else - no IP and port on
 * the LAN, nothing a forwarded router port could expose by accident. The route switches
 * at once; the port itself only opens or closes when the container is recreated, so a
 * deployed service is redeployed here rather than left half-way between the two.
 *
 * Refused for a catalog install, which Polaris itself reaches on that port (a game is
 * joined by address, a bridge is called by the dashboard), and for a service on another
 * server whose domains this edge serves, which it can only reach on that server's port.
 */
export async function setApplicationPublishPort(
    applicationId: string,
    ownerId: string,
    publish: boolean,
    actorId: string | null
): Promise<{ redeployed: boolean }> {
    const view = await getApplicationEdgeSettings(applicationId, ownerId);
    if (!publish && view.catalog) {
        throw new Error("Polaris reaches this installed app on its port, so it has to stay open.");
    }
    if (!publish && view.servedThroughPolaris) {
        throw new Error(
            "Polaris serves this service's domains from here and reaches it on its server's port. Switch its domains to be served by its own server first."
        );
    }
    // Opened again while the release that closes it is still on its way, the two
    // would race: whichever is promoted last decides what the service runs.
    if (publish && view.local && (await closingInFlight(applicationId))) {
        throw new Error(
            "This service's port is closing. Open it again once that deploy has finished."
        );
    }
    if (view.publishPort === publish) {
        await prisma.application.update({
            where: { id: applicationId },
            data: { publishPortChosen: publish }
        });
        return { redeployed: false };
    }
    // Closing the port of a running service on this machine is a change-over, not
    // a switch: the setting flips when the release without the port is promoted
    // (`promoteRelease`). Flipped now, every route written while that release
    // starts would dial a container by a name the running one may not answer on -
    // it was started published, off the proxy network - and the service would be
    // down for the length of the deploy. A deploy that fails leaves it as it was.
    if (!publish && view.local) {
        const live = await prisma.application.update({
            where: { id: applicationId },
            data: { publishPortChosen: false },
            select: { currentDeploymentId: true, desiredState: true }
        });
        if (live.currentDeploymentId && live.desiredState !== "stopped") {
            await restartFromKeptImage(applicationId, ownerId, actorId, "settings", undefined, {
                closePort: true
            });
            return { redeployed: true };
        }
    }
    const app = await prisma.application.update({
        where: { id: applicationId },
        data: { publishPort: publish, publishPortChosen: publish },
        select: { currentDeploymentId: true, desiredState: true }
    });
    await syncAppRoutes();
    if (view.local) await repointConnectors(applicationId, ownerId);
    // A stopped service takes it when somebody starts it.
    if (!app.currentDeploymentId || app.desiredState === "stopped") return { redeployed: false };
    // The port only changes when the container is recreated, and recreated is
    // all it needs: the live release is started again rather than rebuilt.
    await restartFromKeptImage(applicationId, ownerId, actorId, "settings");
    return { redeployed: true };
}

/**
 * Point a service's running tunnel connectors at where it can be reached now.
 *
 * An ngrok connector carries its origin in its own command, and a managed Cloudflare
 * tunnel carries it in the account's ingress, so neither follows a port being opened
 * or closed on its own. A connector somebody set up by hand in their own Cloudflare
 * account is theirs to point, and is left alone. Best-effort: the port change has
 * already happened, and a connector that could not be moved is said in the log rather
 * than thrown over it.
 */
async function repointConnectors(applicationId: string, ownerId: string): Promise<void> {
    const [ngrok, named] = await Promise.all([
        import("./deploy/ngrok-tunnel-service"),
        import("./deploy/named-tunnel-service")
    ]);
    try {
        if ((await ngrok.getNgrokTunnelStatus(applicationId, ownerId)).running) {
            await ngrok.startNgrokTunnel(applicationId, ownerId);
        }
        const status = await named.getNamedTunnelStatus(applicationId, ownerId);
        if (status.managed && status.enabled) {
            await named.setNamedTunnelEnabled(applicationId, ownerId, true);
        }
    } catch (error) {
        console.warn(
            `polaris: a tunnel for ${applicationId} could not be re-pointed after its port changed:`,
            error instanceof Error ? error.message : error
        );
    }
}

/**
 * Write every edge's routes from the records: this machine's file, and the routes
 * pushed to each server that runs a service. Says which servers' edges could not
 * be reached, so a change-over that depends on one taking the new route can keep
 * the old release serving instead of taking down the only one the edge still
 * dials. A failure to write this machine's own file throws.
 *
 * Once an edge has taken the routes, a release a change-over kept running only
 * because its edge could not be told before is retired here (`retireHeldReleases`).
 * `retireHeld: false` skips that: a dashboard booting beside the one it replaces
 * cannot see that one's promotions in flight, and the releases they are draining
 * are not its to take down.
 *
 * `force` rewrites this machine's file even when it already holds these routes, for a
 * repair of an edge that is not serving what the file says.
 */
export async function syncAppRoutes(
    options: { readonly retireHeld?: boolean; readonly force?: boolean } = {}
): Promise<{ readonly unreachedHosts: ReadonlySet<string> }> {
    const result = await publishAppRoutes(options.force);
    if (options.retireHeld === false) return result;
    await retireHeldReleases(result.unreachedHosts).catch((error) => {
        console.error("polaris: could not retire the releases an edge was moved off:", error);
    });
    return result;
}

/** What the edge reads of a service to route one of its hostnames. */
const ROUTE_APP_SELECT = {
    slug: true,
    keepReleases: true,
    currentDeploymentId: true,
    publishPort: true,
    edgeConfig: true,
    sourceType: true,
    sourceConfig: true,
    replicas: true,
    asleepSince: true,
    target: { select: { kind: true, hostId: true, runtime: true } },
    environment: {
        select: { pullRequest: true, project: { select: { slug: true, ownerId: true } } }
    }
} as const satisfies Prisma.ApplicationSelect;

/** What the edge reads of a hostname to route it. */
const ROUTE_DOMAIN_SELECT = {
    id: true,
    hostname: true,
    pathPrefix: true,
    privateAccess: true,
    certResolver: true,
    targetPort: true,
    portPinned: true,
    servedBy: true,
    applicationId: true,
    deploymentId: true,
    application: { select: ROUTE_APP_SELECT }
} as const satisfies Prisma.DomainSelect;

type RouteDomain = Prisma.DomainGetPayload<{ select: typeof ROUTE_DOMAIN_SELECT }>;

/**
 * The routes a DNS cutover stages: each open cutover's hostname, routed to the
 * service it is moving to, on that service's edge. Only where the two services sit
 * behind different edges - behind one, two routers for one name would collide, and
 * the cutover moves the route itself instead (see lib/deploy/dns-cutover.ts).
 */
async function stagedCutoverRoutes(rows: readonly RouteDomain[]): Promise<RouteDomain[]> {
    const staged = (
        await prisma.dnsCutover.findMany({
            where: { openKey: { not: null } },
            select: { domainId: true, targetApplicationId: true, phase: true, mode: true }
        })
    ).filter((entry) =>
        dnsCutover.stagesRoute(dnsCutover.readMode(entry.mode), dnsCutover.readPhase(entry.phase))
    );
    if (staged.length === 0) return [];
    const targets = new Map(
        (
            await prisma.application.findMany({
                where: { id: { in: staged.map((entry) => entry.targetApplicationId) } },
                select: { id: true, domains: { select: { targetPort: true } }, ...ROUTE_APP_SELECT }
            })
        ).map((app) => [app.id, app])
    );
    return dnsCutover.stagedRoutes(rows, staged, targets).map(({ row, target }) => ({
        ...row,
        applicationId: target.id,
        deploymentId: null,
        portPinned: false,
        targetPort: containerPortOf(target),
        application: target
    }));
}

/**
 * The routes a server move leaves behind: each address of a service that has moved,
 * on the edge of the server its old copy still answers on. Only where the two
 * servers have edges of their own - behind one, the address already follows the new
 * copy (see lib/server-moves).
 */
async function leavingRoutes(rows: readonly RouteDomain[]): Promise<RouteDomain[]> {
    return routesAt(rows, await serverMoves.leavingCopies());
}

/** The routes of releases that answer somewhere besides their service's own server. */
async function routesAt(
    rows: readonly RouteDomain[],
    held: readonly {
        readonly applicationId: string;
        readonly targetId: string;
        readonly deploymentId: string;
    }[]
): Promise<RouteDomain[]> {
    if (held.length === 0) return [];
    const copies = new Map<string, (typeof held)[number][]>();
    for (const copy of held)
        copies.set(copy.applicationId, [...(copies.get(copy.applicationId) ?? []), copy]);
    const targets = new Map(
        (
            await prisma.deployTarget.findMany({
                where: { id: { in: held.map((copy) => copy.targetId) } },
                select: { id: true, kind: true, hostId: true, runtime: true }
            })
        ).map(({ id, ...target }) => [id, target])
    );
    return rows.flatMap((row) => {
        if (row.deploymentId) return [];
        return (copies.get(row.applicationId) ?? []).flatMap((copy) => {
            const target = targets.get(copy.targetId);
            if (!target) return [];
            if (
                dnsCutover.edgeKey(target, row.servedBy) ===
                dnsCutover.edgeKey(row.application.target, row.servedBy)
            )
                return [];
            return [
                {
                    ...row,
                    application: {
                        ...row.application,
                        target,
                        currentDeploymentId: copy.deploymentId
                    }
                }
            ];
        });
    });
}

/** The VPN control servers' application ids, whose routes carry no firewall
 *  rule. Empty when it is off, or when the read fails: a failure here must not
 *  cost the rest of the edge its routes. */
async function vpnEngineApplicationIds(): Promise<ReadonlySet<string>> {
    // One at most: the engine is an instance-wide singleton. Awaited inside a
    // try rather than chained on `.catch`, so a lookup that throws before it
    // returns a promise is caught too.
    try {
        const row = await prisma.installedApp.findFirst({
            where: { catalogId: VPN_ENGINE_APP, status: { not: "removed" } },
            select: { applicationId: true }
        });
        return new Set(row?.applicationId ? [row.applicationId] : []);
    } catch {
        return new Set();
    }
}

type Published = { readonly unreachedHosts: ReadonlySet<string> };

/** The longest a write waits for the one before it. */
const PUBLISH_WAIT_MS = 30_000;

let publishing: Promise<unknown> | null = null;
let nextPublish: { force: boolean; readonly done: Promise<Published> } | null = null;

/**
 * Write the edges' routes, one write at a time.
 *
 * A write reads every route and then stores them, so two at once could leave the
 * older reading on the edge - dialing a release that is about to be retired. Whoever
 * asks while one runs is answered by a single write that starts after it, and so has
 * read what they changed; ten services promoted together cost two writes, not ten.
 *
 * A write also reaches the other servers, and one that hangs there must not hold every
 * address on this machine: past `PUBLISH_WAIT_MS` the next goes ahead regardless.
 */
function publishAppRoutes(force = false): Promise<Published> {
    if (nextPublish) {
        nextPublish.force ||= force;
        return nextPublish.done;
    }
    const write = (asked: boolean): Promise<Published> => {
        const done = writeAppRoutes(asked);
        const over = (): void => {
            if (publishing === done) publishing = null;
        };
        publishing = done;
        done.then(over, over);
        return done;
    };
    if (!publishing) return write(force);
    const begin = (): Promise<Published> => {
        const asked = nextPublish?.force ?? force;
        nextPublish = null;
        return write(asked);
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const waited = new Promise<void>((resolve) => {
        timer = setTimeout(resolve, PUBLISH_WAIT_MS);
        timer.unref?.();
    });
    const done = Promise.race([publishing.catch(() => undefined), waited])
        .finally(() => clearTimeout(timer))
        .then(begin);
    nextPublish = { force, done };
    return done;
}

async function writeAppRoutes(force: boolean): Promise<Published> {
    const rows = await prisma.domain.findMany({
        where: { enabled: true },
        select: ROUTE_DOMAIN_SELECT
    });
    // A hostname in the middle of a DNS cutover is also routed on the edge of the
    // service it is moving to, so that service answers whoever the new record has
    // reached while the old one keeps serving the rest.
    // A failure to read them never costs the rest of the edge its routes.
    const staged = await stagedCutoverRoutes(rows).catch((error: unknown) => {
        console.error("polaris: the routes of domains being moved could not be read:", error);
        return [];
    });
    // And one whose service is moving servers stays routed on the edge of the
    // server it left, for whoever DNS still leads there.
    const leaving = await leavingRoutes(rows).catch((error: unknown) => {
        console.error("polaris: the routes of services being moved could not be read:", error);
        return [];
    });
    // And one that runs on several servers is routed on the edge of each.
    const elsewhere = await serviceServers.otherServers().catch((error: unknown) => {
        console.error("polaris: the other servers of services could not be read:", error);
        return [];
    });
    // What runs here is answered by this machine's edge whatever its addresses say, and
    // by the edge of each other server it runs on.
    const own = rows.map((row) =>
        row.application.target.kind === "local" ? { ...row, servedBy: "server" } : row
    );
    const spread = await routesAt(own, elsewhere).catch((error: unknown) => {
        console.error("polaris: the routes of services on several servers failed:", error);
        return [];
    });
    const domains = [...rows, ...staged, ...leaving, ...spread];
    // While a service is stopped for its last files its visitors are handed to its new
    // server, where they wait until it answers (see lib/private-paths).
    const { openFronts } = await import("@/lib/private-paths/service");
    const fronts = await openFronts().catch((error: unknown) => {
        console.error("polaris: the visitors being handed over could not be read:", error);
        return [];
    });
    // What each service asks of the edge, read once per service rather than per
    // hostname, and which services are under the flood check's challenge right now.
    const flooded = await floodedServices();
    // The VPN's control server is published with nothing in front of it: its
    // clients speak the control protocol, which no challenge or guard page can
    // be answered in (see lib/vpn/edge.ts).
    const machineProtocol = await vpnEngineApplicationIds();
    const edgeOf = new Map<string, EdgeRouteFields>();
    for (const domain of domains) {
        if (edgeOf.has(domain.applicationId)) continue;
        const edge = parseAppEdgeConfig(domain.application.edgeConfig);
        edgeOf.set(domain.applicationId, {
            edge,
            challenge: machineProtocol.has(domain.applicationId)
                ? false
                : await challengeActive(domain.applicationId, edge.challenge, flooded),
            maintenance: machineProtocol.has(domain.applicationId)
                ? undefined
                : guardMaintenance(edge.maintenance, Date.now()),
            appHostnames: domains
                .filter((other) => other.applicationId === domain.applicationId)
                .map((other) => normalizeDeployHostname(other.hostname) ?? other.hostname)
        });
    }
    // The serving releases, one query for the whole edge rather than one per domain:
    // which run in a project of their own, and so publish on a port of their own, and
    // how many copies each was started with.
    const serving = new Map(
        (
            await prisma.deployment.findMany({
                where: {
                    id: {
                        in: domains
                            .map((domain) => domain.application.currentDeploymentId)
                            .filter((id) => id !== null)
                    }
                },
                select: {
                    id: true,
                    isolated: true,
                    cutover: true,
                    replicas: true,
                    serverCopies: true
                }
            })
        ).map((deployment) => [deployment.id, deployment])
    );
    // A change-over release answers to the service's own names, so it is reached the
    // way the service always was.
    const isolated = new Set(
        [...serving.values()].filter((row) => row.isolated && !row.cutover).map((row) => row.id)
    );
    // The kept releases a share of traffic is sent to, and only while each is a
    // kept release still running: a canary that was retired, promoted or taken down
    // routes nothing, whatever the setting still says.
    const canaryIds = [...edgeOf.values()].flatMap((fields) =>
        fields.edge?.canary ? [fields.edge.canary.deploymentId] : []
    );
    const liveCanaries = new Set(
        canaryIds.length === 0
            ? []
            : (
                  await prisma.deployment.findMany({
                      where: {
                          id: { in: canaryIds },
                          status: "running",
                          isolated: true,
                          cutover: false
                      },
                      select: { id: true }
                  })
              ).map((row) => row.id)
    );
    const localIp = await localDialHost();
    // Everything this machine's own edge answers for: the apps that run here, plus
    // any remote app whose domain was deliberately pointed at Polaris instead of at
    // its own server - which is what somebody chooses for a machine that cannot
    // hold a public address of its own.
    const localDomains = domains.filter(
        (domain) => domain.application.target.kind === "local" || domain.servedBy === "polaris"
    );
    // Served by the server the app runs on, by that server's own edge. Polaris
    // pushes the configuration and is not in the request path, which is the whole
    // reason a remote app keeps answering while the control plane is off.
    const remoteDomains = domains.filter(
        (domain) =>
            domain.application.target.kind !== "local" &&
            domain.application.target.hostId &&
            domain.servedBy !== "polaris"
    );
    // Where this edge dials for a remote app it was asked to front. Read once for
    // the whole sync rather than per domain.
    const throughPolaris = localDomains.filter((domain) => domain.application.target.hostId);
    const sharedOut = await serviceServers.sharedOutBy(throughPolaris, elsewhere, localIp).catch(
        (error: unknown) => {
            console.error("polaris: a service was not shared out over its servers:", error);
            return new Map<string, string[]>();
        }
    );
    const serverAddress = new Map<string, string>();
    if (throughPolaris.length > 0) {
        const hosts = await prisma.host.findMany({
            where: {
                id: {
                    in: [
                        ...new Set(
                            throughPolaris
                                .map((domain) => domain.application.target.hostId)
                                .filter((id): id is string => Boolean(id))
                        )
                    ]
                }
            },
            select: { id: true, address: true }
        });
        for (const host of hosts) serverAddress.set(host.id, host.address);
    }
    const localRoutes: AppRoute[] = [];
    if (localIp) {
        // Quick-tunnel traffic must traverse the edge too, or its requests never reach
        // the access log the HTTP Logs view reads. Route each live tunnel's internal host
        // to the app over plain HTTP (TLS is terminated at Cloudflare's edge, ahead of the
        // tunnel).
        const tunnelAppIds = await quickTunnelAppIds();
        const localTunnelApps =
            tunnelAppIds.length > 0
                ? await prisma.application.findMany({
                      where: { id: { in: tunnelAppIds }, target: { kind: "local" } },
                      select: {
                          id: true,
                          slug: true,
                          publishPort: true,
                          asleepSince: true,
                          currentDeploymentId: true,
                          sourceType: true,
                          sourceConfig: true,
                          edgeConfig: true,
                          environment: {
                              select: { pullRequest: true, project: { select: { slug: true } } }
                          },
                          domains: { select: { targetPort: true }, take: 1 }
                      }
                  })
                : [];
        // A tunnel-only service is not in the isolation lookup above, which only
        // asked about services with a domain.
        const tunnelServing = new Map(
            (
                await prisma.deployment.findMany({
                    where: {
                        isolated: true,
                        id: {
                            in: localTunnelApps
                                .map((app) => app.currentDeploymentId)
                                .filter((id): id is string => id !== null)
                        }
                    },
                    select: { id: true, cutover: true }
                })
            ).map((deployment) => [deployment.id, deployment])
        );
        const tunnelIsolated = new Set(
            [...tunnelServing.values()].filter((row) => !row.cutover).map((row) => row.id)
        );
        // Resolve every route's WAF decision in one batched pair of queries, not a serial
        // round-trip per domain and per tunnel.
        const waf = await resolveWafBatch([
            ...localDomains.map((domain) => domain.applicationId),
            ...localTunnelApps.map((app) => app.id)
        ]);
        const emptyWaf: ResolvedWaf = {
            protections: NO_WAF_PROTECTIONS,
            allowLists: [],
            deny: [],
            requireLogin: false,
            loginAllowLists: [],
            loginDeny: [],
            browserIntegrity: false,
            sqlInjectionProtection: true,
            xssProtection: true,
            emailObfuscation: true,
            frameProtection: true,
            frameAncestors: [],
            frameRules: [],
            presets: [],
            rules: []
        };
        // Where a require-login route sends a visitor to sign in. Resolved once for the
        // whole edge and written into every route, because the guard cannot work it out:
        // it knows the address it was deployed with, and the address Polaris answers on
        // is a setting that changes without redeploying anything.
        const loginUrl = await appBaseUrl();
        const loginKeys = await edgeLoginKeys();
        for (const domain of localDomains) {
            const rule = machineProtocol.has(domain.applicationId)
                ? passthroughWaf
                : (waf.get(domain.applicationId) ?? emptyWaf);
            // A remote app fronted by this edge is dialed on its own machine's
            // address and the port that machine publishes it on. Skipped when the
            // address is not known rather than dialed on this box, which would
            // route somebody's domain at whatever happens to be listening here.
            const remoteHostId = domain.application.target.hostId;
            // A service kept off this host's interfaces publishes no port to dial, so
            // the edge reaches the container by name on the proxy network both are on
            // - the way a remote server's edge always has. Never a kept release, which
            // is reached on its own published port whatever the setting says.
            // The release serving it, by its own name: a change-over release is
            // written in here only once it is promoted (see `edgeDialName`).
            const ownName = deployReleases.edgeDialName(
                deployReleases.serviceRef(
                    domain.application.environment.project.slug,
                    domain.application.slug,
                    domain.applicationId
                ),
                serving.get(domain.application.currentDeploymentId ?? "")
            );
            const front = domain.deploymentId ? null : frontFor(fronts, domain, "local");
            const own =
                !front &&
                !remoteHostId &&
                !domain.deploymentId &&
                !isolated.has(domain.application.currentDeploymentId ?? "");
            // Several copies are each reached by name, published or not: only the
            // first holds the host port.
            const copies = own
                ? copiesOf(
                      domain.application,
                      ownName,
                      serving.get(domain.application.currentDeploymentId ?? "")
                  )
                : undefined;
            // A domain pointed at a port of its own reaches the container by name on
            // that port: the host publishes only the service's own port.
            const pinnedPort = own && domain.portPinned ? domain.targetPort : null;
            // One that also runs elsewhere is shared out over the servers that answer.
            const servers =
                !front && remoteHostId && !domain.deploymentId
                    ? sharedOut.get(domain.applicationId)
                    : undefined;
            const privately =
                own &&
                (!domain.application.publishPort || copies !== undefined || pinnedPort !== null);
            const dialHost = front
                ? front
                : privately
                ? ownName
                : remoteHostId
                  ? (servers?.[0] ?? serverAddress.get(remoteHostId) ?? "")
                  : localIp;
            if (!dialHost) continue;
            localRoutes.push(
                withPrivateAccess(
                    {
                        id: domain.id,
                        hostname: domain.hostname,
                        pathPrefix: domain.pathPrefix ?? undefined,
                        ...edgeOf.get(domain.applicationId),
                        password: passwordAt(domain, edgeOf),
                        certResolver: domain.certResolver,
                        dialHost,
                        dialPort: front
                            ? domain.targetPort
                            : privately
                            ? (pinnedPort ??
                              containerPortOf({ ...domain.application, domains: [domain] }))
                            : hostPortForApp(dialTarget(domain, isolated)),
                        ...balancedOver(
                            copies ?? servers,
                            edgeOf.get(domain.applicationId)?.edge
                        ),
                        ...canaryRoute(
                            edgeOf.get(domain.applicationId)?.edge?.canary,
                            liveCanaries,
                            own ? domain.application.currentDeploymentId : null,
                            localIp
                        ),
                        asleep: domain.application.asleepSince !== null,
                        allowLists: rule.allowLists,
                        deny: rule.deny,
                        presets: rule.presets,
                        rules: rule.rules,
                        requireLogin: rule.requireLogin,
                        loginUrl,
                        loginAllowLists: rule.loginAllowLists,
                        loginDeny: rule.loginDeny,
                        browserIntegrity: rule.browserIntegrity,
                        sqlInjectionProtection: rule.sqlInjectionProtection,
                        xssProtection: rule.xssProtection,
                        protections: rule.protections,
                        clientCertScopes: rule.clientCertScopes,
                        endpointScopes: rule.endpointScopes,
                        emailObfuscation: rule.emailObfuscation,
                        frameAncestors: frameRuleOf(rule),
                        frameRules: rule.frameRules,
                        loginKeys
                    },
                    parsePrivateAccess(domain.privateAccess)
                )
            );
        }
        for (const app of localTunnelApps) {
            const rule = waf.get(app.id) ?? emptyWaf;
            // The same private reach as a domain: by name, where nothing is published.
            const privately =
                !app.publishPort &&
                !isolated.has(app.currentDeploymentId ?? "") &&
                !tunnelIsolated.has(app.currentDeploymentId ?? "");
            const edge = parseAppEdgeConfig(app.edgeConfig);
            localRoutes.push({
                id: `qtunnel-${shortHash(app.id, 8)}`,
                hostname: tunnelHostForApp(app.id),
                certResolver: "none",
                edge,
                challenge: await challengeActive(app.id, edge.challenge, flooded),
                maintenance: guardMaintenance(edge.maintenance, Date.now()),
                password: guardPassword(edge.password, app.environment.pullRequest !== null),
                dialHost: privately
                    ? deployReleases.edgeDialName(
                          deployReleases.serviceRef(app.environment.project.slug, app.slug, app.id),
                          tunnelServing.get(app.currentDeploymentId ?? "")
                      )
                    : localIp,
                dialPort: privately ? containerPortOf(app) : hostPortForApp(app.id),
                asleep: app.asleepSince !== null,
                allowLists: rule.allowLists,
                deny: rule.deny,
                presets: rule.presets,
                rules: rule.rules,
                requireLogin: rule.requireLogin,
                loginUrl,
                loginAllowLists: rule.loginAllowLists,
                loginDeny: rule.loginDeny,
                browserIntegrity: rule.browserIntegrity,
                sqlInjectionProtection: rule.sqlInjectionProtection,
                xssProtection: rule.xssProtection,
                protections: rule.protections,
                clientCertScopes: rule.clientCertScopes,
                endpointScopes: rule.endpointScopes,
                emailObfuscation: rule.emailObfuscation,
                frameAncestors: frameRuleOf(rule),
                frameRules: rule.frameRules,
                loginKeys
            });
        }
    }
    // Protected sites - hostnames hosted elsewhere that the firewall fronts - ride the
    // same file. A failure reading them never costs the deployed services their routes.
    const siteRoutes = await loadSiteRoutes(appBaseUrl, edgeLoginKeys, flooded).catch(
        (error: unknown) => {
            console.error("polaris: the routes of protected sites could not be read:", error);
            return [];
        }
    );
    localRoutes.push(...siteRoutes);
    await new LocalRouter(await deployZoneHosts(), force).sync(localRoutes);
    // Every name this edge now routes gets its address on the tailnet too, through
    // the same routers. Quick-tunnel names are internal and get none, and neither does
    // a name any of whose routes has a rule the tailnet cannot keep. Best-effort and
    // not awaited: it is not this sync's failure, and never holds it up.
    const offTailnet = new Set(
        localRoutes.filter((route) => !holdsOnTailnet(route)).map((route) => route.hostname)
    );
    const tailnetNames = localRoutes
        .filter(
            (route) =>
                !route.id.startsWith("qtunnel-") &&
                !route.id.startsWith("site-") &&
                !offTailnet.has(route.hostname)
        )
        .map((route) => route.hostname);
    // Without the server's own address nothing was routed this pass, which says
    // nothing about which names are gone.
    if (localIp)
        void import("@/lib/tailscale/tailscale-service")
            .then((module) => module.syncTailscaleApps(tailnetNames))
            .catch((error: unknown) =>
                console.error(
                    "polaris: publishing apps on the tailnet failed:",
                    error instanceof Error ? error.message : error
                )
            );
    // After the local edge, and never able to take it down with them: a server that
    // is asleep, moved or refusing a connection is a server whose own edge goes on
    // serving whatever it was already serving, and no reason for the routes on this
    // machine to be left unwritten.
    return { unreachedHosts: await pushRemoteRoutes(remoteDomains, edgeOf, serving, fronts) };
}

/**
 * The canary half of a service's own route: its kept release, reached on the port
 * that release publishes. Nothing when there is no canary, when it is not a kept
 * release still running, when it is the current release itself, or when the route
 * is not the service's own address (`current` null).
 */
function canaryRoute(
    canary: AppEdgeConfig["canary"] | undefined,
    live: ReadonlySet<string>,
    current: string | null,
    localIp: string
): Pick<AppRoute, "canary"> {
    if (!canary || !current || canary.deploymentId === current || !live.has(canary.deploymentId))
        return {};
    return {
        canary: {
            upstream: `http://${localIp}:${hostPortForApp(canary.deploymentId)}`,
            percent: canary.percent
        }
    };
}

/** What an edge dials for a service that is being handed over to its new server, or
 *  null while it answers for itself. Only for the route to where it was: the one to
 *  where it is now needs no way round. */
function frontFor(
    fronts: readonly Front[],
    domain: {
        readonly applicationId: string;
        readonly application: {
            readonly target: { readonly kind: string; readonly hostId: string | null };
        };
    },
    edge: string
): string | null {
    if (fronts.length === 0) return null;
    const { kind, hostId } = domain.application.target;
    const on = kind === "local" ? "local" : hostId;
    return (
        fronts.find(
            (front) =>
                front.applicationId === domain.applicationId &&
                front.edge === edge &&
                front.leaving === on
        )?.host ?? null
    );
}

/** The per-service edge settings a route carries, resolved once per service. */
type EdgeRouteFields = Pick<AppRoute, "edge" | "challenge" | "maintenance" | "appHostnames">;

/**
 * The password one address asks for. A preview is an address of one release, or any
 * address of a copy made for a pull request.
 */
function passwordAt(
    domain: Pick<RoutableDomain, "applicationId" | "deploymentId" | "application">,
    edgeOf: ReadonlyMap<string, EdgeRouteFields>
): AppRoute["password"] {
    return guardPassword(
        edgeOf.get(domain.applicationId)?.edge?.password ?? null,
        domain.deploymentId !== null || domain.application.environment.pullRequest !== null
    );
}

/** One row of the query above, narrowed to what a remote push reads. */
type RoutableDomain = {
    id: string;
    hostname: string;
    pathPrefix: string | null;
    privateAccess: string | null;
    certResolver: string;
    targetPort: number;
    servedBy: string;
    applicationId: string;
    deploymentId: string | null;
    application: {
        slug: string;
        keepReleases: boolean;
        currentDeploymentId: string | null;
        sourceType: string;
        sourceConfig: string;
        replicas: number;
        target: { kind: string; hostId: string | null; runtime: string };
        environment: { pullRequest: number | null; project: { slug: string; ownerId: string } };
    };
};

/**
 * Give every connected server the routes for the apps it runs.
 *
 * The container already carries all of this as Traefik labels, so a service is
 * routed and firewalled by its own server the moment it starts, with nothing
 * pushed and no control plane involved. What this adds is currency: labels are
 * written at deploy time, so until now a domain added afterwards was not served
 * until the next build, and a firewall rule edited on a screen here did not reach
 * that server until somebody happened to redeploy. Pushed configuration is read by
 * the same edge within seconds and ranks above the labels, so both take effect at
 * once - and if this never runs, the labels are still there and still enforcing.
 *
 * Left to the labels on purpose: a hostname pinned to one release, and a service
 * keeping its releases side by side. Both are served by a container this cannot
 * name without guessing, and a guessed upstream is a 502 in place of a working
 * site.
 */
/** The framing rule a route carries: the allowed origins while protection is on,
 *  nothing at all once a scope has switched it off. */
function frameRuleOf(rule: {
    readonly frameProtection: boolean;
    readonly frameAncestors: readonly string[];
}): readonly string[] | undefined {
    return rule.frameProtection ? rule.frameAncestors : undefined;
}

async function pushRemoteRoutes(
    domains: readonly RoutableDomain[],
    edgeOf: ReadonlyMap<string, EdgeRouteFields>,
    serving: ReadonlyMap<
        string,
        {
            readonly id: string;
            readonly cutover: boolean;
            readonly replicas: number | null;
            readonly serverCopies: string | null;
        }
    >,
    fronts: readonly Front[]
): Promise<Set<string>> {
    const unreached = new Set<string>();
    const pushable = domains.filter(
        (domain) => !domain.deploymentId && !domain.application.keepReleases
    );
    if (pushable.length === 0) return unreached;

    const byHost = new Map<string, RoutableDomain[]>();
    for (const domain of pushable) {
        const hostId = domain.application.target.hostId;
        if (!hostId) continue;
        const held = byHost.get(hostId);
        if (held) held.push(domain);
        else byHost.set(hostId, [domain]);
    }
    if (byHost.size === 0) return unreached;

    const [{ RemoteRouter }, { getHostConnection }] = await Promise.all([
        import("@/lib/deploy/router-remote"),
        import("@/lib/host-service")
    ]);
    const waf = await resolveWafBatch(pushable.map((domain) => domain.applicationId));
    const loginUrl = await appBaseUrl();
    const loginKeys = await edgeLoginKeys();

    await Promise.all(
        [...byHost.entries()].map(async ([hostId, held]) => {
            const owner = held[0]!.application.environment.project.ownerId;
            try {
                const connection = await getHostConnection(hostId, owner);
                const routes: AppRoute[] = held.map((domain) => {
                    const rule = waf.get(domain.applicationId);
                    const front = frontFor(fronts, domain, hostId);
                    const name = deployReleases.edgeDialName(
                        deployReleases.serviceRef(
                            domain.application.environment.project.slug,
                            domain.application.slug,
                            domain.applicationId
                        ),
                        serving.get(domain.application.currentDeploymentId ?? "")
                    );
                    return withPrivateAccess(
                        {
                            id: domain.id,
                            hostname: domain.hostname,
                            pathPrefix: domain.pathPrefix ?? undefined,
                            ...edgeOf.get(domain.applicationId),
                            password: passwordAt(domain, edgeOf),
                            certResolver: domain.certResolver,
                            // The container itself, by name, on the proxy network both
                            // it and that server's edge are on. Never a published host
                            // port: the edge is a container, and the host is not a name
                            // it can be relied on to have. The serving release's own
                            // names: ranked above both releases' labels, this is what
                            // moves that server's edge from the old copies to the new
                            // ones, once the new ones are serving (see `edgeDialName`).
                            dialHost: front ?? name,
                            dialPort: domain.targetPort,
                            servedBy: front
                                ? undefined
                                : copiesEntryName(
                                      name,
                                      domain.targetPort,
                                      serving.get(domain.application.currentDeploymentId ?? "")
                                  ),
                            ...balancedOver(
                                front
                                    ? undefined
                                    : copiesOf(
                                          domain.application,
                                          name,
                                          serving.get(domain.application.currentDeploymentId ?? "")
                                      ),
                                edgeOf.get(domain.applicationId)?.edge
                            ),
                            allowLists: rule?.allowLists ?? [],
                            deny: rule?.deny ?? [],
                            presets: rule?.presets ?? [],
                            rules: rule?.rules ?? [],
                            requireLogin: rule?.requireLogin ?? false,
                            loginUrl,
                            loginAllowLists: rule?.loginAllowLists ?? [],
                            loginDeny: rule?.loginDeny ?? [],
                            browserIntegrity: rule?.browserIntegrity ?? false,
                            sqlInjectionProtection: rule?.sqlInjectionProtection ?? true,
                            xssProtection: rule?.xssProtection ?? true,
                            protections: rule?.protections,
                            clientCertScopes: rule?.clientCertScopes,
                            endpointScopes: rule?.endpointScopes,
                            // Never on a pushed remote route: rewriting a response means
                            // dialing that server's guard instead of the container, and
                            // Polaris cannot see whether it is listening. See
                            // `router-remote`.
                            emailObfuscation: false,
                            // The fallback header only, for the same reason.
                            frameAncestors: rule ? frameRuleOf(rule) : [],
                            loginKeys
                        } satisfies AppRoute,
                        parsePrivateAccess(domain.privateAccess)
                    );
                });
                await new RemoteRouter({
                    address: connection.address,
                    port: connection.port,
                    username: connection.username,
                    auth: connection.auth,
                    hostKey: connection.hostKey
                }).sync(routes);
            } catch (error) {
                // Said once, plainly, and never thrown: the apps on that server are
                // still routed and still firewalled by the labels they were deployed
                // with. What is stale is anything changed since.
                unreached.add(hostId);
                console.warn(
                    `polaris: could not hand ${held.length} route(s) to the edge on server ${hostId}; it keeps serving what it already had:`,
                    error instanceof Error ? error.message : error
                );
            }
        })
    );
    return unreached;
}

/**
 * The service behind a hostname this instance actually routes - an enabled domain or a
 * live quick-tunnel host - or null if it routes no such thing.
 *
 * Two callers, one lookup. The edge login handoff mints a host-bound token, so the
 * authorize endpoint refuses a redirect target that is not a managed deploy host: that
 * is what stops the endpoint being turned into an open redirector or a token oracle for
 * an arbitrary site. It then has to resolve the same host to the service whose firewall
 * rule says who that login admits, which is the id this returns.
 */
export async function deployAppIdForHost(host: string): Promise<string | null> {
    const trimmed = host.trim();
    if (!trimmed) return null;
    const domain = await prisma.domain.findFirst({
        where: { enabled: true, hostname: { in: [trimmed, trimmed.toLowerCase()] } },
        select: { applicationId: true }
    });
    if (domain) return domain.applicationId;
    // A name under a wildcard domain is that service's too: the exact name was not
    // found, so the one stored for it is `*.` over its parent.
    const dot = trimmed.indexOf(".");
    if (dot > 0) {
        const wildcard = await prisma.domain.findFirst({
            where: { enabled: true, hostname: `*.${trimmed.slice(dot + 1).toLowerCase()}` },
            select: { applicationId: true }
        });
        if (wildcard) return wildcard.applicationId;
    }
    const needle = trimmed.toLowerCase();
    const tunnelAppIds = await quickTunnelAppIds();
    return tunnelAppIds.find((appId) => tunnelHostForApp(appId).toLowerCase() === needle) ?? null;
}

/**
 * Give an application a free subdomain if it has none yet - so a service created
 * before a public IP was known (or one that simply never got a domain) picks one
 * up on its next deploy, the way Dokploy backfills. Best-effort: no public IP or
 * base configured just leaves the app domainless. The target port is inferred
 * from the source (built apps listen on 3000, prebuilt images on 80).
 */
export async function ensureApplicationDomain(
    applicationId: string,
    ownerId: string
): Promise<void> {
    const app = await prisma.application.findFirst({
        where: { id: applicationId, environment: { project: { ownerId } } },
        select: { sourceType: true, _count: { select: { domains: true } } }
    });
    if (!app || app._count.domains > 0) return;
    const targetPort = app.sourceType === "image" ? 80 : 3000;
    await addApplicationDomain(applicationId, ownerId, { targetPort });
}

/**
 * What the health poller currently says about a service's own domains.
 *
 * Its own small read, because health is the one thing on the Public access panel that
 * changes without anybody doing something: a domain added a moment ago has not been
 * probed yet, and the page that rendered it will not ask again on its own. Answering
 * that question cheaply is what lets the panel resolve its own dots instead of showing
 * "not checked yet" until somebody reloads.
 */
export async function applicationDomainHealth(
    applicationId: string,
    ownerId: string
): Promise<
    {
        id: string;
        healthStatus: string | null;
        healthCode: number | null;
        healthDetail: string | null;
    }[]
> {
    return prisma.domain.findMany({
        where: { applicationId, application: { environment: { project: { ownerId } } } },
        select: { id: true, healthStatus: true, healthCode: true, healthDetail: true }
    });
}

/** Keep a domain's service's routes as a restore point before one of them changes. */
async function keepRoutesOf(domainId: string, ownerId: string): Promise<void> {
    const row = await prisma.domain.findFirst({
        where: { id: domainId, application: { environment: { project: { ownerId } } } },
        select: { applicationId: true }
    });
    if (row)
        await restorePoints.capture("routes", restorePoints.restoreKeys.routes(row.applicationId));
}

export async function removeApplicationDomain(domainId: string, ownerId: string): Promise<void> {
    await keepRoutesOf(domainId, ownerId);
    await prisma.domain.deleteMany({
        where: { id: domainId, application: { environment: { project: { ownerId } } } }
    });
    await dropGrantsOfGoneDomains().catch(() => undefined);
    await syncAppRoutes().catch(() => undefined);
}

/**
 * Enable or disable a domain without deleting it: flip the flag and either
 * (re)register its route so the hostname serves the app, or drop the route so it
 * stops. The record and its settings survive, so it can be toggled back on.
 */
export async function setApplicationDomainEnabled(
    domainId: string,
    ownerId: string,
    enabled: boolean
): Promise<void> {
    await keepRoutesOf(domainId, ownerId);
    const result = await prisma.domain.updateMany({
        where: { id: domainId, application: { environment: { project: { ownerId } } } },
        data: { enabled }
    });
    if (result.count === 0) throw new Error("Domain not found");
    await syncAppRoutes().catch(() => undefined);
}

/** Make one address private (only people signed in and allowed in reach it) or
 *  public again (`null`), and republish the edge so it takes effect now. Whether the
 *  edge took it comes back; a setting it did not is still stored and goes out with
 *  the next publish. */
export async function setApplicationDomainPrivate(
    domainId: string,
    ownerId: string,
    access: PrivateAccess | null
): Promise<{ published: boolean }> {
    const result = await prisma.domain.updateMany({
        where: { id: domainId, application: { environment: { project: { ownerId } } } },
        data: { privateAccess: storePrivateAccess(access) }
    });
    if (result.count === 0) throw new Error("Domain not found");
    try {
        await syncAppRoutes();
        return { published: true };
    } catch (error) {
        console.error(
            `polaris: could not publish the private setting of domain ${domainId}:`,
            error
        );
        return { published: false };
    }
}

/**
 * Every private rule on the host a visitor is headed for, with the project each one
 * belongs to - what `/edge/authorize` decides a private address against.
 *
 * All of them, not the best match: the token minted for a host is good on every
 * path of it and under both the exact name and the wildcard that covers it, so one
 * public row beside a private one (a public `/` and a private `/admin`, or a public
 * `api.example.com/v1` under a private `*.example.com`) must not decide the host as
 * public. Empty when nothing on the host is private.
 */
export async function privateDomainsForHost(
    host: string
): Promise<{ access: PrivateAccess; projectId: string }[]> {
    const name = host.trim().toLowerCase();
    if (!name) return [];
    const dot = name.indexOf(".");
    const names = dot > 0 ? [name, `*.${name.slice(dot + 1)}`] : [name];
    const rows = await prisma.domain.findMany({
        where: { enabled: true, hostname: { in: names }, privateAccess: { not: null } },
        select: {
            privateAccess: true,
            application: { select: { environment: { select: { projectId: true } } } }
        },
        take: 100
    });
    return rows.flatMap((row) => {
        const access = parsePrivateAccess(row.privateAccess);
        return access ? [{ access, projectId: row.application.environment.projectId }] : [];
    });
}

/** Why a share behind a service's volumes cannot be mounted for a deploy. */
export type ShareMissing = "unreachable" | "not-confirmed" | "no-share";

/**
 * Why a deploy is refused while a share cannot be mounted, in the reader's
 * language. `running` is a release the volume watcher starts again by itself
 * once the share answers; a first deploy has none, so it is never promised.
 */
export function shareMissingMessage(
    locale: Locale,
    reason: ShareMissing,
    storage: string,
    running: boolean,
    device: string | null = null
): string {
    if (reason === "not-confirmed") {
        return translate(locale, "deploy.shareMissing.notConfirmed", {
            storage,
            device: device ?? translate(locale, "deploy.shareMissing.unknownDevice")
        });
    }
    if (reason === "no-share") return translate(locale, "deploy.shareMissing.noShare", { storage });
    return translate(
        locale,
        running ? "deploy.shareMissing.unreachableRunning" : "deploy.shareMissing.unreachable",
        { storage }
    );
}

/** Why one NAS connection cannot be mounted for a deploy. */
function shareMissingReason(error: unknown): { reason: ShareMissing; device: string | null } {
    if (error instanceof DeviceNotConfirmed && error.refusal !== "silent") {
        return { reason: "not-confirmed", device: error.label ?? error.address };
    }
    return { reason: "unreachable", device: null };
}

/**
 * Re-establish NAS volume mounts on server startup, so a NAS-backed volume keeps
 * behaving like a real docker volume across a host reboot. A nas volume binds onto
 * a kernel CIFS/NFS mount the deploy pipeline sets up at `<mount_root>/<connId>`;
 * that mount is lost on a host reboot, and the app container then comes back bound
 * to an empty local dir. This runs at boot (like `syncAppRoutes`): for every running
 * app with a nas volume it re-ensures the mount and - only when the mount was
 * actually absent (`created`, i.e. after a reboot or a session that died) - restarts
 * every app bound to that share, not only the one whose turn it was. Best-effort:
 * failures are logged, never fatal.
 */
export async function reconcileNasMounts(): Promise<void> {
    const apps = await prisma.application.findMany({
        where: {
            desiredState: "running",
            currentDeploymentId: { not: null },
            volumes: { some: { kind: "nas", connectionId: { not: null } } }
        },
        include: {
            environment: { include: { project: { select: { ownerId: true, slug: true } } } },
            target: true,
            volumes: {
                where: { kind: "nas", connectionId: { not: null } },
                select: { connectionId: true }
            }
        }
    });
    // A share several apps bind onto is mounted once per machine: the first app to
    // ask re-creates it and every later one is told it was already there, so the
    // restart has to cover all of them at that moment rather than only the asker.
    const settled = new Set<string>();
    for (const app of apps) {
        const ownerId = app.environment.project.ownerId;
        const connectionIds = [
            ...new Set(app.volumes.map((volume) => volume.connectionId as string))
        ];
        let ports;
        try {
            ports = await getPorts(app.target as TargetRow, ownerId);
        } catch (error) {
            console.error(`polaris: NAS reconcile could not reach ${app.slug}'s target:`, error);
            continue;
        }
        try {
            for (const id of connectionIds) {
                const machine = machineOf(app.target as TargetRow);
                const key = `${machine ?? ""}:${id}`;
                if (settled.has(key)) continue;
                const mount = await resolveMountTarget(id, ownerId).catch(() => null);
                if (!mount) continue;
                const created = await ports.ensureMount(mount);
                settled.add(key);
                if (created) await restartAppsOnShare(id, machine);
            }
        } catch (error) {
            console.error(`polaris: NAS mount reconcile failed for ${app.slug}:`, error);
        } finally {
            await ports.dispose().catch(() => undefined);
        }
    }
}

/** The machine a target runs on: null for this one, else its SSH host. A share is
 *  mounted once per machine, so this is what decides who shares a mount. */
function machineOf(target: Pick<TargetRow, "kind" | "hostId">): string | null {
    return target.kind === "local" || !target.hostId ? null : target.hostId;
}

/** The services being started right now, each about to bind the share as it is. */
const starting = new Set<string>();

const mounting = new Map<string, Promise<unknown>>();

function oneMountAtATime<T>(key: string, mount: () => Promise<T>): Promise<T> {
    const turn = (mounting.get(key) ?? Promise.resolve()).then(mount, mount);
    mounting.set(key, turn);
    const done = (): void => {
        if (mounting.get(key) === turn) mounting.delete(key);
    };
    turn.then(done, done);
    return turn;
}

/** Ports that, whenever a deploy has to mount a share again, restart the other
 *  apps on the machine still bound to the mount it replaced. */
function restartingOnRemount(
    ports: RuntimePorts,
    machine: string | null,
    deploying: string | undefined
): RuntimePorts {
    // Two services starting at once on one share must not both mount it, and the one
    // that did must not restart the other halfway up.
    const ensureMount: RuntimePorts["ensureMount"] = (spec) =>
        oneMountAtATime(`${machine ?? ""}:${spec.id}`, async () => {
            const created = await ports.ensureMount(spec);
            if (created)
                void restartAppsOnShare(
                    spec.id,
                    machine,
                    deploying === undefined ? [...starting] : [deploying, ...starting]
                );
            return created;
        });
    return new Proxy(ports, {
        get: (target, key) => {
            if (key === "ensureMount") return ensureMount;
            const value: unknown = Reflect.get(target, key, target);
            return typeof value === "function" ? value.bind(target) : value;
        }
    });
}

/**
 * Restart every running app on one machine that binds onto a share which has just
 * been mounted there again - but only the ones that lost their files.
 *
 * A container's bind is resolved once, when it starts, onto whatever filesystem
 * held the path then. When that mount dies - the NAS rebooted, or came back on a
 * new address - and something mounts the share again, the host sees the new one
 * and every container started before it is still bound to the dead one, where
 * every file answers "Host is down". Nothing short of a restart moves the bind, so
 * whoever re-creates the mount (a deploy, Drive, the boot reconcile) calls this.
 *
 * A share mounted again is not by itself a service without its files, though. An
 * update that recreates the host daemon, or a session the kernel reconnected on its
 * own, leaves every running service on the mount it started with, still alive, and
 * restarting those was downtime for nothing. So each service is asked first
 * (`nasBinding`) and restarted only when its volumes are dead, are not on the share
 * at all (it started before the share was mounted), or it cannot be asked.
 *
 * `except` is what deploys are bringing up right now, whose new containers bind
 * the fresh mount anyway. Each service restarted is told to its owner and
 * followers. Best-effort: failures are logged, never thrown. Resolves to the ids
 * of the services it restarted.
 */
export async function restartAppsOnShare(
    connectionId: string,
    machine: string | null,
    except: readonly string[] = []
): Promise<string[]> {
    const restarted: string[] = [];
    const apps = await prisma.application
        .findMany({
            where: {
                id: except.length > 0 ? { notIn: [...except] } : undefined,
                desiredState: "running",
                currentDeploymentId: { not: null },
                volumes: { some: { kind: "nas", connectionId } },
                target:
                    machine === null
                        ? { OR: [{ kind: "local" }, { hostId: null }] }
                        : { kind: { not: "local" }, hostId: machine }
            },
            select: {
                id: true,
                slug: true,
                target: true,
                environment: { select: { project: { select: { ownerId: true, slug: true } } } },
                volumes: {
                    where: { kind: "nas", connectionId },
                    select: { name: true, mountPath: true, connection: { select: { name: true } } }
                }
            }
        })
        .catch((error) => {
            console.error(`polaris: could not list the apps on share ${connectionId}:`, error);
            return [];
        });
    for (const app of apps) {
        let ports;
        try {
            ports = await getPorts(app.target as TargetRow, app.environment.project.ownerId);
        } catch (error) {
            console.error(`polaris: could not reach ${app.slug}'s target to restart it:`, error);
            continue;
        }
        try {
            // A service with a NAS volume never runs its releases side by side, so
            // its own container name is the one serving it.
            const container = deployReleases.serviceRef(
                app.environment.project.slug,
                app.slug,
                app.id
            ).name;
            const binding = await nasBinding(
                ports,
                container,
                app.volumes.map((volume) => volume.mountPath)
            );
            if (binding === "share") continue;
            await ports.container(container, "restart");
            console.log(
                `polaris: share ${connectionId} was mounted again, restarted ${app.slug} (${binding})`
            );
            restarted.push(app.id);
            forgetVolumeNotice(app.id);
            // Its files were unreadable until now, which the owner hears about
            // even though Polaris mended it: a service that could not read its
            // volumes for a while may have failed somebody in the meantime.
            await notifyVolumeHealth(
                {
                    applicationId: app.id,
                    storage: app.volumes[0]?.connection?.name ?? connectionId,
                    volumes: app.volumes.map((volume) => volume.name)
                },
                "reconnected"
            );
        } catch (error) {
            console.error(
                `polaris: could not restart ${app.slug} onto share ${connectionId}:`,
                error
            );
        } finally {
            await ports.dispose().catch(() => undefined);
        }
    }
    return restarted;
}

// --- deployment lifecycle (restart / disable / remove) ----------------------

/** Resolve an app to the container ref of the release currently serving it, its
 *  compose project, and its target. */
async function appRuntime(applicationId: string, ownerId: string) {
    const app = await prisma.application.findFirst({
        where: { id: applicationId, environment: { project: { ownerId } } },
        include: {
            environment: { include: { project: true } },
            target: true,
            volumes: { select: { id: true } }
        }
    });
    if (!app) throw new Error("Application not found");
    const ref = await deployReleases.currentReleaseRef(app);
    return { app, container: ref.name, project: ref.project, target: app.target as TargetRow };
}

/**
 * The container an app runs as, when it runs on this box - the one the host
 * daemon (and so the terminal sidecar) reaches. Null for one on a registered
 * server, which only the SSH ports reach.
 */
export async function localRuntimeContainer(
    applicationId: string,
    ownerId: string
): Promise<string | null> {
    const { container, target } = await appRuntime(applicationId, ownerId);
    return target.kind === "local" || !target.hostId ? container : null;
}

/**
 * HTTP access logs for an app, parsed from its container's stdout. Most web
 * servers (nginx, Apache, and framework loggers) already emit one access line per
 * request there, so this needs no proxy or extra wiring; an app that does not log
 * access simply yields an empty list. Newest first, capped to `limit`.
 */
export async function readAppHttpLogs(
    applicationId: string,
    ownerId: string,
    limit = 500
): Promise<HttpLogEntry[]> {
    // Access lines are a subset of stdout, so over-fetch raw lines to land close to
    // `limit` parsed requests without following.
    const entries = await readAppHttpEntries(applicationId, ownerId, Math.min(limit * 5, 5000));
    return entries.reverse().slice(0, limit);
}

/**
 * HTTP traffic metrics for an app, bucketed into a time series over [from, to):
 * request volume, 5xx error rate, response time, and egress throughput. Derived
 * from the same access-log stream, so it needs no separate collector; the window
 * is bounded by what the container's log buffer still holds.
 */
export async function readAppHttpMetrics(
    applicationId: string,
    ownerId: string,
    from: number,
    to: number
): Promise<HttpMetricPoint[]> {
    const entries = await readAppHttpEntries(applicationId, ownerId, 5000);
    return bucketHttpMetrics(entries, from, to);
}

/** The same traffic by address: what is asked for, how often it fails and how long
 *  it takes, over the requests the log still holds. */
export async function readAppHttpRoutes(
    applicationId: string,
    ownerId: string,
    from: number,
    to: number
): Promise<HttpRouteStats[]> {
    const entries = await readAppHttpEntries(applicationId, ownerId, REQUESTS_READ);
    return summarizeRoutes(entries, from, to);
}

/**
 * Raw stdout/stderr tail of an app's running container - the Deploy Logs view,
 * i.e. what the app itself prints at runtime (distinct from the build/pipeline
 * log stored on the Deployment). Empty if the container is not running.
 */
export async function readAppRuntimeLog(
    applicationId: string,
    ownerId: string,
    tail = 500
): Promise<string> {
    const { container, target } = await appRuntime(applicationId, ownerId);
    const ports = await getPorts(target, ownerId);
    const chunks: Buffer[] = [];
    try {
        await ports.logs(container, (chunk) => chunks.push(chunk), { tail });
    } finally {
        await ports.dispose();
    }
    return sortLogByTimestamp(Buffer.concat(chunks).toString("utf8"));
}

/** The RFC3339 timestamp docker prepends to each log line with `--timestamps`. */
const LOG_TS_RE = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d+Z)/;

/**
 * Order docker log lines by their own timestamp. Docker merges stdout and stderr
 * as two streams, so a plain read can interleave them differently on each poll -
 * which made the Deploy Logs view visibly reshuffle. A stable sort by the leading
 * timestamp gives one deterministic order; lines without a timestamp keep their
 * position. Same timestamp -> original order (stable).
 */
function sortLogByTimestamp(raw: string): string {
    const lines = raw.split("\n");
    const tagged = lines.map((line, index) => ({
        line,
        index,
        ts: LOG_TS_RE.exec(line)?.[1] ?? null
    }));
    if (!tagged.some((entry) => entry.ts)) return raw;
    tagged.sort((a, b) => {
        if (a.ts && b.ts) return a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : a.index - b.index;
        return a.index - b.index;
    });
    return tagged.map((entry) => entry.line).join("\n");
}

/**
 * HTTP access entries for an app. Primary source is the edge's own access log,
 * which records every proxied request regardless of what the app logs - so it
 * works for a Next.js server or any framework, not just nginx/Apache. Filtered to
 * the app's hostnames. Falls back to the container's own stdout for an app that
 * logs its requests directly or is reached by IP:port off the proxy.
 */
async function readAppHttpEntries(
    applicationId: string,
    ownerId: string,
    tail: number
): Promise<HttpLogEntry[]> {
    const { container, target } = await appRuntime(applicationId, ownerId);
    const domains = await prisma.domain.findMany({
        where: { applicationId },
        select: { hostname: true }
    });
    const hosts = new Set(domains.map((domain) => domain.hostname.toLowerCase()));
    // The quick tunnel routes through the edge under this internal host, so its requests
    // are logged there under it - include it so tunnel traffic shows in the HTTP Logs.
    hosts.add(tunnelHostForApp(applicationId).toLowerCase());

    const fromEdge = await readProxyAccessEntries(hosts, tail);
    if (fromEdge.length > 0) return fromEdge;

    const ports = await getPorts(target, ownerId);
    const chunks: Buffer[] = [];
    try {
        await ports.logs(container, (chunk) => chunks.push(chunk), { tail });
    } finally {
        await ports.dispose();
    }
    return parseHttpLogs(Buffer.concat(chunks).toString("utf8"));
}

/** How many of a service's last requests its addresses are read from. */
const REQUESTS_READ = 20_000;

/** The last requests a service answered, for reading the addresses it has. */
export function applicationRequests(applicationId: string, ownerId: string): Promise<HttpLogEntry[]> {
    return readAppHttpEntries(applicationId, ownerId, REQUESTS_READ);
}

/** The same for a name whose site is hosted elsewhere. The caller has checked it is theirs. */
export function hostRequests(hostname: string): Promise<HttpLogEntry[]> {
    return readProxyAccessEntries(new Set([hostname.toLowerCase()]), REQUESTS_READ);
}

/** Parse the edge access log, keeping only requests for the given hostnames.
 *  Through the shared bounded-tail reader rather than a read of the whole file:
 *  past Node's maximum string length that read throws, and the caller below
 *  takes an empty result for "the edge logged nothing" and falls back to the
 *  container's own stdout - so the HTTP Logs view goes quietly blank for every
 *  app that does not log its own requests. */
async function readProxyAccessEntries(hosts: Set<string>, tail: number): Promise<HttpLogEntry[]> {
    if (hosts.size === 0) return [];
    const raw = await readEdgeLogTail(EDGE_LOG_WINDOW_BYTES);
    if (!raw) return [];
    // A wildcard domain's requests are logged under the name each visitor asked for,
    // never under `*.`, so those are matched by what they cover.
    const wildcards = [...hosts].filter(isWildcardHostname);
    return parseHttpLogs(raw)
        .filter((entry) => {
            if (entry.host === null) return false;
            const host = entry.host.toLowerCase();
            return hosts.has(host) || wildcards.some((wildcard) => hostnameCovers(wildcard, host));
        })
        .slice(-tail);
}

/**
 * Restart the app by recreating it from its current spec, so it always comes back
 * up with the latest environment variables and settings. A plain docker restart
 * would keep the container's original env; a redeploy re-renders the spec (with an
 * image-layer cache making an unchanged build fast).
 */
export async function restartApplication(applicationId: string, ownerId: string): Promise<void> {
    // A restart bounces the running container in place - it must NOT rebuild or
    // create a new deployment (which would mislabel a manual restart as a fresh
    // git build and leave the card stuck "deploying").
    await refuseWhileCopying(applicationId);
    const { app, container, target } = await appRuntime(applicationId, ownerId);
    const copies = await runningCopies(app, container);
    const ports = await getPorts(target, ownerId);
    try {
        // One after another, so the others answer meanwhile.
        for (const copy of copies) await ports.container(copy, "restart");
        deployServicesChanged([applicationId]);
    } finally {
        await ports.dispose();
    }
}

/** Every container a service's serving release runs in, its first one first. */
async function runningCopies(
    app: { currentDeploymentId: string | null; replicas: number; target: { runtime: string } },
    container: string
): Promise<string[]> {
    const serving = app.currentDeploymentId
        ? await prisma.deployment.findUnique({
              where: { id: app.currentDeploymentId },
              select: { replicas: true }
          })
        : null;
    return copiesOf(app, container, serving ?? undefined) ?? [container];
}

/**
 * Disable or enable a deployment without removing it: stop or start the container
 * while keeping the deployment record and its release history intact. The current
 * deployment's status tracks it (running <-> stopped) so the UI can reflect state.
 *
 * What the operator asked for is recorded on the application, not only carried out
 * on the container, because the two are read by different things at different
 * times. Every screen reports state from `desiredState`, the boot reconcile brings
 * back everything that says "running", and Watch alarms on anything that says
 * "running" and is not - so a stop that only halted the container read as a button
 * that did nothing, and came back up on its own at the next reboot.
 */
export async function setApplicationRunning(
    applicationId: string,
    ownerId: string,
    running: boolean,
    /** Who asked, or null for a schedule, a sweep or anything else nobody pressed. */
    actorId: string | null = null,
    audit?: Record<string, unknown>
): Promise<void> {
    // Starting recreates from the current spec so it comes up with the latest env -
    // from the live release's kept image, not a fresh build of today's source;
    // stopping just halts the container while keeping the deployment record.
    if (running) {
        await refuseWhileCopying(applicationId);
        // A service kept on the NAS while stopped runs from this server's disk:
        // its data is brought home first, and that move starts it. Loaded here,
        // not at the top: storage moves restart services through this module.
        const { bringHomeBeforeStart } = await import("@/lib/storage-moves/app-storage");
        if (await bringHomeBeforeStart(applicationId, actorId)) return;
        await restartFromKeptImage(applicationId, ownerId, actorId, "settings", audit);
        await prisma.application.update({
            where: { id: applicationId },
            data: { desiredState: "running" }
        });
        return;
    }
    const { app, container, target } = await appRuntime(applicationId, ownerId);
    // Recorded before the container is touched: a stop that half-succeeded must
    // not leave the app claiming it should be up, or the next reconcile undoes it.
    await prisma.application.update({
        where: { id: applicationId },
        data: { desiredState: "stopped", asleepSince: null }
    });
    // A server that keeps its copies by itself would start them again.
    const { takeBackCopies } = await import("./deploy/server-copies");
    if (!(await takeBackCopies(applicationId)))
        console.warn(`polaris: the server of ${applicationId} still keeps its copies`);
    const copies = await runningCopies(app, container);
    const ports = await getPorts(target, ownerId);
    try {
        // The first one last: while it runs, the copies are a service's and not leftovers.
        for (const copy of [...copies].reverse()) await ports.container(copy, "stop");
    } finally {
        await ports.dispose();
    }
    if (app.currentDeploymentId) {
        await prisma.deployment.update({
            where: { id: app.currentDeploymentId },
            data: { status: "stopped" }
        });
    }
    await serviceServers.downElsewhere(applicationId);
}

/**
 * Stop a service for being idle, or start it again for a visit.
 *
 * Not a stop the operator asked for: `desiredState` stays "running", so every
 * screen and the boot reconcile still treat it as a service that should be up, and
 * `asleepSince` is what says why it is not. The container is stopped and started
 * as it is, so it wakes in seconds with the same release and variables.
 */
export async function setApplicationAsleep(
    applicationId: string,
    ownerId: string,
    asleep: boolean
): Promise<void> {
    if (!asleep) await refuseWhileCopying(applicationId);
    const { container, target } = await appRuntime(applicationId, ownerId);
    const ports = await getPorts(target, ownerId);
    try {
        await ports.container(container, asleep ? "stop" : "start");
    } finally {
        await ports.dispose();
    }
    await prisma.application.update({
        where: { id: applicationId },
        data: { asleepSince: asleep ? new Date() : null }
    });
}

/**
 * Take a service's containers down on ONE named server, whichever server it now
 * belongs to.
 *
 * Every other teardown works from the app's current target, which is right until
 * the app has just been moved: then the containers still to remove are the ones on
 * the server it came from, and the app is already pointing at the new one. Moving a
 * service without a gap needs exactly that order - up over there, then down over
 * here - so the old server has to be nameable on its own. Deployment rows are left
 * alone: the app's live release is the new server's, and that is the one they
 * describe.
 */
export async function stopApplicationOnTarget(
    applicationId: string,
    ownerId: string,
    targetId: string
): Promise<void> {
    const [app, target] = await Promise.all([
        prisma.application.findFirst({
            where: { id: applicationId, environment: { project: { ownerId } } },
            include: { environment: { include: { project: true } } }
        }),
        prisma.deployTarget.findFirst({ where: { id: targetId, ownerId } })
    ]);
    if (!app || !target) return;
    const ports = await getPorts(target as TargetRow, ownerId);
    try {
        await downAllReleases(app, ports, target.runtime === "swarm");
    } finally {
        await ports.dispose();
    }
}

/**
 * Remove the running deployment entirely: tear the project down (compose down /
 * stack rm) and mark its releases removed, clearing the app's current pointer.
 * The application config stays, so it can be deployed again later.
 */
export async function removeApplicationDeployment(
    applicationId: string,
    ownerId: string
): Promise<void> {
    const { app, target } = await appRuntime(applicationId, ownerId);
    const ports = await getPorts(target, ownerId);
    try {
        // Every release, not only the current one: a service that keeps its history
        // has a container per kept build, and leaving those up would keep serving a
        // service the operator just removed.
        await downAllReleases(app, ports, target.runtime === "swarm");
    } finally {
        await ports.dispose();
    }
    await prisma.domain.deleteMany({ where: { applicationId, kind: "release" } });
    await dropGrantsOfGoneDomains().catch(() => undefined);
    // Tear down the app's quick tunnel alongside its deployment: the cloudflared sidecar
    // now forwards to a container that is gone, so leaving it up leaks a live public URL
    // and an orphan liveness record the boot reconcile keeps revisiting. Only apps with a
    // tunnel carry a liveness record, so this is a no-op for the rest.
    if ((await quickTunnelAppIds()).includes(applicationId)) {
        await stopQuickTunnel(applicationId, ownerId).catch(() => undefined);
    }
    await prisma.deployment.updateMany({
        where: {
            deployableType: "application",
            deployableId: applicationId,
            status: { in: ["running", "stopped"] }
        },
        data: { status: "removed", finishedAt: new Date() }
    });
    await prisma.application.update({
        where: { id: applicationId },
        data: { currentDeploymentId: null }
    });
    await serviceServers.downElsewhere(applicationId);
}

/**
 * Delete an application entirely: tear its container down, then remove the record
 * and everything scoped to it. Domains and volumes cascade on the row delete;
 * deployments and env vars are polymorphic (no FK), so they are removed by hand.
 */
export async function deleteApplication(
    applicationId: string,
    ownerId: string,
    options?: {
        deleteData?: boolean;
        /** A teardown that fails stops the delete before any row goes, so it can be
         *  retried: an uninstall must never leave containers running for a service
         *  the database no longer knows. Off for the canvas, which deletes a
         *  service on a server that may never answer again. */
        strict?: boolean;
        /** Installs the caller retires itself once everything else is gone, so a
         *  later step that fails leaves them listed and the uninstall retryable. */
        keepInstalls?: readonly string[];
    }
): Promise<void> {
    const app = await prisma.application.findFirst({
        where: { id: applicationId, environment: { project: { ownerId } } },
        select: {
            id: true,
            environmentId: true,
            volumes: { select: { id: true } },
            target: { select: { id: true, kind: true, hostId: true, runtime: true } }
        }
    });
    if (!app) throw new Error("Application not found");
    const deleteData = options?.deleteData === true;

    // Destroying the data is opt-in per project, or confirmed by whoever is
    // deleting it. It has to happen while the container is still up - that is the
    // only way in to the volume - so it runs before the deployment comes down.
    const flags = await getFlagsForEnvironment(app.environmentId);
    // The Docker volumes it used, named before the rows that name them go.
    const dataVolumes = deleteData ? await appDataVolumeNames(applicationId) : [];
    if (flags.wipeVolumesOnDelete || deleteData) {
        await Promise.all(
            app.volumes.map((volume) => wipeVolume(volume.id, ownerId).catch(() => undefined))
        );
    }

    // Before its rows go: what its volumes were, so a data volume left on the
    // machine still says whose it was - see `host-resources`.
    await noteAppDeleted(applicationId).catch(() => undefined);
    // Its WireGuard tunnels cascade with the row, and their ends run on two
    // servers the row was the only record of, so they come down first.
    const tunnels = await import("@/lib/deploy/wireguard/tunnel-service");
    const retiring = tunnels
        .tunnelsWithin(ownerId, { applicationId })
        .then((rows) => tunnels.retireTunnels(ownerId, rows));
    const tunnelsLeft = options?.strict
        ? await retiring
        : await retiring.catch((error: unknown) => {
              console.error(
                  `polaris: the tunnels of service ${applicationId} were not taken down:`,
                  error
              );
              return [];
          });
    if (tunnelsLeft.length > 0) {
        const servers = tunnelsLeft.map((one) => one.servers).join(", ");
        if (options?.strict) throw new tunnels.TunnelRefusal("leftover", { servers });
        console.error(
            `polaris: the tunnels of service ${applicationId} are still running on ${servers}`
        );
    }
    // Off the edge before it comes down, so its names never answer for a
    // container that is going: a visitor sees it gone, not broken. Only its own
    // domains - every other app's routes are rendered again exactly as they were.
    const routed = await prisma.domain.findMany({
        where: { applicationId, enabled: true },
        select: { id: true }
    });
    await prisma.domain.updateMany({ where: { applicationId }, data: { enabled: false } });
    await syncAppRoutes().catch(() => undefined);
    // Its SFTP server is a container of its own, which the row delete would orphan.
    await takeDownFileAccess(applicationId, ownerId);
    const teardown = removeApplicationDeployment(applicationId, ownerId);
    // A service that was never placed on a server has nothing running to fail on.
    if (options?.strict && app.target) {
        try {
            await teardown;
        } catch (error) {
            // Still running, so it answers for its names again.
            await prisma.domain.updateMany({
                where: { id: { in: routed.map((domain) => domain.id) } },
                data: { enabled: true }
            });
            await syncAppRoutes().catch(() => undefined);
            throw error;
        }
    } else await teardown.catch(() => undefined);
    // Its ngrok and named tunnels are sidecars of their own too, and nothing else
    // would ever take them down once the row is gone. The quick tunnel goes with
    // the deployment above. Best-effort: the dead-container pass catches a miss.
    const [ngrok, named] = await Promise.all([
        import("@/lib/deploy/ngrok-tunnel-service"),
        import("@/lib/deploy/named-tunnel-service")
    ]);
    await ngrok.stopNgrokTunnel(applicationId, ownerId).catch(() => undefined);
    await named.stopNamedTunnel(applicationId, ownerId).catch(() => undefined);
    await prisma.deployment.deleteMany({
        where: { deployableType: "application", deployableId: applicationId }
    });
    await prisma.envVar.deleteMany({
        where: { scopeType: { in: ["application", "file"] }, scopeId: applicationId }
    });
    // Polymorphic like the env vars: a firewall rule for a service that no longer
    // exists guards nothing, and would be read back onto a new service given the id.
    await prisma.wafRule.deleteMany({
        where: { scopeType: "application", scopeId: applicationId }
    });
    // Its numbers go whatever happens to the volumes: nothing can open a
    // service's analytics once the service is gone, and the sessions, events,
    // days and reports follow the site by cascade.
    const analyticsSites = await prisma.analyticsSite.findMany({
        where: { scopeType: "application", scopeId: applicationId },
        select: { id: true }
    });
    // Recordings are files in storage, which the cascade below does not reach.
    await import("./analytics-replay")
        .then((replays) => replays.discardSiteReplays(analyticsSites.map((site) => site.id)))
        .catch(() => undefined);
    await prisma.analyticsSite.deleteMany({
        where: { scopeType: "application", scopeId: applicationId }
    });
    await prisma.application.delete({ where: { id: applicationId } });
    await forgetSubject("analytics.site", applicationId).catch(() => undefined);
    await dropGrantsOfGoneDomains().catch(() => undefined);
    // The folder it was built from, when it was uploaded rather than cloned.
    await sourceUpload.forgetUploadedSources(applicationId).catch(() => undefined);
    await releaseInstallsOf(applicationId, options?.keepInstalls ?? []);
    // The delete cascades the app's Domain rows, but the edge is not the database: its
    // routers stay until they are rewritten, and one pointing at a container that no
    // longer exists answers for the hostname as an app that is merely down. Resynced
    // here so a deleted app's name goes back to being an unclaimed one.
    await syncAppRoutes().catch(() => undefined);
    // Its pinned release images, now no row protects them and no container is on
    // them. The sweep reads the engine, so an image another service still runs
    // stays. Pulled images are shared by nature and left to the unused-image
    // prune, which never takes one a container uses. Not awaited: the uninstall
    // is done, and the housekeeping timer runs the same sweep.
    const machine = machineOfTarget(app.target);
    if (machine) void sweepReleaseImages(machine).catch(() => undefined);
    // The emptied volumes themselves, now nothing is attached to them. Each goes
    // through `removeHostVolume`'s own checks; one it refuses is left for the
    // leftover-volume sweep rather than failing a delete that already happened.
    if (dataVolumes.length === 0) return;
    if (app.target?.kind === "local") {
        await Promise.all(
            dataVolumes.map(async (name) => {
                const result = await removeHostVolume(name).catch(() => null);
                if (!result?.ok)
                    console.error(`polaris: volume ${name} was left for the leftover sweep`);
            })
        );
    } else if (app.target) {
        await removeServerVolumes(app.target.id, ownerId, dataVolumes);
    }
}

/**
 * A deleted app's emptied volumes on another server, removed over its own
 * connection. Best effort like the local removal: the app is already gone, and a
 * volume the server refuses is named in the log rather than failing that.
 */
async function removeServerVolumes(
    targetId: string,
    ownerId: string,
    names: readonly string[]
): Promise<void> {
    const target = await prisma.deployTarget.findFirst({ where: { id: targetId, ownerId } });
    if (!target) return;
    const ports = await getPorts(target as TargetRow, ownerId).catch(() => null);
    if (!ports?.removeVolume) {
        await ports?.dispose();
        return;
    }
    try {
        for (const name of names) {
            await ports.removeVolume(name).catch((error: unknown) => {
                console.error(`polaris: volume ${name} was left on its server:`, error);
            });
        }
    } finally {
        await ports.dispose();
    }
}

/**
 * Retire the marketplace installs this application was backing.
 *
 * A marketplace app is an InstalledApp row pointing at an ordinary Application,
 * and deleting that service from the Deploy canvas is a legitimate way to be rid
 * of one - it is the same container either way. What must not survive it is the
 * install row: it keeps listing the app, its own page reads the service to render
 * the settings and fails when it is gone, and the Uninstall button that would have
 * cleared it is on that page. So the install is marked removed here, at the one
 * point every caller comes through, rather than at each of them.
 */
async function releaseInstallsOf(applicationId: string, keep: readonly string[]): Promise<void> {
    const installs = await prisma.installedApp.findMany({
        where: { applicationId, status: { not: "removed" }, id: { notIn: [...keep] } },
        select: { catalogId: true }
    });
    if (installs.length === 0) return;
    // Removed means nothing left to dial, so not the credential either.
    await prisma.installedApp.updateMany({
        where: { applicationId, id: { notIn: [...keep] } },
        data: { status: "removed", encryptedSecret: null, secretNonce: null, secretKeyId: null }
    });
}

/**
 * Duplicate an application within its environment: a fresh service with the same
 * source, build, and variables, but its own name/slug and no domains or history.
 * It is not deployed automatically - the copy is created ready to deploy.
 */
export async function duplicateApplication(
    applicationId: string,
    ownerId: string
): Promise<string> {
    const app = await prisma.application.findFirst({
        where: { id: applicationId, environment: { project: { ownerId } } }
    });
    if (!app) throw new Error("Application not found");
    // A copy is one more service, and reserves what its original does.
    const orgId = await quota.orgIdOfEnvironment(app.environmentId);
    await quota.assertOrgRoom(orgId, "services");
    await quota.assertOrgReservation(
        orgId,
        { cpus: 0, memoryMb: 0 },
        {
            cpus: quotas.reservationOf(app.cpuLimit, app.replicas),
            memoryMb: quotas.reservationOf(app.memoryLimitMb, app.replicas)
        }
    );
    const base = slugify(`${app.name}-copy`) || `${app.slug}-copy`;
    let slug = base;
    let suffix = 1;
    while (
        await prisma.application.findFirst({
            where: { environmentId: app.environmentId, slug },
            select: { id: true }
        })
    ) {
        suffix += 1;
        slug = `${base}-${suffix}`;
    }
    const created = await prisma.application.create({
        data: {
            environmentId: app.environmentId,
            targetId: app.targetId,
            name: `${app.name}-copy`,
            slug,
            sourceType: app.sourceType,
            sourceConfig: app.sourceConfig,
            buildConfig: app.buildConfig,
            healthcheck: app.healthcheck,
            replicas: app.replicas,
            cpuLimit: app.cpuLimit,
            memoryLimitMb: app.memoryLimitMb,
            deployBranch: app.deployBranch,
            tagPattern: app.tagPattern,
            commitFilter: app.commitFilter,
            waitForCi: app.waitForCi,
            keepReleases: app.keepReleases,
            preDeployCommand: app.preDeployCommand,
            drainSeconds: app.drainSeconds,
            hardening: app.hardening,
            // A copy is reached the way the original is, and guarded the same way.
            publishPort: app.publishPort,
            publishPortChosen: app.publishPortChosen,
            edgeConfig: edgeConfigForCopy(app.edgeConfig)
        }
    });
    // With their ciphertext: copying only `value` gave every secret on the copy
    // an empty value, since a secret's plaintext column is empty by design.
    await copyScopeValues(
        { scopeType: "application", scopeId: app.id },
        { scopeType: "application", scopeId: created.id }
    );
    await copyScopeValues(
        { scopeType: "file", scopeId: app.id },
        { scopeType: "file", scopeId: created.id }
    );
    await copyGroupLinks(app.id, created.id);
    return created.id;
}

// --- deployment pipeline ----------------------------------------------------

export { hostPortForApp } from "@/lib/deploy/host-port";

/**
 * Build the runtime plan for an application from its stored config. Given the
 * release being deployed, a service that keeps its history plans that build into
 * its own project, on its own port, answering on its own hostname - so the release
 * before it keeps running. The service's own domains are deliberately left off it:
 * they follow whichever release is current, and the edge re-points them the moment
 * this one is promoted.
 *
 * Whether the release changes over beside the running one is decided by the plan
 * built without a release, and carried into the one built with it (`cutover`), so
 * the two plans cannot disagree and another server's edge is asked about once.
 */
/** The protocol a catalog app declares for its main port, for a service
 *  installed from the catalog; undefined for anything else, and without a
 *  query for a service whose source already rules the forwarder out. */
async function declaredProtocol(
    applicationId: string,
    source: Record<string, unknown>
): Promise<"http" | "tcp" | "udp" | undefined> {
    if (!speaksHttp(source, undefined)) return undefined;
    const install = await prisma.installedApp
        .findFirst({
            where: { applicationId, status: { not: "removed" } },
            select: { catalogId: true }
        })
        .catch(() => null);
    return install ? findApp(install.catalogId)?.template?.ports?.[0]?.protocol : undefined;
}

async function buildAppPlan(
    applicationId: string,
    ownerId: string,
    release?: { id: string; commitSha: string | null; cutover: boolean },
    /** Plan the service with its host port closed, whatever the setting says: the
     *  release that closes it, which stores the setting once it is promoted. */
    closePort = false,
    /** Plan it for another server than the one it runs on: the new copy of a
     *  service being moved (see lib/server-moves). */
    onto?: string
): Promise<{
    plan: AppDeployPlan;
    target: TargetRow & { name: string };
    gitSource?: GitSource;
    /** The tags it is deployed from instead of a branch. */
    followsTags?: string | null;
    /** The kept archive of an uploaded folder, for a service built from one. */
    uploadArchive?: string;
    /** The one directory of the source the build is given. */
    onlyDirectory?: string;
    /** The stored build settings, for the machine it builds on. */
    buildConfig: string;
    buildCommands?: BuildCommands;
    keepsHistory: boolean;
    /** Whether a deploy starts beside the running release and changes over. */
    cutover: boolean;
    /** Variable references nothing in the environment answers, as written. */
    unresolved: string[];
    /** The image the service now needs in place of the stored one, when they differ. */
    imageRefChange?: string;
    /** The private names this plan gives the service, or null where it gives none. */
    liveNames: string[] | null;
    /** The plan keeps a published host port off the host (see `closePort`). */
    closesPort: boolean;
    environmentId: string;
}> {
    const app = await prisma.application.findFirst({
        where: { id: applicationId, environment: { project: { ownerId } } },
        include: {
            environment: { include: { project: true } },
            target: true,
            volumes: true,
            domains: true
        }
    });
    if (!app) throw new Error("Application not found");
    if (onto && onto !== app.targetId) {
        const target = await prisma.deployTarget.findFirst({ where: { id: onto, ownerId } });
        if (!target) throw new Error("The selected server was not found");
        app.target = target;
        app.targetId = target.id;
    }

    const project = app.environment.project;
    const base = deployReleases.serviceRef(project.slug, app.slug, app.id);
    const kept = release !== undefined && deployReleases.keepsReleases(app);
    // A service the edge answers for is reached through it alone: a port left open
    // by the old default is closed on this deploy, which is the change-over that
    // moves it - the new container comes up without the port and the old one,
    // still holding it, stays up until the new one serves (see `direct-port.ts`).
    // Planned closed here and stored closed only at promotion, so the routes
    // written meanwhile still reach the release that is serving.
    const closesPort =
        app.publishPort &&
        (closePort || (await closingInFlight(app.id)) || (await mustCloseDirectPort(app.id)));
    if (closesPort) app.publishPort = false;
    // Beside the running release only for the change-over, answering to the
    // service's own name as well (see `runsCutover`).
    const cutover = release !== undefined && !kept && release.cutover;
    const ref =
        release && kept
            ? deployReleases.releaseRef(base, deployReleases.markerOf(release))
            : release && cutover
              ? deployReleases.releaseRef(
                    base,
                    deployReleases.markerOf({ id: release.id, cutover: true })
                )
              : base;
    const source = JSON.parse(app.sourceConfig) as Record<string, unknown>;
    const build = JSON.parse(app.buildConfig) as Record<string, unknown>;
    // What a linked group follows in a secret manager may have changed since.
    await (await import("@/lib/deploy/secret-sources/service")).refreshForDeploy(app.id);
    // References to other services and databases are read here, inside this
    // service's environment, so a cloned environment's copy finds the clone's
    // database under the same name. What cannot be resolved goes back to the
    // caller, which refuses to deploy on it.
    const references = await resolveServiceReferences(await mergedEnv(app.environmentId, app.id), {
        environmentId: app.environmentId,
        applicationId: app.id,
        ownerId
    });
    const env = references.env;
    const files = await filesForPlan(app.id);
    // An app may decide the image a release runs - a Minecraft server runs the
    // Java its release needs, which changes with the release it is set to.
    const storedImage = typeof source.imageRef === "string" ? source.imageRef : undefined;
    const imageRef = releaseImageFor(storedImage, env);
    // And may decide variables it always runs with, over whatever was stored, so
    // an install made before one existed gets it on its next deploy.
    Object.assign(env, releaseEnvFor(imageRef, env));
    const healthcheck = app.healthcheck
        ? (JSON.parse(app.healthcheck) as AppDeployPlan["healthcheck"])
        : undefined;
    const restart = restartPolicyOf(app);
    // Resolved WAF rules for this service, materialized into edge labels on deploy so
    // a remote server's own Traefik enforces them without the control plane.
    const resolvedWaf = await resolveWaf(app.id);
    // Email obfuscation is deliberately absent from this test even though it is on by
    // default: it would be true for every service, so including it would put the guard
    // in front of every route on the instance to deliver a control the forwardAuth
    // path cannot apply anyway. It rides on the proxy wiring instead.
    //
    // The injection checks ARE in it, for the opposite reason: forwardAuth is exactly
    // where they apply, so a service that has nothing else set still needs the guard to
    // get them. It costs no extra hop in practice - the instance-wide packs already put
    // the guard in front of every route on a default instance.
    // What the edge does in front of the service beyond routing to it, and whether it
    // is asking visitors for proof of a browser right now - "auto" follows the flood
    // check, read once here and carried into the labels like the rest of the plan.
    const edge = parseAppEdgeConfig(app.edgeConfig);
    const challenge = await challengeActive(app.id, edge.challenge);
    // In the labels too, so it is still asked for if the edge loses its own route.
    const password = guardPassword(
        edge.password,
        app.environment.pullRequest !== null || (release !== undefined && !release.cutover)
    );
    const waf =
        resolvedWaf.allowLists.length > 0 ||
        resolvedWaf.deny.length > 0 ||
        resolvedWaf.presets.length > 0 ||
        resolvedWaf.rules.length > 0 ||
        resolvedWaf.requireLogin ||
        resolvedWaf.browserIntegrity ||
        resolvedWaf.sqlInjectionProtection ||
        resolvedWaf.xssProtection ||
        wafProtectionsNeedGuard(resolvedWaf.protections) ||
        resolvedWaf.frameProtection ||
        challenge ||
        password
            ? // The login address rides along for the same reason it does on a local
              // route: the remote server's guard would otherwise redirect to whatever
              // address it was deployed with. Baked in at deploy here rather than
              // applied live, which is how everything else in this plan reaches a
              // remote server - so changing the Polaris domain reaches these routes on
              // their next deploy.
              {
                  ...resolvedWaf,
                  frameAncestors: frameRuleOf(resolvedWaf),
                  challenge,
                  password,
                  reserve: edge.reserve?.hash,
                  loginUrl: resolvedWaf.requireLogin ? await appBaseUrl() : undefined,
                  loginKeys: resolvedWaf.requireLogin ? await edgeLoginKeys() : undefined
              }
            : undefined;
    // A private address keeps asking for a sign-in on the route its labels draw, so
    // it stays closed whenever the edge's own route for it is missing.
    const privateLogin = app.domains.some((domain) => parsePrivateAccess(domain.privateAccess))
        ? { loginUrl: await appBaseUrl(), loginKeys: await edgeLoginKeys() }
        : null;

    // Publish the app on a stable host port so it is reachable over the host's IP
    // (intranet) with no proxy. The container port is the app's stored listening
    // port (set at create, editable), falling back to what the last deploy read from
    // the image, a domain's target port or a source default; the host port is derived
    // from the app id so it stays consistent across redeploys without a schema column.
    const storedPort = typeof source.port === "number" ? source.port : undefined;
    const containerPort = containerPortOf(app);
    // A game server is reached by typing an address into a game, not by a proxy, so
    // it publishes on the port that game expects (25565, 19132) instead of the
    // derived one nobody would guess. Pinned at install; absent for everything else.
    const storedHostPort = typeof source.hostPort === "number" ? source.hostPort : undefined;
    const hostProtocol = source.hostProtocol === "udp" ? "udp" : undefined;
    // The one host address every published port binds, when not all of them: the
    // network filter's DNS server takes port 53 on the LAN address only, so it does not
    // collide with the machine's own resolver on a loopback address of :53.
    const hostIp =
        typeof source.hostIp === "string" && isIP(source.hostIp) !== 0 ? source.hostIp : undefined;
    // Further doors into the same service (a Java Minecraft server that Bedrock
    // clients join answers on a UDP port beside its own).
    // TCP proxies added from the service's networking panel publish the same way.
    const extraPorts =
        Array.isArray(source.extraPorts) || Array.isArray(source.tcpProxies)
            ? [
                  ...(Array.isArray(source.extraPorts) ? source.extraPorts : []),
                  ...(Array.isArray(source.tcpProxies) ? source.tcpProxies : [])
              ].flatMap((entry: unknown) => {
                  if (typeof entry !== "object" || entry === null) return [];
                  const port = entry as { host?: unknown; container?: unknown; protocol?: unknown };
                  if (typeof port.host !== "number" || typeof port.container !== "number")
                      return [];
                  return [
                      {
                          host: port.host,
                          container: port.container,
                          ...(port.protocol === "udp" ? { protocol: "udp" as const } : {}),
                          ...(hostIp ? { hostIp } : {})
                      }
                  ];
              })
            : [];

    // Everything a builder produces from source reads PORT to decide where to
    // listen - it is the convention every framework and every buildpack follows -
    // and until now nothing set it, so a service only answered on the port the plan
    // published because that port and the framework's own default happened to be
    // 3000. Set it to what the plan actually publishes, and never over a value the
    // owner set for themselves.
    if (app.sourceType !== "image" && env.PORT === undefined) env.PORT = String(containerPort);

    // And the address it listens on. A framework that defaults to localhost is
    // right on a laptop and unreachable in a container: it builds, it starts, it
    // logs that it is serving, and every request from outside the container is
    // refused. Astro's Node adapter is one, and it fails this way silently - the
    // deployment looks healthy and answers nothing.
    //
    // 0.0.0.0 is the container convention and what the platforms this is modeled
    // on set; a service that publishes only one port is not made reachable by
    // binding narrower. Never over a value the owner set for themselves.
    if (app.sourceType !== "image" && env.HOST === undefined) env.HOST = "0.0.0.0";

    // NAS mounts the volumes bind onto: one per distinct storage connection a nas
    // volume uses, so the deploy kernel-mounts each at `<mount_root>/<id>` before the
    // container comes up - the bind `<mount_root>/<id>/<subpath>` then lands on the NAS.
    // A server folder saved before two accounts' paths were kept apart may be
    // the same folder as another account's; the one that came second yields.
    for (const volume of app.volumes) {
        if (volume.kind !== "bind" || !volume.source) continue;
        if (
            await bindSourceClaimed(
                ownerId,
                app.target.hostId,
                volume.source,
                volume.id,
                volume.createdAt
            )
        )
            throw new Error(
                `The server folder of volume ${volume.name} is in use by another account. Choose a different path.`
            );
    }
    const nasConnectionIds = [
        ...new Set(
            app.volumes
                .filter((volume) => volume.kind === "nas" && volume.connectionId)
                .map((volume) => volume.connectionId as string)
        )
    ];
    // A share that cannot be resolved (its device is away, or is not the one the
    // connection remembers) is a refusal, never a deploy without the mount: the
    // volume would bind onto an empty folder on this machine's own disk.
    const mounts = await Promise.all(
        nasConnectionIds.map(async (id) => {
            let missing: { reason: ShareMissing; device: string | null };
            try {
                const mount = await resolveMountTarget(id, ownerId);
                if (mount) return mount;
                missing = { reason: "no-share", device: null };
            } catch (error) {
                missing = shareMissingReason(error);
            }
            const named = await prisma.storageConnection
                .findUnique({ where: { id }, select: { name: true } })
                .catch(() => null);
            const running = app.desiredState === "running" && app.currentDeploymentId !== null;
            throw new Error(
                shareMissingMessage(
                    await getUserLocale(ownerId),
                    missing.reason,
                    named?.name ?? id,
                    running,
                    missing.device
                )
            );
        })
    );

    const replaced =
        cutover && app.currentDeploymentId && app.currentDeploymentId !== release.id
            ? await prisma.deployment.findUnique({
                  where: { id: app.currentDeploymentId },
                  select: { replicas: true }
              })
            : null;

    // A Dockerfile that was written to see its own directory and nothing above it.
    const ownFolder =
        app.sourceType === "dockerfile" && build.ownFolder === true
            ? normalizeRoot(
                  typeof source.rootDirectory === "string" ? source.rootDirectory : undefined
              )
            : undefined;

    const plan: AppDeployPlan = {
        ref,
        mounts,
        // A kept release publishes on a port of its own, derived from the deployment
        // rather than the app, so it does not fight the release it stands beside for
        // the service's port.
        expose: {
            host: storedHostPort ?? hostPortForApp(kept ? release.id : app.id),
            container: containerPort,
            ...(hostProtocol ? { protocol: hostProtocol } : {}),
            ...(hostIp ? { hostIp } : {})
        },
        // Kept off the host's interfaces when the operator said so. Never a kept
        // release: those are each reached on a port of their own, which is the whole
        // of how the release beside the current one stays reachable.
        private: !app.publishPort && !kept,
        ...(cutover ? { alias: base.name } : {}),
        ...(replaced?.replicas ? { aliasCopies: replaced.replicas } : {}),
        edge,
        ...(extraPorts.length > 0 ? { extraPorts } : {}),
        // When the user has not pinned a container port, the value above is a guess
        // (a domain's target port or a source default); let the runtime refine it from
        // the image's own exposed port so IP:port reaches a live socket, not a dead one.
        autoContainerPort: storedPort === undefined,
        build: {
            method: (app.sourceType as AppDeployPlan["build"]["method"]) ?? "image",
            name: app.slug,
            imageRef,
            // Both derived from the root directory: a monorepo's one app is built from a
            // context that stays the whole repository (the lockfile and the shared
            // packages it needs are above it), with the builder pointed at its own
            // directory inside that context.
            dockerfilePath: ownFolder
                ? insideFolder(ownFolder, source.dockerfilePath)
                : resolveDockerfilePath(
                      typeof source.rootDirectory === "string" ? source.rootDirectory : undefined,
                      typeof source.dockerfilePath === "string" ? source.dockerfilePath : undefined
                  ),
            rootDirectory: ownFolder
                ? undefined
                : normalizeRoot(
                      typeof source.rootDirectory === "string" ? source.rootDirectory : undefined
                  ),
            contextPath: ".",
            composeYaml: typeof source.composeYaml === "string" ? source.composeYaml : undefined,
            // Read whole through the same parser the settings card uses, so a
            // stored value that no longer validates is no option at all.
            ...storedBuildOptions(build),
            ...storedBuildLimits(app.id, build)
        },
        env,
        replicas: app.replicas,
        limits: limitsOf(app),
        // Extra external networks the service joins: the networks of the operator's
        // own it was asked to join,
        // under the names their services call it by (its own name when none given).
        ...(() => {
            const external = externalNetworkPlan(
                storedExternalNetworks(app.externalNetworks).map((entry) => ({
                    ...entry,
                    aliases: entry.aliases.length > 0 ? entry.aliases : [app.slug]
                }))
            );
            const extra = external.networks;
            return {
                extraNetworks: extra.length > 0 ? extra : undefined,
                ...(Object.keys(external.aliases).length > 0
                    ? { networkAliases: external.aliases }
                    : {})
            };
        })(),
        // A release changing over beside the one serving, with volumes it is allowed
        // to share for those seconds, mounts the service's own named volumes rather
        // than being handed empty ones of its own.
        ...(cutover && app.volumes.some((volume) => volume.kind !== "bind" && volume.kind !== "nas")
            ? { sharedVolumesFrom: base.project }
            : {}),
        waf,
        // Disabled domains keep their record but are left out of the plan so no route
        // labels are emitted for them until they are turned back on. A kept release
        // carries only its own hostname; the service's own domains are re-pointed at
        // it by the edge on promote, so no two releases ever claim the same address.
        domains: app.domains
            .filter(
                (domain) =>
                    domain.enabled &&
                    (kept ? domain.deploymentId === release.id : domain.deploymentId === null)
            )
            .map((domain) => {
                const access = parsePrivateAccess(domain.privateAccess);
                return {
                    hostname: domain.hostname,
                    targetPort: domain.targetPort,
                    pathPrefix: domain.pathPrefix ?? undefined,
                    certResolver: domain.certResolver as "le" | "internal" | "none",
                    ...(access && privateLogin
                        ? {
                              waf: withPrivateAccess(
                                  {
                                      ...resolvedWaf,
                                      frameAncestors: frameRuleOf(resolvedWaf),
                                      challenge,
                                      password,
                                      reserve: edge.reserve?.hash,
                                      ...privateLogin
                                  },
                                  access
                              )
                          }
                        : {})
                };
            }),
        volumes: app.volumes.map((volume) => ({
            mountPath: volume.mountPath,
            ...volumeMountSource(volume)
        })),
        ...(files.length > 0 ? { files } : {}),
        healthcheck,
        restart,
        ...hardeningPlan(app.hardening),
        // A move starts the release already serving, whose command has run.
        ...(app.preDeployCommand && !onto ? { preDeploy: app.preDeployCommand } : {}),
        // The image's command replaced, for a one-click service whose image does
        // nothing without its arguments (MinIO's `server /data`).
        ...(Array.isArray(source.command) &&
        source.command.length > 0 &&
        source.command.every((part): part is string => typeof part === "string")
            ? { command: source.command }
            : {}),
        ...(Array.isArray(source.entrypoint) &&
        source.entrypoint.length > 0 &&
        source.entrypoint.every((part): part is string => typeof part === "string")
            ? { entrypoint: source.entrypoint }
            : {})
    };
    // Which networks it joins: the proxy network alone in a shared environment,
    // else its environment's own (or its links'), plus the proxy network only when
    // the edge has to dial it there.
    const routed = plan.domains.length > 0 || (await hasTunnel(app.id));
    const { healthPath, startSeconds } = parseAppEdgeConfig(app.edgeConfig).balancing;
    // And its private names, `<name>.polaris.internal`, on a network of their own
    // (see `deploy/private-names.ts`), with the forwarder that answers port 80 for
    // it where it listens elsewhere - plain compose only.
    const names = await prepareDeployNames({
        kind: "application",
        id: app.id,
        slug: app.slug,
        privateNetwork: app.privateNetwork,
        environment: app.environment,
        projectSlug: project.slug,
        target: app.target,
        kept
    });
    // The proxy an environment that limits its outgoing connections goes out by,
    // underneath a proxy of the service's own.
    const outgoing = await outgoingRules.holdToOutgoing(app, app.environment, app.target);
    const networks = networksForService({
        environment: app.environment,
        serviceId: app.id,
        target: app.target,
        published: !plan.private,
        routed,
        names: names.enabled,
        crossLinks: names.crossLinks
    });
    // The port-80 forwarder only beside a service that speaks HTTP: never a game
    // server, a database or anything else whose port is a protocol of its own
    // (see `deploy/portless.ts`). The catalog is asked only when the source
    // has not already answered.
    const forwards =
        names.enabled &&
        app.target.runtime === "compose" &&
        speaksHttp(source, await declaredProtocol(app.id, source));
    // Something sends visitors to it, so it counts as up only once it accepts
    // connections on its port - that is the moment the edge is moved onto it.
    const planned: AppDeployPlan = {
        ...plan,
        networks,
        ...(outgoing ? { env: { ...outgoing, ...plan.env }, private: true } : {}),
        ...(routed ? { awaitPort: true } : {}),
        ...(startSeconds ? { awaitMs: startSeconds * 1000 } : {}),
        ...(cutover && healthPath && plan.domains[0]
            ? { awaitPath: { path: healthPath, host: plan.domains[0].hostname } }
            : {}),
        ...(names.enabled
            ? {
                  networkAliases: { ...plan.networkAliases, ...names.networkAliases },
                  ...(forwards ? { forwardPort: containerPort } : {})
              }
            : {})
    };
    // The Matter bridge alone runs on the host's own network (see
    // `deploy/host-network.ts`): nothing published, no route, no names. Never a
    // kept or overlapping release, which would be a second copy on the same ports.
    const hostImage = kept || cutover ? null : await hostNetworkImageFor(app);
    const finalPlan =
        hostImage && planned.build.imageRef === hostImage ? hostNetworkPlan(planned) : planned;
    let gitSource: GitSource | undefined;
    if (typeof source.repoUrl === "string" && source.repoUrl) {
        gitSource = {
            repoUrl: source.repoUrl,
            // The same answer auto-deploy watches: a branch environment builds every
            // service in it from its branch.
            branch: trackedBranch(app, app.environment) || undefined,
            ...(ownFolder ? { onlyDirectory: ownFolder } : {})
        };
        // Cloned with the project owner's own account, so their private repositories
        // build; on GitHub it falls back to the App installation an administrator put
        // on them. The address decides which, not the note left on the service when it
        // was created: that note is only written when the repository was picked, and
        // one pasted by hand has to clone the same way.
        const access = await cloneAccess(ownerId, gitSource.repoUrl);
        if (access) {
            if (access.identity) {
                gitSource.authHeader = access.identity.header;
                gitSource.authAs = access.identity.as;
            }
            // Asked only if the clone is refused, and asked of the server rather
            // than guessed at from what git printed.
            gitSource.explain = access.explain;
        }
    }
    // A folder somebody uploaded is built the way a clone is, from the newest upload.
    const upload = gitSource ? null : sourceUpload.uploadedSourceOf(source);
    const uploadArchive = upload ? sourceUpload.uploadedSourcePath(app.id, upload.id) : undefined;
    // What this service says about building itself, over and above what the clone
    // turns out to contain. Only a source build without a Dockerfile consults it:
    // a Dockerfile states its own everything.
    const buildCommands: BuildCommands | undefined =
        plan.build.method === "nixpacks"
            ? {
                  rootDirectory: plan.build.rootDirectory,
                  port: containerPort,
                  installCommand: stringOrNull(build.installCommand),
                  buildCommand: stringOrNull(build.buildCommand),
                  startCommand: stringOrNull(build.startCommand),
                  outputDirectory: stringOrNull(build.outputDirectory),
                  runtimeVersion: stringOrNull(build.runtimeVersion),
                  // Set on every service created since the other languages were
                  // detected, and on one that names its own runtime version. A
                  // service the builder already deploys stays on the builder.
                  languages:
                      build.languageImages === true || stringOrNull(build.runtimeVersion) !== null
              }
            : undefined;
    return {
        plan: finalPlan,
        target: app.target,
        gitSource,
        followsTags: gitSource ? trackedTags(app, app.environment) : null,
        uploadArchive,
        ...(ownFolder ? { onlyDirectory: ownFolder } : {}),
        buildConfig: app.buildConfig,
        buildCommands,
        keepsHistory: deployReleases.keepsReleases(app),
        liveNames: names.enabled && !kept && !finalPlan.hostNetwork ? names.live : null,
        cutover: release ? cutover : await changesOver(app, ownerId),
        closesPort,
        environmentId: app.environmentId,
        unresolved: references.unresolved,
        imageRefChange: imageRef !== storedImage ? imageRef : undefined
    };
}

/** Keep a changed image on the service, so what Polaris shows and checks for
 *  updates is the image it runs. */
async function saveImageRef(applicationId: string, imageRef: string): Promise<void> {
    const app = await prisma.application.findUnique({
        where: { id: applicationId },
        select: { sourceConfig: true }
    });
    if (!app) return;
    const source = JSON.parse(app.sourceConfig) as Record<string, unknown>;
    if (source.imageRef === imageRef) return;
    await prisma.application.update({
        where: { id: applicationId },
        data: { sourceConfig: JSON.stringify({ ...source, imageRef }) }
    });
}

/**
 * `runsCutover`, with the one fact about the edge it cannot know by itself. This
 * host's edge is routed from the files Polaris writes. Another server's is asked -
 * one connection - and only once nothing else has ruled the change-over out; a
 * server that cannot be asked is taken as the older kind, and recreated in place.
 */
async function changesOver(
    app: Parameters<typeof deployReleases.runsCutover>[0] & {
        target: { kind: string; hostId: string | null };
        currentDeploymentId: string | null;
        volumes: readonly { name: string; kind: string; createdAt: Date }[];
    },
    ownerId: string
): Promise<boolean> {
    const hostId = app.target.kind === "local" ? null : app.target.hostId;
    if (!deployReleases.runsCutover(app, { followsPushedRoutes: true })) return false;
    if ((await deployReleases.volumesNotYetMade(app)).length > 0) return false;
    if (!hostId) return true;
    const { readServerEdge } = await import("./deploy/server-edge");
    return deployReleases.runsCutover(app, {
        followsPushedRoutes: (await readServerEdge(hostId, ownerId)).pushable
    });
}

/** A service's or database's stored ceilings as a plan carries them. */
export function limitsOf(row: {
    cpuLimit: number | null;
    memoryLimitMb: number | null;
    /** A service handed the machine's NVIDIA cards; a database never is. */
    useGpu?: boolean;
}): AppDeployPlan["limits"] {
    if (row.cpuLimit === null && row.memoryLimitMb === null && !row.useGpu) return undefined;
    return {
        ...(row.cpuLimit !== null ? { cpus: row.cpuLimit } : {}),
        ...(row.memoryLimitMb !== null ? { memoryMb: row.memoryLimitMb } : {}),
        ...(row.useGpu ? { gpus: "all" as const } : {})
    };
}

/** The Dockerfile's path as seen from the only folder the build is given. */
function insideFolder(folder: string, stored: unknown): string {
    const path = (typeof stored === "string" ? stored : "").trim().replace(/^(\.?\/)+/, "");
    return (path.startsWith(`${folder}/`) ? path.slice(folder.length + 1) : path) || "Dockerfile";
}

/** A stored setting as a command, or null when it was never set. Blank is not an
 *  instruction to run nothing - it is the field left alone. */
function stringOrNull(value: unknown): string | null {
    return typeof value === "string" && value.trim() ? value.trim() : null;
}

/** Merge environment-scoped and application-scoped env vars (app wins), decrypting
 *  any secret values. */
/**
 * Put a variable change into every running service it affects, so new values
 * take effect without a manual redeploy (Vercel-style). Application scope hits the
 * one service; environment scope hits every deployed service that shares it.
 * Each is started again from its live release's kept image rather than rebuilt
 * (see `restartFromKeptImage`). Best-effort and only for running apps - a change on
 * one that is stopped or was never deployed applies when it next starts.
 */
export async function redeployForEnvScope(
    scope: "application" | "environment",
    scopeId: string,
    ownerId: string,
    actorId: string | null,
    audit?: Record<string, unknown>
): Promise<void> {
    const where =
        scope === "application"
            ? {
                  id: scopeId,
                  environment: { project: { ownerId } },
                  currentDeploymentId: { not: null },
                  desiredState: "running"
              }
            : {
                  environmentId: scopeId,
                  environment: { project: { ownerId } },
                  currentDeploymentId: { not: null },
                  desiredState: "running"
              };
    const apps = await prisma.application.findMany({ where, select: { id: true } });
    for (const app of apps) {
        await restartFromKeptImage(app.id, ownerId, actorId, "variables", audit).catch(
            () => undefined
        );
    }
}

/**
 * Where a deployed application reports its crashes, and where it reads its
 * feature flags, handed to it without anybody setting anything up.
 *
 * The project it belongs to gets a telemetry project the first time one of its
 * services is deployed, and every service in it reports to the same address -
 * which service and which environment an event came from travels on the event,
 * the way every Sentry client already sends it.
 *
 * Two names for one value: `SENTRY_DSN` is what every client reads without being
 * told to, and `POLARIS_TELEMETRY_DSN` is what an application that wants to be
 * explicit about it can read instead.
 *
 * The address is the one Polaris hands out everywhere else. A container that
 * cannot resolve it - a LAN-only install whose app domain is an mDNS name - will
 * simply fail to send, and the operator can point it somewhere reachable by
 * setting `SENTRY_DSN` themselves, which wins over this. Never overwritten, for
 * exactly that reason: somebody who has set their own is reporting to their own
 * Sentry and must keep doing so.
 */
async function telemetryEnv(environmentId: string): Promise<Record<string, string>> {
    try {
        const environment = await prisma.environment.findUnique({
            where: { id: environmentId },
            select: {
                name: true,
                flagKeyVersion: true,
                project: {
                    select: { id: true, name: true, slug: true, ownerId: true, orgId: true }
                }
            }
        });
        if (!environment) return {};

        const [{ projectForDeploy, dsnFor }, { appBaseUrl }, { polarisProjectIds }] =
            await Promise.all([
                import("@/lib/telemetry/project-service"),
                import("@/lib/domain-service"),
                import("@/lib/deploy/managed-projects")
            ]);
        // An app Polaris installed is not the operator's code to debug, and a
        // telemetry project for it was only ever an empty "Marketplace" card.
        if ((await polarisProjectIds()).has(environment.project.id)) return {};
        const project = await projectForDeploy(environment.project);
        return {
            ...flagEnv(await appBaseUrl(), environmentId, environment.flagKeyVersion),
            SENTRY_DSN: dsnFor(project, await appBaseUrl()),
            POLARIS_TELEMETRY_DSN: dsnFor(project, await appBaseUrl()),
            SENTRY_ENVIRONMENT: environment.name,
            ...otlpEnv(otlpEndpointFor(dsnFor(project, await appBaseUrl())), environment.name)
        };
    } catch (error) {
        // A deploy must not fail because the crash reporting could not be set up.
        console.error("polaris: could not prepare a telemetry address for a deploy:", error);
        return {};
    }
}

/**
 * What every service is told about where it runs, without anybody setting it.
 *
 * The names and addresses an application otherwise has to be told by hand, and
 * gets wrong when it is copied: a preview that still says it is production in
 * its own logs, a service that builds its callback URL from a hostname pasted in
 * last year. Underneath everything the operator sets, like the telemetry
 * address, so a value somebody chose always wins.
 */
async function systemEnv(
    environmentId: string,
    applicationId: string
): Promise<Record<string, string>> {
    const app = await prisma.application.findUnique({
        where: { id: applicationId },
        select: {
            id: true,
            slug: true,
            name: true,
            currentDeploymentId: true,
            privateNetwork: true,
            keepReleases: true,
            volumes: { select: { id: true } },
            target: { select: { kind: true, hostId: true } },
            environment: {
                select: {
                    id: true,
                    name: true,
                    branch: true,
                    pullRequest: true,
                    project: { select: { id: true, name: true, slug: true } }
                }
            },
            domains: {
                where: { enabled: true, deploymentId: null, kind: { not: "lan" } },
                select: { hostname: true },
                orderBy: { createdAt: "asc" },
                take: 1
            }
        }
    });
    if (!app || app.environment.id !== environmentId) return {};
    const release = await deployReleases.currentReleaseRef(app);
    const domain = app.domains[0]?.hostname;
    // Its private name where this deploy gives its container that name: not on a
    // server that gives none, not to a release kept beside others, and not while
    // another service of the environment keeps it.
    const name = privateNameOf(app);
    const named =
        namesOn(app.target) &&
        !deployReleases.keepsReleases(app) &&
        (await answeringLabels({ ...app, kind: "application" }, app.environment.id)).includes(name);
    return {
        POLARIS_PROJECT_ID: app.environment.project.id,
        POLARIS_PROJECT_NAME: app.environment.project.name,
        POLARIS_ENVIRONMENT_ID: app.environment.id,
        POLARIS_ENVIRONMENT_NAME: app.environment.name,
        POLARIS_SERVICE_ID: app.id,
        POLARIS_SERVICE_NAME: app.name,
        POLARIS_PRIVATE_DOMAIN: named ? privateDomain(name) : release.address,
        ...(domain ? { POLARIS_PUBLIC_DOMAIN: domain } : {}),
        ...(app.environment.branch ? { POLARIS_GIT_BRANCH: app.environment.branch } : {}),
        ...(app.environment.pullRequest !== null
            ? { POLARIS_PULL_REQUEST: String(app.environment.pullRequest) }
            : {})
    };
}

/** What lets a project that may send email do it, or nothing. */
async function projectEmailEnv(environmentId: string): Promise<Record<string, string>> {
    try {
        const environment = await prisma.environment.findUnique({
            where: { id: environmentId },
            select: { projectId: true }
        });
        if (!environment) return {};
        const [{ emailEnv }, { appBaseUrl }] = await Promise.all([
            import("@/lib/mail-server/app-mail/senders"),
            import("@/lib/domain-service")
        ]);
        return await emailEnv(environment.projectId, await appBaseUrl());
    } catch (error) {
        // A deploy must not fail because of the email it might send.
        console.error("polaris: could not prepare a project's email address for a deploy:", error);
        return {};
    }
}

/** Where its apps keep values and files, or nothing. */
async function projectStoreEnv(environmentId: string): Promise<Record<string, string>> {
    try {
        const [{ storeEnv }, { appBaseUrl }] = await Promise.all([
            import("@/lib/deploy/app-store/env"),
            import("@/lib/domain-service")
        ]);
        return await storeEnv(environmentId, await appBaseUrl());
    } catch (error) {
        // A deploy must not fail because of what the app might keep.
        console.error("polaris: could not prepare a project's store for a deploy:", error);
        return {};
    }
}

export async function mergedEnv(
    environmentId: string,
    applicationId: string
): Promise<Record<string, string>> {
    const rows = await prisma.envVar.findMany({
        where: {
            OR: [
                { scopeType: "environment", scopeId: environmentId },
                { scopeType: "application", scopeId: applicationId }
            ]
        }
    });
    // Environment scope first, then application scope overrides it.
    rows.sort(
        (a, b) =>
            (a.scopeType === "environment" ? -1 : 1) - (b.scopeType === "environment" ? -1 : 1)
    );
    // Underneath everything the operator set, so their own value wins.
    const reported = await telemetryEnv(environmentId);
    const env: Record<string, string> = {
        ...(await systemEnv(environmentId, applicationId)),
        ...(await projectEmailEnv(environmentId)),
        ...(await projectStoreEnv(environmentId)),
        ...reported
    };
    // Linked variable groups sit under the environment's shared variables and
    // the service's own, so either of those wins a key a group also sets.
    for (const layer of await groupLayers(applicationId)) Object.assign(env, layer.values);
    for (const row of rows) {
        const value = decryptedValue(row);
        if (value !== null) env[row.key] = value;
    }
    return withoutOurFlagKey(withoutOurOtlp(env), reported);
}

/**
 * Deploy an application: create a queued Deployment row and run it through the
 * per-target queue. Returns the deployment id immediately; the run streams its
 * output to the deployment's log file and updates the row's status.
 */
export async function deployApplication(
    applicationId: string,
    ownerId: string,
    /** Who asked for it, or null when nobody did - a push, the autoscaler, a
     *  sweep. The history then names the owner, and the audit trail nobody. */
    userId: string | null,
    meta?: {
        commitMessage?: string;
        commitSha?: string;
        authorName?: string;
        authorAvatarUrl?: string;
        /** What started it, for the history. Manual when nobody says. */
        trigger?: DeploymentTrigger;
        /** A release built on somebody's own machine and uploaded: loaded and run
         *  as it is, with nothing cloned or built. */
        prebuilt?: { image: string; archive: string; bytes: number };
        /** More to say on the audit entry, such as the API key that asked. */
        audit?: Record<string, unknown>;
        /** Close the service's host port with this release (see `buildAppPlan`). */
        closePort?: boolean;
        /** Let this release through a service that blocks vulnerable ones: the
         *  person who asked and when are recorded on it (`deployAnyway`). */
        securityOverride?: boolean;
        /** The server a move starts the new copy on, which becomes the service's
         *  own once this release is promoted (see lib/server-moves). */
        onto?: string;
        /** Build every step again instead of reusing what earlier builds left. */
        noCache?: boolean;
    },
    /** Run a kept release image instead of building: a rollback, or the live
     *  release started again with changed variables. */
    rollback?: RollbackSource
): Promise<string> {
    await refuseWhileCopying(applicationId);
    const onto = meta?.onto;
    if (!onto) await serverMoves.refuseWhileMoving(applicationId);
    const planNow = () =>
        buildAppPlan(applicationId, ownerId, undefined, meta?.closePort === true, onto);
    let built = await planNow();
    let { plan, buildCommands } = built;
    const { target, keepsHistory } = built;
    // A kept image was made from the image the service ran before, so a service
    // that now needs another one pulls it instead of running the kept one.
    const keptImage = built.imageRefChange ? undefined : rollback?.imageTag;
    const scaled =
        rollback?.kind === "scale" && keptImage
            ? await prisma.deployment.findUnique({
                  where: { id: rollback.deploymentId },
                  select: { id: true, commitSha: true, cutover: true, commitVars: true }
              })
            : null;
    // On another server there is nothing to change over beside: the copy it
    // replaces runs where it always did.
    const cutover = built.cutover && !scaled && !onto;
    // A service started with `${{postgres.DATABASE_URL}}` as its literal
    // connection string fails in words that name nothing Polaris could have told
    // it, so the deploy is refused here instead, naming the reference.
    if (built.unresolved.length > 0) {
        throw new Error(
            `${built.unresolved.join(", ")} ${built.unresolved.length === 1 ? "refers" : "refer"} to nothing in this environment. Check the name, or deploy the database it names first.`
        );
    }
    // A rollback or an uploaded release runs an image that already exists, so
    // there is no source to reach and nothing to clone.
    const prebuilt = rollback ? undefined : meta?.prebuilt;
    let gitSource = rollback || prebuilt ? undefined : built.gitSource;
    const uploadArchive = rollback || prebuilt ? undefined : built.uploadArchive;
    const fromSource = plan.build.method === "dockerfile" || plan.build.method === "nixpacks";
    if (fromSource && !rollback && !prebuilt && !gitSource && !uploadArchive) {
        throw new Error(
            "This service has no source yet. Upload a folder or connect a repository first."
        );
    }
    // Where a build from source runs, when that is not where the service does.
    const builder =
        gitSource || uploadArchive
            ? await resolveBuildMachine({ buildConfig: built.buildConfig, target }, ownerId)
            : null;

    // Asked before anything is started, and refused here rather than eight
    // minutes later at the clone.
    //
    // A deploy that cannot reach its own source has one outcome, and it is worth
    // nothing to anybody: a queued row, a build slot, a log full of git's words
    // about a terminal, and a failed release on the board. The question is one
    // cheap request, the answer is the sentence that says what to go and do, and
    // the account's owner is told their link has stopped working at the same
    // time - which is how they find out before the next thing needs it.
    if (gitSource) {
        const reach = await repoReach(ownerId, gitSource.repoUrl);
        if (reach) throw new Error(reach);
    }

    // Resolve the commit + author so the deployment shows who shipped it, Railway-
    // style. The provided meta (webhook / poller) wins; otherwise resolve the branch
    // head from GitHub. Best-effort - a private repo without a token just has none.
    // A rollback carries the commit of the release it goes back to.
    let commitMessage = (rollback?.commitMessage ?? meta?.commitMessage)?.trim() || null;
    let commitSha = (rollback ? rollback.commitSha : meta?.commitSha) || null;
    let authorName = rollback ? rollback.authorName : (meta?.authorName ?? null);
    let authorAvatarUrl = rollback ? rollback.authorAvatarUrl : (meta?.authorAvatarUrl ?? null);
    const wantsTag = Boolean(gitSource && built.followsTags && !commitSha);
    if (gitSource && (!authorAvatarUrl || wantsTag)) {
        const repository = await sourceRepository(ownerId, gitSource.repoUrl).catch(() => null);
        // Deployed by hand, a service that follows tags gets the newest of them, not
        // whatever its branch holds between two.
        let tag: string | null = null;
        if (wantsTag && built.followsTags) {
            const tags = (await repository?.tags()) ?? null;
            if (!tags)
                throw new Error("This repository's tags could not be read. Try again in a moment.");
            const newest = newestTag(tags, built.followsTags);
            if (!newest)
                throw new Error(
                    `No tag in ${repository?.name} matches ${built.followsTags} yet. Push one, or follow a branch instead in this service's settings.`
                );
            tag = newest.name;
            commitSha = newest.sha;
        }
        if (repository) {
            const commit = await repository
                .latestCommit(commitSha ?? gitSource.branch ?? "HEAD")
                .catch(() => null);
            if (commit) {
                commitSha = commitSha ?? commit.sha;
                commitMessage =
                    commitMessage ??
                    (tag
                        ? taggedMessage(tag, commit.message)
                        : commit.message.split("\n")[0]?.trim() || null);
                authorName = authorName ?? commit.authorName;
                authorAvatarUrl = commit.authorAvatarUrl;
            }
        }
    }

    // What the commit's own `polaris.yaml` says, before the release is planned from it.
    // One that is wrong becomes a failed release rather than a refusal: a push has
    // nobody waiting for the answer, and would be tried again forever.
    let fileJobs =
        rollback && (rollback.kind ?? "rollback") === "rollback"
            ? await jobsOfRelease(rollback.deploymentId)
            : null;
    let fileProblem: string | null = null;
    if (gitSource) {
        try {
            const applied = await applyRepoFile(
                applicationId,
                ownerId,
                {
                    repoUrl: gitSource.repoUrl,
                    ref: commitSha ?? gitSource.branch ?? "HEAD",
                    sha: commitSha
                },
                plan.expose?.container ?? 3000
            );
            fileJobs = storedJobs(applied.jobs);
            if (applied.changed) {
                built = await planNow();
                ({ plan, buildCommands } = built);
                gitSource = built.gitSource;
            }
        } catch (error) {
            if (!(error instanceof RepoFileError)) throw error;
            fileProblem = error.message;
        }
    }

    // What an administrator lets services do is asked of a new release only: one already
    // accepted is started again, put back or moved whatever the rules say today.
    const held =
        rollback || onto
            ? { refuseRoot: false }
            : await holdToServiceRules(
                  applicationId,
                  !prebuilt && plan.build.method === "image" ? (plan.build.imageRef ?? null) : null,
                  ["variables", "settings", "scale"].includes(meta?.trigger ?? "")
              );

    const deployment = await prisma.deployment.create({
        data: {
            targetId: target.id,
            deployableType: "application",
            deployableId: applicationId,
            status: "queued",
            fileJobs,
            triggeredById: userId ?? ownerId,
            commitMessage,
            commitSha,
            authorName,
            authorAvatarUrl,
            isolated: keepsHistory || cutover,
            cutover,
            commitVars: scaled ? scaled.commitVars : true,
            // Promoted, it stores the service's port as closed (`promoteRelease`).
            closesPort: built.closesPort,
            // Where its image is built, when that is not where it runs - so the
            // history says which machine did the work.
            builtOn: builder?.name ?? null,
            // What the edge dials once this is serving (see `copiesOf`).
            replicas: plan.replicas,
            // Only a rollback points back at the release it restored; a variable
            // change re-runs the live one and is not a step back.
            rollbackOfId:
                rollback && (rollback.kind ?? "rollback") === "rollback"
                    ? rollback.deploymentId
                    : null,
            trigger: rollback ? (rollback.kind ?? "rollback") : (meta?.trigger ?? "manual"),
            ...(meta?.securityOverride
                ? { securityOverrideById: userId, securityOverrideAt: new Date() }
                : {})
        }
    });
    startedInThisProcess(deployment.id);
    // Put it in the commit's deployment box before anything else happens, so a
    // deploy that then sits on a busy target's queue is visible on GitHub as
    // queued rather than as nothing at all. Awaited rather than left running: the
    // id it records is what the states after it are posted against, and a build
    // that started first would find nothing to post against.
    await announceDeployQueued(deployment.id);
    if (built.imageRefChange) await saveImageRef(applicationId, built.imageRefChange);
    // Every deploy is on the audit trail, whatever started it - a screen, the API,
    // a push, a rollback, a one-press fix, an installed app's redeploy. There are
    // more than twenty ways in and this is the one way through, so it is said
    // here rather than by each of them (and forgotten by most, as it was). Loaded
    // here, not at the top: the audit writer brings the sign-in stack with it.
    const { recordDeployAudit } = await import("./deploy-audit");
    await recordDeployAudit({
        actorId: userId,
        action: "deploy.app.deploy",
        targetType: "application",
        targetId: applicationId,
        metadata: { deploymentId: deployment.id, trigger: deployment.trigger, ...meta?.audit }
    });
    if (fileProblem !== null) {
        await settleDeployment(deployment.id, {
            status: "failed",
            error: fileProblem,
            finishedAt: new Date()
        });
        await notifyDeployFinished({ deploymentId: deployment.id, ownerId, ok: false });
        return deployment.id;
    }
    // A release that runs beside the one before it needs a project and names of its
    // own before the plan is handed to the runtime, and one that keeps its history
    // also the hostname it will answer on. Only those cases pay for the second plan.
    let planned = plan;
    let liveNames = built.liveNames;
    if (keepsHistory || cutover) {
        const release = { id: deployment.id, commitSha, cutover };
        if (keepsHistory) {
            await ensureReleaseDomain(applicationId, release).catch((error) => {
                console.error("polaris: could not name this release:", error);
                return null;
            });
        }
        ({ plan: planned, liveNames } = await buildAppPlan(
            applicationId,
            ownerId,
            release,
            built.closesPort,
            onto
        ));
    } else if (scaled?.cutover) {
        planned = (await buildAppPlan(applicationId, ownerId, scaled, built.closesPort)).plan;
    }
    // The names this release carries are held until it is promoted - only then do
    // they count as live (see `promoteRelease`). A scale step in place adds copies
    // to the release already serving, and carries the names it is live with.
    if (scaled?.cutover) await carryLiveNames(applicationId, scaled.id, deployment.id);
    else if (liveNames) await stageNames(applicationId, liveNames, deployment.id);
    // Every release is kept under a name of its own so it can be run again later
    // exactly as it was; a rollback runs one of those instead of making one. The
    // build also goes at the commit it names, when there is one - the branch head
    // can have moved on since whatever announced this deploy.
    // A scale step adds copies beside running ones, which a change to what they
    // are given would start again: it gives them what its release was given.
    const about =
        !scaled || scaled.commitVars
            ? commitEnv({
                  commitSha,
                  branch: built.followsTags ? null : built.gitSource?.branch
              })
            : {};
    planned = {
        ...planned,
        ...(held.refuseRoot ? { refuseRoot: true } : {}),
        // Underneath what the operator set, like every variable of Polaris's own.
        env: { ...about, ...planned.env },
        build: {
            ...planned.build,
            ...(meta?.noCache && fromSource ? { noCache: true } : {}),
            ...(keptImage
                ? { rollbackImage: keptImage }
                : prebuilt
                  ? { prebuilt }
                  : {
                        release: {
                            image: releaseImage(planned.ref.name, deployment.id),
                            deploymentId: deployment.id
                        }
                    })
        }
    };
    const pinnedSource = gitSource && commitSha ? { ...gitSource, commitSha } : gitSource;
    // The app keeps pointing at the previous successful release until this one
    // actually succeeds (see executeDeployment) - so history never shows a build
    // as "current" before it finishes, and the old version stays active until the
    // new one is up (zero-downtime cutover, the way Railway does it).
    // Only what starts from an image runs beside others. A build, a copy being moved
    // and a scale step keep the server to themselves.
    const startsOnly = (Boolean(keptImage) || planned.build.method === "image") && !scaled && !onto;
    queue.enqueue(
        target.id,
        () => {
            starting.add(applicationId);
            return runDeployment(
                deployment.id,
                planned,
                target,
                ownerId,
                pinnedSource ??
                    (uploadArchive
                        ? { archive: uploadArchive, onlyDirectory: built.onlyDirectory }
                        : undefined),
                buildCommands,
                builder ?? undefined,
                scaled ? { releaseId: scaled.id, inPlace: scaled.cutover } : undefined
            ).finally(() => starting.delete(applicationId));
        },
        startsOnly
            ? { id: applicationId, environmentId: built.environmentId, database: false }
            : null
    );
    return deployment.id;
}

/** The jobs an earlier release declared, which going back to it brings back too. */
async function jobsOfRelease(deploymentId: string): Promise<string | null> {
    const row = await prisma.deployment.findUnique({
        where: { id: deploymentId },
        select: { fileJobs: true }
    });
    return row?.fileJobs ?? null;
}

/** What started a deployment, as the history names it. `settings` is the live
 *  release started again because something about how it runs changed. */
export type DeploymentTrigger =
    | "manual"
    | "push"
    | "preview"
    | "rollback"
    | "variables"
    | "settings"
    | "scale"
    | "upload"
    | "promotion"
    /** The new copy of a service being moved to another server. */
    | "move"
    /** Its image's tag got a new version. */
    | "image"
    /** One of the project's automations asked for it. */
    | "automation";

/** What a run of a kept image carries over from the release it runs. */
export interface RollbackSource {
    readonly deploymentId: string;
    readonly imageTag: string;
    readonly commitSha: string | null;
    readonly commitMessage: string | null;
    readonly authorName: string | null;
    readonly authorAvatarUrl: string | null;
    /** A rollback to an earlier release, or the live one again with changed
     *  variables or settings. Rollback when absent. */
    readonly kind?: "rollback" | "variables" | "settings" | "scale" | "move";
}

/**
 * Put changed variables into a running service without building it again.
 *
 * A container reads its environment when it starts, so a changed variable only
 * reaches the service when its container is recreated - but recreated is all it
 * needs. The live release's image is kept on the server, so it is started again
 * from that image with today's variables: no clone, no build, seconds instead
 * of minutes, and the same code that was running. It goes through the ordinary
 * pipeline, so it has a row in the history (marked as a variable change), a log,
 * and the old container stays up until the new one is.
 *
 * A service whose live release predates kept images has nothing to start again
 * from; it is rebuilt, as every variable change used to be.
 *
 * The same holds for anything else that only needs the container recreated - a
 * stopped service started again, a port opened or closed - which is `settings`.
 */
export async function restartFromKeptImage(
    applicationId: string,
    ownerId: string,
    userId: string | null,
    reason: "variables" | "settings" | "scale" = "variables",
    /** More to say on the deploy's audit entry, such as the API key that asked. */
    audit?: Record<string, unknown>,
    /** Close the service's host port with this release (see `buildAppPlan`),
     *  and let it through a service that blocks vulnerable ones (`deployAnyway`). */
    options?: { readonly closePort?: boolean; readonly securityOverride?: boolean }
): Promise<string> {
    const closePort = options?.closePort === true;
    const override = options?.securityOverride ? { securityOverride: true } : {};
    const app = await prisma.application.findFirst({
        where: { id: applicationId, environment: { project: { ownerId } } },
        select: { currentDeploymentId: true }
    });
    if (!app) throw new Error("Application not found");
    const live = app.currentDeploymentId
        ? await prisma.deployment.findUnique({
              where: { id: app.currentDeploymentId },
              select: {
                  id: true,
                  imageTag: true,
                  imageKept: true,
                  commitSha: true,
                  commitMessage: true,
                  authorName: true,
                  authorAvatarUrl: true
              }
          })
        : null;
    if (!live?.imageKept || !isReleaseImage(live.imageTag)) {
        return deployApplication(applicationId, ownerId, userId, {
            trigger: reason,
            audit,
            closePort,
            ...override
        });
    }
    return deployApplication(
        applicationId,
        ownerId,
        userId,
        { audit, closePort, ...override },
        {
            deploymentId: live.id,
            imageTag: live.imageTag,
            commitSha: live.commitSha,
            commitMessage: live.commitMessage,
            authorName: live.authorName,
            authorAvatarUrl: live.authorAvatarUrl,
            kind: reason
        }
    );
}

/**
 * Put an earlier release back in front of traffic, instantly.
 *
 * Instant because nothing is fetched or built: the release's own pinned image
 * is still on the server (`imageKept`), and the rollback runs it through the
 * ordinary pipeline, so it gets its own deployment row, its own log, the same
 * promotion and the same address - and the release it replaced can itself be
 * rolled back to. What comes back is the code; the variables are today's,
 * because they are shared with every other release and changing them is a
 * decision of its own.
 *
 * Refused with the reason when the image is no longer kept, which is what the
 * screen offers instead: deploying that commit again.
 */
export async function rollbackToDeployment(
    deploymentId: string,
    ownerId: string,
    userId: string,
    /** More to say on the deploy's audit entry, such as the API key that asked. */
    audit?: Record<string, unknown>
): Promise<{ deploymentId: string; applicationId: string; commitSha: string | null }> {
    const source = await prisma.deployment.findFirst({
        where: { id: deploymentId, deployableType: "application" },
        select: {
            id: true,
            deployableId: true,
            status: true,
            imageTag: true,
            imageKept: true,
            commitSha: true,
            commitMessage: true,
            authorName: true,
            authorAvatarUrl: true
        }
    });
    if (!source) throw new Error("Deployment not found");
    await requireOwnedApplication(source.deployableId, ownerId);
    if (!source.imageKept || !isReleaseImage(source.imageTag)) {
        throw new Error(
            "That release's image is no longer kept on the server, so it cannot be rolled back to instantly. Deploy its commit again instead."
        );
    }
    const app = await prisma.application.findUnique({
        where: { id: source.deployableId },
        select: { currentDeploymentId: true }
    });
    if (app?.currentDeploymentId === source.id) throw new Error("That release is already live.");
    const started = await deployApplication(
        source.deployableId,
        ownerId,
        userId,
        { audit },
        {
            deploymentId: source.id,
            imageTag: source.imageTag,
            commitSha: source.commitSha,
            commitMessage: source.commitMessage,
            authorName: source.authorName,
            authorAvatarUrl: source.authorAvatarUrl
        }
    );
    return {
        deploymentId: started,
        applicationId: source.deployableId,
        commitSha: source.commitSha
    };
}

/** Keep a release's image past the window, or let the window have it again. */
export async function setDeploymentPinned(
    deploymentId: string,
    ownerId: string,
    pinned: boolean
): Promise<void> {
    const deployment = await prisma.deployment.findFirst({
        where: { id: deploymentId, deployableType: "application" },
        select: { deployableId: true, imageKept: true }
    });
    if (!deployment) throw new Error("Deployment not found");
    await requireOwnedApplication(deployment.deployableId, ownerId);
    if (pinned && !deployment.imageKept) {
        throw new Error("That release's image is no longer kept, so there is nothing to pin.");
    }
    await prisma.deployment.update({ where: { id: deploymentId }, data: { pinned } });
    if (!pinned) await pruneReleaseImages(deployment.deployableId).catch(() => undefined);
}

/**
 * Send `percent` of a service's traffic to one of its kept releases, or stop
 * (`null`). The release has to be one that is kept running beside the current
 * one - that is what it is reached on - and not the current one itself. The edge
 * is republished at once; a visitor stays on whichever version answered them.
 */
export async function setDeploymentCanary(
    deploymentId: string,
    ownerId: string,
    percent: number | null
): Promise<void> {
    const deployment = await prisma.deployment.findFirst({
        where: { id: deploymentId, deployableType: "application" },
        select: { deployableId: true, status: true, isolated: true, cutover: true }
    });
    if (!deployment) throw new Error("Deployment not found");
    const app = await prisma.application.findFirst({
        where: { id: deployment.deployableId, environment: { project: { ownerId } } },
        select: { id: true, currentDeploymentId: true, edgeConfig: true }
    });
    if (!app) throw new Error("Application not found");
    const edge = parseAppEdgeConfig(app.edgeConfig);
    if (percent === null) {
        if (edge.canary?.deploymentId !== deploymentId) return;
        edge.canary = null;
    } else {
        if (deploymentId === app.currentDeploymentId)
            throw new Error("That is the release already serving everybody.");
        if (deployment.status !== "running" || !deployment.isolated || deployment.cutover) {
            throw new Error(
                "Only a previous deployment that is kept running can take a share of the traffic."
            );
        }
        if (!Number.isInteger(percent) || percent < 1 || percent > 50) {
            throw new Error("A share of the traffic is between 1 and 50 percent.");
        }
        edge.canary = { deploymentId, percent };
    }
    await prisma.application.update({
        where: { id: app.id },
        data: { edgeConfig: JSON.stringify(edge) }
    });
    await syncAppRoutes();
}

/**
 * How many releases of one service keep their image besides the one that is live
 * and any somebody pinned: one, so the release before is an instant rollback.
 * Defined beside the sweep that holds the engine to it (`release-retention`).
 */
export { ROLLBACK_WINDOW };

/**
 * Remove the kept images that have fallen out of the window.
 *
 * Counted in images rather than rows, because a rollback runs an image another
 * deployment already kept: two rows, one image, and removing it for the older
 * row would pull it out from under the newer one. An image stays while any row
 * that should keep it still does. A removal that fails leaves the row kept, so
 * the next promotion tries again rather than the screen offering a rollback to
 * an image that is gone.
 */
async function pruneReleaseImages(applicationId: string): Promise<void> {
    const app = await prisma.application.findUnique({
        where: { id: applicationId },
        select: {
            currentDeploymentId: true,
            target: true,
            environment: { select: { project: { select: { ownerId: true } } } }
        }
    });
    if (!app) return;
    const rows = await prisma.deployment.findMany({
        where: { deployableType: "application", deployableId: applicationId, imageKept: true },
        orderBy: { createdAt: "desc" },
        select: { id: true, imageTag: true, pinned: true }
    });
    const gone = deployReleases.imagesOutsideWindow(rows, app.currentDeploymentId, ROLLBACK_WINDOW);
    if (gone.length === 0) return;
    const ports = await getPorts(app.target as TargetRow, app.environment.project.ownerId);
    try {
        for (const image of gone) {
            if (!isReleaseImage(image)) continue;
            try {
                await ports.removeImage?.(image);
            } catch (error) {
                console.error("polaris: a kept release image could not be removed:", error);
                continue;
            }
            await prisma.deployment.updateMany({
                where: {
                    deployableType: "application",
                    deployableId: applicationId,
                    imageTag: image
                },
                data: { imageKept: false, pinned: false }
            });
        }
    } finally {
        await ports.dispose().catch(() => undefined);
    }
}

/** A deploy that has not finished in this long is reported as failed to whoever is
 *  waiting on it, so one wedged build cannot hold an operation open forever. */
const DEPLOY_WAIT_TIMEOUT_MS = 20 * 60_000;
const DEPLOY_WAIT_POLL_MS = 2_000;

/**
 * Deploy and wait for the verdict: null when it is up, or why it is not.
 *
 * Deploys are normally fire-and-forget - the UI follows the log - but a migration
 * cannot be: whether the new one came up is what decides if the old one may be
 * taken down, and getting that order wrong is what turns a move into an outage.
 */
export async function deployAndWait(
    applicationId: string,
    ownerId: string,
    userId: string
): Promise<string | null> {
    let deploymentId: string;
    try {
        deploymentId = await deployApplication(applicationId, ownerId, userId);
    } catch (caught) {
        return caught instanceof Error ? caught.message : "the deploy could not be started";
    }
    return awaitDeployment(deploymentId);
}

/** Wait for a deploy already started to finish: null when it is up, or why it
 *  is not. */
export async function awaitDeployment(deploymentId: string): Promise<string | null> {
    const deadline = Date.now() + DEPLOY_WAIT_TIMEOUT_MS;
    while (Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, DEPLOY_WAIT_POLL_MS));
        const row = await prisma.deployment.findUnique({
            where: { id: deploymentId },
            select: { status: true, error: true }
        });
        if (!row) return "the deploy disappeared";
        if (row.status === "running") return null;
        if (row.status === "failed") return row.error ?? "the deploy failed";
        if (row.status === "removed") return "the deploy was removed";
    }
    return "the deploy did not finish in time";
}

export interface DeploymentSummary {
    id: string;
    status: string;
    error: string | null;
    createdAt: string;
    isCurrent: boolean;
    commitMessage: string | null;
    commitSha: string | null;
    authorName: string | null;
    authorAvatarUrl: string | null;
    /** Where to read this commit on the forge, when the source is one we can place. */
    commitUrl: string | null;
    /** The hostname this release answers on while it is kept, if it has one. */
    hostname: string | null;
    /** Whether this release can be put back live instantly from its kept image. */
    rollbackable: boolean;
    /** Whether its image is still kept on the server (the live one included). */
    imageKept: boolean;
    /** Kept past the rollback window until somebody unpins it. */
    pinned: boolean;
    /** The release this one rolled back to, when it was a rollback. */
    rollbackOfId: string | null;
    /** What started it; null for deployments made before this was recorded. */
    trigger: DeploymentTrigger | null;
    /** How long it took from starting to finishing, when it has finished. */
    durationMs: number | null;
    /** Whether a share of the traffic can be sent to it: a kept release still
     *  running beside the current one. */
    canTakeTraffic: boolean;
    /** The share of the traffic it is being sent, when it is the canary. */
    trafficPercent: number | null;
    /** The machine its image was built on, when that was not where it runs. */
    builtOn: string | null;
    /** What a scan of its image found before it started: critical
     *  vulnerabilities with a known fix, and whether that refused it. */
    security: {
        count: number;
        id: string;
        package: string;
        fixedIn: string;
        url: string | null;
        refused: boolean;
    } | null;
    /** When somebody let it through a service that blocks vulnerable releases. */
    securityOverrideAt: string | null;
    /** Whether "Deploy anyway" applies: refused by the check, not let through. */
    canDeployAnyway: boolean;
}

/**
 * What has happened to a service: deploys, restarts, the variable somebody
 * changed on Friday. Owner-checked the same way the deployment list is, because
 * the history of a service says as much about it as the releases do.
 */
export async function serviceHistory(
    applicationId: string,
    ownerId: string
): Promise<activity.ActivityLine[]> {
    await requireOwnedApplication(applicationId, ownerId);
    return activity.history("app", applicationId, 60);
}

/**
 * The notes people have left on a service, and posting one.
 *
 * Owner-checked on the way in and on the way out, because a comment id says
 * nothing about which service it belongs to: without the second check anybody
 * with `deploy.manage` could post onto somebody else's service by guessing an
 * id, which is exactly the hole a generic table opens if it is left to the
 * caller to remember.
 *
 * `ownerId` is the project's, which is what the service belongs to; `actorId` is
 * whoever is writing. They are the same person on a project with one person on
 * it, and a note by a collaborator has to carry their name rather than the
 * owner's.
 */
export async function serviceComments(
    applicationId: string,
    ownerId: string
): Promise<comments.CommentView[]> {
    await requireOwnedApplication(applicationId, ownerId);
    return comments.thread("app", applicationId);
}

export async function postServiceComment(
    applicationId: string,
    ownerId: string,
    actorId: string,
    body: string
): Promise<void> {
    await requireOwnedApplication(applicationId, ownerId);
    await comments.post(actorId, { subjectType: "app", subjectId: applicationId, body });
}

export async function deleteServiceComment(
    applicationId: string,
    ownerId: string,
    actorId: string,
    commentId: string
): Promise<void> {
    await requireOwnedApplication(applicationId, ownerId);
    // Whoever got past the check above reaches this service's notes, and the
    // people who reach a service moderate its notes - including the ones a rule
    // left.
    await comments.remove(
        actorId,
        { subjectType: "app", subjectId: applicationId },
        commentId,
        true
    );
}

/**
 * Whether this reader hears about the service, and changing that.
 *
 * The owner is told about a deploy either way; following is for the second
 * person - the one who spent the afternoon on it, or who wants to know when it
 * comes back up. So the service is checked against its owner and the row is
 * written for the reader.
 */
export async function isFollowingService(
    applicationId: string,
    ownerId: string,
    userId: string
): Promise<boolean> {
    await requireOwnedApplication(applicationId, ownerId);
    return follow.isFollowing("app", applicationId, userId);
}

export async function setFollowingService(
    applicationId: string,
    ownerId: string,
    userId: string,
    following: boolean
): Promise<void> {
    await requireOwnedApplication(applicationId, ownerId);
    if (following) await follow.follow("app", applicationId, userId);
    else await follow.unfollow("app", applicationId, userId);
}

async function requireOwnedApplication(applicationId: string, ownerId: string): Promise<void> {
    const app = await prisma.application.findFirst({
        where: { id: applicationId, environment: { project: { ownerId } } },
        select: { id: true }
    });
    if (!app) throw new Error("Application not found");
}

/** An application's deployment history, most recent first (owner-checked). */
export async function listDeployments(
    applicationId: string,
    ownerId: string
): Promise<DeploymentSummary[]> {
    const app = await prisma.application.findFirst({
        where: { id: applicationId, environment: { project: { ownerId } } },
        select: { id: true, currentDeploymentId: true, sourceConfig: true, edgeConfig: true }
    });
    if (!app) throw new Error("Application not found");
    const canary = parseAppEdgeConfig(app.edgeConfig).canary;
    const repoUrl = (() => {
        try {
            const source = JSON.parse(app.sourceConfig) as Record<string, unknown>;
            return typeof source.repoUrl === "string" ? source.repoUrl : "";
        } catch {
            return "";
        }
    })();
    const rows = await prisma.deployment.findMany({
        where: { deployableType: "application", deployableId: applicationId },
        orderBy: { createdAt: "desc" },
        take: 30,
        select: {
            id: true,
            status: true,
            error: true,
            createdAt: true,
            commitMessage: true,
            commitSha: true,
            authorName: true,
            authorAvatarUrl: true,
            imageKept: true,
            pinned: true,
            rollbackOfId: true,
            builtOn: true,
            trigger: true,
            startedAt: true,
            finishedAt: true,
            isolated: true,
            cutover: true,
            securityWarning: true,
            securityOverrideAt: true
        }
    });
    // The hostname a kept release answers on. Only releases that are still up have
    // one, so the rest of the history simply shows none rather than a dead link.
    const hostnames = new Map(
        (
            await prisma.domain.findMany({
                where: {
                    applicationId,
                    kind: "release",
                    enabled: true,
                    deploymentId: { in: rows.map((row) => row.id) }
                },
                select: { hostname: true, deploymentId: true }
            })
        ).map((domain) => [domain.deploymentId, domain.hostname])
    );
    return rows.map((row) => ({
        id: row.id,
        status: row.status,
        error: row.error,
        createdAt: row.createdAt.toISOString(),
        // A canceled deploy is never the active release, whatever points at it.
        isCurrent: row.id === app.currentDeploymentId && row.status !== "cancelled",
        commitMessage: row.commitMessage,
        commitSha: row.commitSha,
        authorName: row.authorName,
        authorAvatarUrl: row.authorAvatarUrl,
        commitUrl: repoUrl && row.commitSha ? commitUrl(repoUrl, row.commitSha) : null,
        hostname: hostnames.get(row.id) ?? null,
        rollbackable: row.imageKept && row.id !== app.currentDeploymentId,
        imageKept: row.imageKept,
        pinned: row.pinned,
        rollbackOfId: row.rollbackOfId,
        trigger: (row.trigger as DeploymentTrigger | null) ?? null,
        durationMs:
            row.startedAt && row.finishedAt
                ? row.finishedAt.getTime() - row.startedAt.getTime()
                : null,
        canTakeTraffic:
            row.status === "running" &&
            row.isolated &&
            !row.cutover &&
            row.id !== app.currentDeploymentId,
        trafficPercent: canary?.deploymentId === row.id ? canary.percent : null,
        builtOn: row.builtOn,
        security: (() => {
            const warning = parseStoredWarning(row.securityWarning);
            return warning
                ? {
                      count: warning.count,
                      id: warning.id,
                      package: warning.package,
                      fixedIn: warning.fixedIn,
                      url: warning.url,
                      refused: warning.refused
                  }
                : null;
        })(),
        securityOverrideAt: row.securityOverrideAt?.toISOString() ?? null,
        canDeployAnyway: canDeployAnyway(row)
    }));
}

/**
 * Deploy again a release the vulnerability check refused, letting this one
 * through: the same commit, with who asked and when recorded on the new
 * deployment, which is the one the check reads. Throws when the release is
 * not one the check refused, or was already let through.
 */
export async function deployAnyway(
    deploymentId: string,
    ownerId: string,
    userId: string
): Promise<{ deploymentId: string; applicationId: string }> {
    const refused = await prisma.deployment.findUnique({
        where: { id: deploymentId },
        select: {
            deployableType: true,
            deployableId: true,
            status: true,
            securityWarning: true,
            securityOverrideAt: true,
            trigger: true,
            rollbackOfId: true,
            commitSha: true,
            commitMessage: true,
            authorName: true,
            authorAvatarUrl: true
        }
    });
    if (!refused || refused.deployableType !== "application") {
        throw new Error("Deployment not found");
    }
    if (!canDeployAnyway(refused)) {
        throw new Error("This release was not held back by the vulnerability check.");
    }
    const audit = { securityOverrideOf: deploymentId };
    // A held-back rollback puts the kept release back, as it would have; a
    // fresh build of its commit could be different code.
    if (refused.rollbackOfId) {
        const source = await prisma.deployment.findFirst({
            where: {
                id: refused.rollbackOfId,
                deployableType: "application",
                deployableId: refused.deployableId
            },
            select: {
                id: true,
                imageTag: true,
                imageKept: true,
                commitSha: true,
                commitMessage: true,
                authorName: true,
                authorAvatarUrl: true
            }
        });
        if (!source?.imageKept || !isReleaseImage(source.imageTag)) {
            throw new Error(
                "That release's image is no longer kept on the server, so it cannot be rolled back to instantly. Deploy its commit again instead."
            );
        }
        const started = await deployApplication(
            refused.deployableId,
            ownerId,
            userId,
            { securityOverride: true, audit },
            {
                deploymentId: source.id,
                imageTag: source.imageTag,
                commitSha: source.commitSha,
                commitMessage: source.commitMessage,
                authorName: source.authorName,
                authorAvatarUrl: source.authorAvatarUrl
            }
        );
        return { deploymentId: started, applicationId: refused.deployableId };
    }
    if (
        refused.trigger === "variables" ||
        refused.trigger === "settings" ||
        refused.trigger === "scale"
    ) {
        const started = await restartFromKeptImage(
            refused.deployableId,
            ownerId,
            userId,
            refused.trigger,
            audit,
            { securityOverride: true }
        );
        return { deploymentId: started, applicationId: refused.deployableId };
    }
    const started = await deployApplication(refused.deployableId, ownerId, userId, {
        ...(refused.commitSha ? { commitSha: refused.commitSha } : {}),
        ...(refused.commitMessage ? { commitMessage: refused.commitMessage } : {}),
        ...(refused.authorName ? { authorName: refused.authorName } : {}),
        ...(refused.authorAvatarUrl ? { authorAvatarUrl: refused.authorAvatarUrl } : {}),
        trigger: "manual",
        securityOverride: true,
        audit
    });
    return { deploymentId: started, applicationId: refused.deployableId };
}

/** Map deployment ids to their current status (for showing running/failed/…). */
async function getDeploymentStatuses(ids: string[]): Promise<Record<string, string>> {
    const unique = [...new Set(ids.filter(Boolean))];
    if (unique.length === 0) return {};
    const rows = await prisma.deployment.findMany({
        where: { id: { in: unique } },
        select: { id: true, status: true }
    });
    return Object.fromEntries(rows.map((row) => [row.id, row.status]));
}

/**
 * The build each of these applications has running, by application id, or nothing
 * for the ones standing still.
 *
 * Asked of the deployments rather than of the service's current-release pointer,
 * because that pointer is only set once a deploy succeeds: a first build has none
 * for as long as it runs, so a service created a second ago and already cloning its
 * repository read as "Not deployed" until it finished. A redeploy has the opposite
 * problem - the pointer still names the old release - and reads as untouched while
 * its replacement builds.
 */
export async function inFlightDeployments(applicationIds: string[]): Promise<Map<string, string>> {
    const unique = [...new Set(applicationIds.filter(Boolean))];
    if (unique.length === 0) return new Map();
    const rows = await prisma.deployment.findMany({
        where: {
            deployableType: "application",
            deployableId: { in: unique },
            status: { in: [...IN_FLIGHT_DEPLOY_STATUSES] }
        },
        orderBy: { createdAt: "desc" },
        select: { deployableId: true, status: true }
    });
    // Newest first, so the first row seen for a service is the build it is on.
    const building = new Map<string, string>();
    for (const row of rows) {
        if (!building.has(row.deployableId)) building.set(row.deployableId, row.status);
    }
    return building;
}

/**
 * What each application is doing right now: the build in flight when there is one,
 * otherwise the release it is serving. Absent from the map means nothing has ever
 * been deployed.
 */
export async function getApplicationDeployStatuses(
    apps: { id: string; currentDeploymentId: string | null }[]
): Promise<Record<string, string>> {
    if (apps.length === 0) return {};
    const [building, current] = await Promise.all([
        inFlightDeployments(apps.map((app) => app.id)),
        getDeploymentStatuses(apps.map((app) => app.currentDeploymentId ?? ""))
    ]);
    const statuses: Record<string, string> = {};
    for (const app of apps) {
        if (!app.currentDeploymentId) continue;
        // A pointer at a row that is no longer there still means the service was
        // deployed, so it does not fall back to "never deployed".
        statuses[app.id] = current[app.currentDeploymentId] ?? "deployed";
    }
    // What is happening now wins over the release the build is replacing.
    for (const [id, status] of building) statuses[id] = status;
    return statuses;
}

/** Set the container port an application listens on (stored in its source config).
 *  Takes effect on the next deploy: the IP:port link and domain routes retarget. */
export async function setApplicationPort(
    applicationId: string,
    ownerId: string,
    port: number
): Promise<void> {
    if (!Number.isInteger(port) || port < 1 || port > 65535)
        throw new Error("A valid port is required");
    const app = await prisma.application.findFirst({
        where: { id: applicationId, environment: { project: { ownerId } } },
        select: { id: true, sourceConfig: true }
    });
    if (!app) throw new Error("Application not found");
    const source = JSON.parse(app.sourceConfig) as Record<string, unknown>;
    source.port = port;
    await prisma.application.update({
        where: { id: app.id },
        data: { sourceConfig: JSON.stringify(source) }
    });
}

/**
 * Set where in its repository an application lives, and which Dockerfile it builds.
 *
 * Editable after creation because a repository grows a second service long after the
 * first one was added, and the alternative - delete the service and make it again -
 * loses its domains, its variables and its history to change one string.
 *
 * The root directory is normalized here as well as on create: this is the other door
 * into the same stored value, and one that validates and one that does not is not a
 * validated value. Takes effect on the next deploy.
 */
export async function setApplicationSourcePaths(
    applicationId: string,
    ownerId: string,
    paths: {
        rootDirectory?: string | null;
        dockerfilePath?: string | null;
        installCommand?: string | null;
        buildCommand?: string | null;
        startCommand?: string | null;
        outputDirectory?: string | null;
        runtimeVersion?: string | null;
    }
): Promise<void> {
    const app = await prisma.application.findFirst({
        where: { id: applicationId, environment: { project: { ownerId } } },
        select: { id: true, sourceConfig: true, buildConfig: true }
    });
    if (!app) throw new Error("Application not found");
    const source = JSON.parse(app.sourceConfig) as Record<string, unknown>;
    source.rootDirectory = normalizeRoot(paths.rootDirectory ?? undefined);
    const dockerfile = paths.dockerfilePath?.trim();
    if (dockerfile !== undefined) source.dockerfilePath = dockerfile || undefined;

    // The commands live on the build config rather than the source: they are how
    // this service is built, not where it is. Cleared back to undefined when blank,
    // which is what hands the phase back to detection.
    const build = JSON.parse(app.buildConfig) as Record<string, unknown>;
    for (const key of [
        "installCommand",
        "buildCommand",
        "startCommand",
        "runtimeVersion"
    ] as const) {
        const value = paths[key];
        if (value !== undefined) build[key] = value?.trim() || undefined;
    }
    // Relative to the service's directory, like the root directory is to the
    // repository's, so it goes through the same normalizer.
    if (paths.outputDirectory !== undefined)
        build.outputDirectory = normalizeRoot(paths.outputDirectory ?? undefined);

    await prisma.application.update({
        where: { id: app.id },
        data: { sourceConfig: JSON.stringify(source), buildConfig: JSON.stringify(build) }
    });
}

/**
 * Move an application to a different server (deploy target): the local host or a
 * connected SSH Host. The current deployment is torn down on the OLD server first
 * so it does not keep running orphaned, then the app is retargeted; it redeploys
 * on the new server on the next deploy. No-op when the server is unchanged.
 */
export async function setApplicationServer(
    applicationId: string,
    ownerId: string,
    serverId: string
): Promise<void> {
    const app = await prisma.application.findFirst({
        where: { id: applicationId, environment: { project: { ownerId } } },
        include: { environment: { include: { project: true } }, target: true }
    });
    if (!app) throw new Error("Application not found");

    let newTarget;
    if (!serverId || serverId === "local") {
        newTarget = await getOrCreateLocalTarget(ownerId);
    } else {
        const host = await prisma.host.findFirst({
            where: { id: serverId, ownerId },
            select: { id: true, name: true }
        });
        if (!host) throw new Error("The selected server was not found");
        newTarget = await getOrCreateHostTarget(host.id, ownerId, host.name);
    }
    if (newTarget.id === app.targetId) return;

    if (app.currentDeploymentId) {
        const oldTarget = app.target as TargetRow;
        let ports: RuntimePorts | undefined;
        try {
            ports = await getPorts(oldTarget, ownerId);
            await downAllReleases(app, ports, oldTarget.runtime === "swarm");
        } catch {
            // The old server may be unreachable; retarget anyway rather than trap
            // the app on a dead target.
        } finally {
            await ports?.dispose().catch(() => undefined);
        }
        await prisma.domain.deleteMany({ where: { applicationId, kind: "release" } });
        await dropGrantsOfGoneDomains().catch(() => undefined);
        await prisma.deployment.updateMany({
            where: {
                deployableType: "application",
                deployableId: applicationId,
                status: { in: ["running", "stopped"] }
            },
            data: { status: "removed", finishedAt: new Date() }
        });
    }
    await prisma.application.update({
        where: { id: applicationId },
        data: { targetId: newTarget.id, currentDeploymentId: null }
    });
    await prisma.volume.updateMany({
        where: { applicationId },
        data: { targetId: newTarget.id }
    });
    // Its SFTP server follows it: taken down on the old server, started on the new.
    await refreshFileAccess(applicationId, ownerId);
}

/** Update an application's auto-deploy settings (owner-checked). */
export async function updateAutoDeploy(
    applicationId: string,
    ownerId: string,
    settings: {
        autoDeploy: boolean;
        deployBranch?: string | null;
        commitFilter?: string | null;
        watchPaths?: string | null;
        keepReleases?: boolean;
        /** Left out keeps what is stored, for a caller that does not show it. */
        waitForCi?: boolean;
        /** Follow these tags instead of the branch; null follows the branch. Left
         *  out keeps what is stored. */
        tagPattern?: string | null;
    }
): Promise<void> {
    const app = await prisma.application.findFirst({
        where: { id: applicationId, environment: { project: { ownerId } } }
    });
    if (!app) throw new Error("Application not found");
    const tagPattern = settings.tagPattern === undefined ? app.tagPattern : settings.tagPattern;
    // Where the tags stand when somebody starts following them, or turns this back
    // on: what came before is not new.
    const looksAgain =
        tagPattern !== app.tagPattern || (settings.autoDeploy && !app.autoDeploy);
    const lastTag =
        looksAgain && tagPattern
            ? await startingMark(ownerId, app.sourceConfig, tagPattern)
            : null;
    await prisma.application.update({
        where: { id: applicationId },
        data: {
            tagPattern,
            ...(looksAgain ? { lastTag } : {}),
            // Back to a branch: its next push deploys, not where it stands today.
            ...(app.tagPattern && !tagPattern ? { lastDeployedSha: null } : {}),
            autoDeploy: settings.autoDeploy,
            deployBranch: settings.deployBranch?.trim() || null,
            commitFilter: settings.commitFilter?.trim() || null,
            // Stored as typed (one glob per line); parsed where it is matched, so the
            // field reads back exactly as it was written.
            watchPaths: settings.watchPaths?.trim() || null,
            ...(settings.keepReleases !== undefined ? { keepReleases: settings.keepReleases } : {}),
            ...(settings.waitForCi !== undefined ? { waitForCi: settings.waitForCi } : {})
        }
    });
    // Giving up the history leaves the older versions running with nothing pointing
    // at them, so they come down and their hostnames go with them. The service's own
    // address is untouched - the current release keeps serving it, and takes back the
    // service's own container name on its next deploy.
    if (settings.keepReleases === false && app.keepReleases) {
        await releaseCurrentOnly(applicationId, ownerId).catch((error) => {
            console.error("polaris: could not take the superseded releases down:", error);
        });
        await syncAppRoutes().catch(() => undefined);
    }
}

/** Take down every release except the one currently serving, and forget their
 *  hostnames. Used when a service stops keeping its history. */
async function releaseCurrentOnly(applicationId: string, ownerId: string): Promise<void> {
    const app = await prisma.application.findFirst({
        where: { id: applicationId, environment: { project: { ownerId } } },
        include: { environment: { include: { project: true } }, target: true }
    });
    if (!app) return;
    const superseded = (
        await prisma.deployment.findMany({
            where: {
                deployableType: "application",
                deployableId: applicationId,
                status: { in: ["running", "stopped"] },
                isolated: true
            },
            select: { id: true, commitSha: true, cutover: true }
        })
    ).filter((release) => release.id !== app.currentDeploymentId);
    if (superseded.length === 0) return;
    const base = deployReleases.serviceRef(app.environment.project.slug, app.slug, app.id);
    const ports = await getPorts(app.target as TargetRow, ownerId);
    try {
        for (const release of superseded) {
            await ports
                .composeDown(
                    deployReleases.releaseRef(base, deployReleases.markerOf(release)).project
                )
                .catch(() => undefined);
        }
    } finally {
        await ports.dispose().catch(() => undefined);
    }
    await prisma.domain.deleteMany({
        where: {
            applicationId,
            kind: "release",
            deploymentId: { in: superseded.map((release) => release.id) }
        }
    });
    await dropGrantsOfGoneDomains().catch(() => undefined);
    await prisma.deployment.updateMany({
        where: { id: { in: superseded.map((release) => release.id) } },
        data: { status: "removed", finishedAt: new Date() }
    });
}

/** The service a deployment is of. */
async function serviceOf(deploymentId: string): Promise<string> {
    const row = await prisma.deployment.findUniqueOrThrow({
        where: { id: deploymentId },
        select: { deployableId: true }
    });
    return row.deployableId;
}

function runDeployment(
    deploymentId: string,
    plan: AppDeployPlan,
    target: TargetRow,
    ownerId: string,
    source?: BuildSource,
    buildCommands?: BuildCommands,
    builder?: BuildMachine,
    /** The release a scale step adds or removes copies of, and whether that happens
     *  in its own project, where it stays the release serving. */
    scaling?: { readonly releaseId: string; readonly inPlace: boolean }
): Promise<void> {
    // Only an image source pulls a registry image that may need a login.
    const pullImages =
        plan.build.method === "image" && plan.build.imageRef ? [plan.build.imageRef] : [];
    return executeDeployment(
        deploymentId,
        target,
        ownerId,
        async (ctx, driver) => {
            const refused = scaling ? await prepareScale(scaling.releaseId, plan.replicas) : null;
            if (refused) {
                ctx.log(Buffer.from(`==> Failed: ${refused}\n`));
                return { ok: false, error: refused };
            }
            // A scale step runs the release already serving; only a new one is checked.
            const checked = scaling
                ? ctx
                : {
                      ...ctx,
                      beforeServe: (refs: readonly string[]) =>
                          checkReleaseImage({
                              deploymentId,
                              targetId: target.id,
                              refs
                          })
                  };
            if (plan.networks?.some(isRoutelessNetwork))
                await outgoingRules.startOutgoing("application", await serviceOf(deploymentId), target, ownerId);
            const result = await driver.deployApplication(
                plan,
                scaling
                    ? checked
                    : await serverMoves.filesMovedBeforeUp(
                          deploymentId,
                          plan,
                          await sharedVolumesFreedBeforeUp(deploymentId, plan, checked)
                      )
            );
            if (result.ok && result.detectedPort) {
                await rememberDetectedPort(deploymentId, result.detectedPort);
            }
            return result;
        },
        source,
        pullImages,
        buildCommands,
        builder,
        scaling?.inPlace ? scaling.releaseId : undefined
    ).finally(async () => {
        // An uploaded release is loaded onto its machine by now, or never will be.
        if (plan.build.prebuilt)
            await rm(plan.build.prebuilt.archive, { force: true }).catch(() => undefined);
    });
}

/**
 * Start the release a service is running on one more server, from the image already
 * there. No deployment of its own: it is the same one, in another place (see
 * lib/service-servers). Answers what stopped it, or null once it serves.
 */
export async function startReleaseOn(input: {
    readonly applicationId: string;
    readonly ownerId: string;
    readonly targetId: string;
    readonly releaseId: string;
}): Promise<string | null> {
    const { applicationId, ownerId, targetId } = input;
    const release = await prisma.deployment.findUnique({
        where: { id: input.releaseId },
        select: {
            id: true,
            commitSha: true,
            isolated: true,
            cutover: true,
            commitVars: true,
            closesPort: true,
            imageTag: true,
            replicas: true
        }
    });
    if (!release?.imageTag) return "The running version was not kept";
    const built = await buildAppPlan(
        applicationId,
        ownerId,
        release.isolated ? release : undefined,
        release.closesPort,
        targetId
    );
    if (built.unresolved.length > 0)
        return `${built.unresolved.join(", ")} refers to nothing in this environment`;
    const about = release.commitVars
        ? commitEnv({
              commitSha: release.commitSha,
              branch: built.followsTags ? null : built.gitSource?.branch
          })
        : {};
    const plan: AppDeployPlan = {
        ...built.plan,
        env: { ...about, ...built.plan.env },
        ...(release.replicas ? { replicas: release.replicas } : {}),
        build: { ...built.plan.build, rollbackImage: release.imageTag }
    };
    const said: string[] = [];
    const log = (chunk: Buffer): void => {
        said.push(chunk.toString("utf8"));
        if (said.length > 40) said.shift();
    };
    return new Promise((resolve) => {
        queue.enqueue(targetId, async () => {
            let ports: RuntimePorts | undefined;
            try {
                ports = await getPorts(
                    built.target,
                    ownerId,
                    AbortSignal.timeout(DEPLOY_DEADLINE_MS)
                );
                const { openBeforeStart } = await import("@/lib/private-paths/service");
                await openBeforeStart(applicationId, targetId, (line) => log(Buffer.from(line)));
                const result = await getDriver(built.target).deployApplication(plan, {
                    ports,
                    target: toTargetInfo(built.target),
                    log
                });
                if (!result.ok)
                    console.error(
                        `polaris: service ${applicationId} did not start on target ${targetId}:\n${said.join("")}`
                    );
                resolve(result.ok ? null : result.error?.trim() || NO_REASON);
            } catch (error) {
                resolve((error instanceof Error && error.message.trim()) || NO_REASON);
            } finally {
                await ports?.dispose().catch(() => undefined);
            }
        });
    });
}

/**
 * A deploy in the service's own project, while a change-over release still runs
 * beside it on that project's named volumes: the change-over release is taken
 * down right before the new one starts, so the volumes never have two copies
 * writing to them. A deploy that does not change over was promised a restart,
 * and this is the restart - after the build, not before it.
 */
export async function sharedVolumesFreedBeforeUp(
    deploymentId: string,
    plan: AppDeployPlan,
    ctx: RuntimeContext
): Promise<RuntimeContext> {
    const row = await prisma.deployment.findUnique({
        where: { id: deploymentId },
        select: { isolated: true, deployableId: true, trigger: true }
    });
    // A move's old copy is on another server, and is stopped there.
    if (!row || row.isolated || row.trigger === "move") return ctx;
    const app = await prisma.application.findUnique({
        where: { id: row.deployableId },
        include: {
            environment: { include: { project: true } },
            volumes: { select: { kind: true } }
        }
    });
    if (!app?.volumes.some((volume) => volume.kind !== "bind" && volume.kind !== "nas")) return ctx;
    const current = app.currentDeploymentId
        ? await prisma.deployment.findUnique({
              where: { id: app.currentDeploymentId },
              select: { cutover: true, status: true }
          })
        : null;
    if (!current?.cutover || current.status !== "running") return ctx;
    const currentId = app.currentDeploymentId as string;
    const serving = (await deployReleases.currentReleaseRef(app)).project;
    if (serving === plan.ref.project) return ctx;
    const ports = ctx.ports;
    let freed = false;
    const composeUp: RuntimePorts["composeUp"] = async (spec, onOutput) => {
        if (!freed && spec.project === plan.ref.project) {
            freed = true;
            ctx.log(
                Buffer.from("==> Stopping the running version: it shares this service's volumes\n")
            );
            await ports.composeDown(serving, onOutput);
            await releaseTakenDown(app.id, currentId);
        }
        return ports.composeUp(spec, onOutput);
    };
    return {
        ...ctx,
        ports: new Proxy(ports, {
            get: (target, key) => {
                if (key === "composeUp") return composeUp;
                const value: unknown = Reflect.get(target, key, target);
                return typeof value === "function" ? value.bind(target) : value;
            }
        })
    };
}

/**
 * Record a serving release as gone once its containers were taken down ahead of
 * the deploy replacing it, so that a deploy which then fails leaves no record of
 * a release still serving that nothing runs: the release is removed, and the
 * service has no current one until a deploy is promoted.
 */
async function releaseTakenDown(applicationId: string, deploymentId: string): Promise<void> {
    await prisma.deployment.updateMany({
        where: { id: deploymentId, status: "running" },
        data: { status: "removed", finishedAt: new Date() }
    });
    await prisma.application.updateMany({
        where: { id: applicationId, currentDeploymentId: deploymentId },
        data: { currentDeploymentId: null }
    });
}

/**
 * Ready a scale step, or say why it cannot run.
 *
 * Refused when the release it was planned against is no longer the one serving:
 * a deploy ahead of it in the queue replaced that release, and running the step
 * would bring the old one back. Otherwise, when it goes down to fewer copies, the
 * edge is pointed at that many first and given the time a deploy gives it, so the
 * copies it removes are neither dialed nor answering anybody by the time they go.
 */
export async function prepareScale(releaseId: string, replicas: number): Promise<string | null> {
    const serving = await prisma.application.findFirst({
        where: { currentDeploymentId: releaseId },
        select: { drainSeconds: true, target: { select: { hostId: true } } }
    });
    if (!serving) {
        return "The release this was to scale was replaced by a deploy that ran first. Scaling again applies the count to the one serving now.";
    }
    const release = await prisma.deployment.findUnique({
        where: { id: releaseId },
        select: { replicas: true }
    });
    if (release?.replicas && replicas < release.replicas) {
        await prisma.deployment.update({ where: { id: releaseId }, data: { replicas } });
        if (!(await switchEdge(serving.target.hostId))) {
            // It still sends visitors to all of them.
            await prisma.deployment.update({
                where: { id: releaseId },
                data: { replicas: release.replicas }
            });
            return "The copies were kept: the server could not be told to stop sending visitors to them. Save it again once the server answers.";
        }
        await drain(serving.drainSeconds);
    }
    return null;
}

/**
 * Finish a scale step that added or removed copies of the release serving its
 * service, in that release's own project. That release stays the one serving,
 * now with the step's count, which the edge dials from here on; the step's row
 * is the record of it and never serves anything itself.
 */
async function settleScaleInPlace(deploymentId: string, releaseId: string): Promise<void> {
    const step = await prisma.deployment.findUnique({
        where: { id: deploymentId },
        select: { replicas: true }
    });
    await prisma.deployment.update({
        where: { id: releaseId },
        data: { replicas: step?.replicas ?? null }
    });
    await prisma.deployment.update({
        where: { id: deploymentId },
        data: { status: "removed", imageKept: false }
    });
    await syncAppRoutes().catch(() => undefined);
}

/** Where a build from source comes from: a repository, or an uploaded folder's
 *  kept archive. */
export type BuildSource =
    | GitSource
    | { readonly archive: string; readonly onlyDirectory?: string };

/**
 * Keep the container port a deploy read from the image.
 *
 * Kept as its own key rather than as `port`, because `port` is the operator's pin and
 * its presence is what turns the detection off - writing a detected value there would
 * silently stop the next image's port being read. What reads this is everything that
 * dials the container itself rather than the port the host publishes for it: the edge
 * and the tunnel connectors, for a service kept off the host's interfaces. A guessed
 * port there is a 502 with a healthy container behind it.
 *
 * The domains still holding the guess are corrected too, and only those: a remote
 * server's edge dials each domain's own port, and a domain whose port somebody set on
 * purpose - a second port the service answers on - is not the guess and stays.
 */
async function rememberDetectedPort(
    deploymentId: string,
    port: { readonly from: number; readonly to: number }
): Promise<void> {
    const deployment = await prisma.deployment.findUnique({
        where: { id: deploymentId },
        select: { deployableType: true, deployableId: true }
    });
    if (deployment?.deployableType !== "application") return;
    const app = await prisma.application.findUnique({
        where: { id: deployment.deployableId },
        select: { sourceConfig: true }
    });
    if (!app) return;
    const source = JSON.parse(app.sourceConfig) as Record<string, unknown>;
    if (source.detectedPort !== port.to) {
        await prisma.application.update({
            where: { id: deployment.deployableId },
            data: { sourceConfig: JSON.stringify({ ...source, detectedPort: port.to }) }
        });
    }
    await prisma.domain.updateMany({
        where: { applicationId: deployment.deployableId, targetPort: port.from },
        data: { targetPort: port.to }
    });
}

/**
 * Where a connector on the proxy network reaches a local service, as `host:port`.
 *
 * A tunnel connector (ngrok, a Cloudflare named tunnel) runs as a container beside the
 * service. It has always been pointed at the port the host publishes for it; a service
 * kept off the host's interfaces publishes none, so there the connector is pointed at
 * the container itself, by name - the network the two share is the one thing it can
 * always reach. Null when a published service has no address to be reached at yet.
 */
export async function connectorOrigin(appId: string): Promise<string | null> {
    const app = await prisma.application.findUnique({
        where: { id: appId },
        select: {
            slug: true,
            publishPort: true,
            currentDeploymentId: true,
            sourceType: true,
            sourceConfig: true,
            environment: { select: { project: { select: { slug: true } } } },
            domains: { select: { targetPort: true }, take: 1 }
        }
    });
    if (!app) return null;
    const isolated = app.currentDeploymentId
        ? Boolean(
              await prisma.deployment.findFirst({
                  where: { id: app.currentDeploymentId, isolated: true, cutover: false },
                  select: { id: true }
              })
          )
        : false;
    if (!app.publishPort && !isolated) {
        return `${serviceName(app.environment.project.slug, app.slug, appId)}:${containerPortOf(app)}`;
    }
    const ip = await getPublicIp();
    return ip ? `${ip}:${hostPortForApp(appId)}` : null;
}

/**
 * The port a service listens on inside its container: the operator's pin, else what
 * the last deploy read from the image, else a domain's target port, else the source's
 * default. The same order `buildAppPlan` publishes by, plus the detection it learns
 * after the fact - so a service dialed by name is dialed where it actually listens.
 */
export function containerPortOf(app: {
    sourceType: string;
    sourceConfig: string;
    domains?: readonly { targetPort: number }[];
}): number {
    let source: Record<string, unknown> = {};
    try {
        source = JSON.parse(app.sourceConfig) as Record<string, unknown>;
    } catch {
        // A config that does not parse pins nothing.
    }
    if (typeof source.port === "number") return source.port;
    if (typeof source.detectedPort === "number") return source.detectedPort;
    return app.domains?.[0]?.targetPort ?? (app.sourceType === "image" ? 80 : 3000);
}

/**
 * How long a single deploy may take before it is stopped.
 *
 * A build with no bound is a service stuck in DEPLOYING for as long as nobody
 * notices - the failure this exists for held one for nine hours. Generous, because
 * a first build with a cold cache on a slow machine is legitimately slow, and the
 * point is to catch a wedge rather than to hurry anybody.
 */
const DEPLOY_DEADLINE_MS = 60 * 60_000;

/** Deployments running in THIS process, so a cancel can reach the work rather than
 *  only the record of it. Empty after a restart, which is why canceling also
 *  settles the row on its own - see `cancelDeployment`. */
const running = new Map<string, AbortController>();

/**
 * Stop a deployment that has not finished.
 *
 * Two halves, and each is useful without the other. The row is settled here, so a
 * deployment whose runner died with an earlier Polaris process (a restart mid-build
 * leaves one reading DEPLOYING forever) can still be cleared. And the abort tears
 * down the connection the work streams over, which is what ends the command on the
 * host - a cancel that only wrote to the database would leave the build running and
 * the operator with no way to tell.
 */
export async function cancelDeployment(deploymentId: string, ownerId: string): Promise<void> {
    // Scoped by the target's owner, the same rule `readDeployment` reads a log by -
    // so whoever can watch a deploy is whoever can stop it, and no narrower.
    const deployment = await prisma.deployment.findFirst({
        where: { id: deploymentId, target: { ownerId } },
        select: { status: true }
    });
    if (!deployment) throw new Error("Deployment not found");
    if (TERMINAL_DEPLOY_STATUSES.has(deployment.status))
        throw new Error("That deploy has already finished");

    running.get(deploymentId)?.abort(new Error("cancelled"));
    const settled = await settleDeployment(deploymentId, {
        status: "cancelled",
        error: CANCELED_REASON,
        finishedAt: new Date()
    });
    await dropReleaseDomain(deploymentId);
    if (settled)
        await notifyDeployFinished({ deploymentId, ownerId, ok: false }).catch(() => undefined);
}

/** Services read per page when repairing pointers at startup. */
const REPOINT_BATCH = 500;

/**
 * Put back the release a canceled deploy displaced on record.
 *
 * A cancel racing the runner's own verdict could leave the service pointing at the
 * canceled row, so it read as failed and switched off while the release before it
 * went on serving. Each such service points again at its newest release that is
 * still running; one with none keeps the pointer and reads as not running.
 */
async function repointCancelledReleases(): Promise<void> {
    let cursor: string | undefined;
    for (;;) {
        const apps = await prisma.application.findMany({
            where: {
                currentDeploymentId: { not: null },
                ...(cursor ? { id: { gt: cursor } } : {})
            },
            select: { id: true, currentDeploymentId: true },
            orderBy: { id: "asc" },
            take: REPOINT_BATCH
        });
        if (apps.length === 0) return;
        cursor = apps[apps.length - 1]?.id;
        await repointBatch(apps);
        if (apps.length < REPOINT_BATCH) return;
    }
}

async function repointBatch(
    apps: readonly { id: string; currentDeploymentId: string | null }[]
): Promise<void> {
    const cancelled = new Set(
        (
            await prisma.deployment.findMany({
                where: {
                    id: { in: apps.map((app) => app.currentDeploymentId as string) },
                    status: "cancelled"
                },
                select: { id: true }
            })
        ).map((row) => row.id)
    );
    for (const app of apps) {
        if (!cancelled.has(app.currentDeploymentId as string)) continue;
        const serving = await prisma.deployment.findFirst({
            where: { deployableType: "application", deployableId: app.id, status: "running" },
            orderBy: { createdAt: "desc" },
            select: { id: true }
        });
        if (!serving) continue;
        await prisma.application.updateMany({
            where: { id: app.id, currentDeploymentId: app.currentDeploymentId },
            data: { currentDeploymentId: serving.id }
        });
    }
}

/**
 * Fail whatever was still in flight when this process started.
 *
 * The queue lives in memory, so nothing survives a restart: a row left QUEUED or
 * DEPLOYING has no runner behind it and never will. Left alone it reads as a deploy
 * still going, which is the state an operator waits on instead of retrying. What this
 * process started itself before it got here (`startedHere`) is its own and live.
 */
export async function recoverAbandonedDeployments(): Promise<void> {
    try {
        await closeOutAbandoned([...(startedHere.ids ?? [])]);
    } finally {
        startedHere.ids = null;
    }
}

/** The deployments this process created before it closed out the abandoned ones;
 *  null once it has, when nothing needs telling apart any more. On the process, since
 *  Next can evaluate this module once per bundle layer. */
const startedHere = ((globalThis as Record<symbol, unknown>)[
    Symbol.for("polaris.deploy.started-here")
] ??= { ids: new Set<string>() }) as { ids: Set<string> | null };

/** Record a deployment row as this process's own work. */
export function startedInThisProcess(deploymentId: string): void {
    startedHere.ids?.add(deploymentId);
}

async function closeOutAbandoned(own: readonly string[]): Promise<void> {
    await repointCancelledReleases().catch((error) => {
        console.error("polaris: could not repair services pointing at a canceled deploy:", error);
    });
    // Read before the write, because the ids are needed afterwards: any of these
    // that reached GitHub is sitting in a repository reading "in progress", and
    // nothing will ever move it - the runner behind it died with the last process.
    const abandoned = await prisma.deployment.findMany({
        where: { status: { in: ["queued", "deploying"] }, id: { notIn: [...own] } },
        select: { id: true }
    });
    if (abandoned.length === 0) return;
    await prisma.deployment.updateMany({
        where: { id: { in: abandoned.map((row) => row.id) } },
        data: {
            status: "failed",
            error: RESTARTED_REASON,
            finishedAt: new Date()
        }
    });
    // The log is where the operator looks, and it stops wherever the build was when
    // the process went away - mid-install, with no error in it. Its last line says why.
    for (const row of abandoned)
        await noteOnDeploy(
            row.id,
            // i18n-ignore written into the deploy log, which is kept in one language
            `\n[error] ${RESTARTED_REASON}, so the build was cut off. Redeploy to build it again.`
        );
    console.warn(
        `polaris: ${abandoned.length} deploy(s) were interrupted by a restart and are marked failed`
    );
    for (const row of abandoned) await announceDeployFinished(row.id, "failed");
}

/**
 * Forget the hostname a release was given when its deploy does not come up. The
 * name is created before the build so the container can answer on it; a build that
 * failed has nothing behind it, and leaving the record would list a dead link and
 * keep the edge asking for a certificate nothing serves.
 */
async function dropReleaseDomain(deploymentId: string): Promise<void> {
    const removed = await prisma.domain.deleteMany({ where: { deploymentId, kind: "release" } });
    if (removed.count === 0) return;
    await dropGrantsOfGoneDomains().catch(() => undefined);
    await syncAppRoutes().catch(() => undefined);
}

/**
 * The shared deploy runner used by application and database deploys: open the log
 * file, resolve the ports and driver for the target, run the caller's work with a
 * RuntimeContext streaming into that log, and record the final status. Exported so
 * database-service reuses the exact same lifecycle.
 *
 * Interruptible in two ways, both through the same abort: an operator canceling it,
 * and the deadline below. Aborting is not a note in the database - it tears down the
 * connection the work is streaming over, and the far side ends the command when that
 * connection goes.
 */
export async function executeDeployment(
    deploymentId: string,
    target: TargetRow,
    ownerId: string,
    run: (ctx: RuntimeContext, driver: RuntimeDriver) => Promise<DeployResult>,
    buildSource?: BuildSource,
    pullImages: string[] = [],
    buildCommands?: BuildCommands,
    /** The machine a build from source runs on, when it is not this target. */
    builder?: BuildMachine,
    /** The release a scale step changed in its own project, which stays current
     *  rather than giving way to this deployment (see `settleScaleInPlace`). */
    scaledRelease?: string
): Promise<void> {
    // Canceled while it waited its turn on the target's queue. Nothing has started,
    // so there is nothing to unwind - and starting now would ignore the operator.
    const queuedRow = await prisma.deployment.findUnique({
        where: { id: deploymentId },
        select: { status: true, deployableType: true, deployableId: true }
    });
    if (!queuedRow || TERMINAL_DEPLOY_STATUSES.has(queuedRow.status)) return;

    await mkdir(deployLogDir(), { recursive: true });
    const logStream = createWriteStream(deployLogPath(deploymentId), { flags: "a" });
    const log = (chunk: Buffer): void => {
        logStream.write(chunk);
    };

    await prisma.deployment.update({
        where: { id: deploymentId },
        data: { status: "deploying", startedAt: new Date(), logPath: `${deploymentId}.log` }
    });
    await announceDeployStarted(deploymentId);
    // Not waited for: an endpoint slow to answer must not hold the deploy.
    void notifyDeployStarted(deploymentId);

    const controller = new AbortController();
    running.set(deploymentId, controller);
    // A build that hangs used to hold the service in DEPLOYING with no way out but a
    // restart, and nothing here bounded it. The deadline runs the same path an
    // operator's cancel does, so a wedged deploy ends by itself and says why.
    const deadline = setTimeout(() => {
        log(
            Buffer.from(
                `\n[error] this deploy passed ${DEPLOY_DEADLINE_MS / 60_000} minutes and was stopped\n`
            )
        );
        controller.abort(new Error("timed out"));
    }, DEPLOY_DEADLINE_MS);

    // Resolved inside the try, not before it: reaching a remote server can fail, and
    // when this sat above the try that failure escaped with the row still saying
    // DEPLOYING - a deploy that had already stopped and looked like one still going.
    let ports: RuntimePorts | undefined;
    let builderPorts: RuntimePorts | undefined;
    try {
        ports = restartingOnRemount(
            await getPorts(target, ownerId, controller.signal),
            machineOf(target),
            queuedRow.deployableType === "application" ? queuedRow.deployableId : undefined
        );
        // The build machine, opened alongside the one that runs it and bound to the
        // same cancel.
        if (builder) builderPorts = await getPorts(builder.target, ownerId, controller.signal);
        const driver = getDriver(target);
        const buildContext = buildSource
            ? "archive" in buildSource
                ? sourceUpload.uploadedBuildContext(
                      buildSource.archive,
                      log,
                      buildCommands,
                      buildSource.onlyDirectory
                  )
                : gitBuildContext(buildSource, log, buildCommands, (dir) =>
                      queuedRow.deployableType === "application"
                          ? queueDependencyScan(deploymentId, dir)
                          : Promise.resolve()
                  )
            : undefined;
        // Authenticate to any private registry whose image this deploy pulls, so the
        // pull below (inside the driver) is authorized. A login failure is logged but
        // not fatal - the pull surfaces the real error if the image is truly private.
        // The service's own pick wins; otherwise the login whose host matches.
        const pullingApp =
            queuedRow.deployableType === "application" ? queuedRow.deployableId : undefined;
        for (const image of pullImages) {
            const auth = await resolveRegistryLogin(ownerId, image, pullingApp);
            if (!auth) continue;
            if (!auth.matchesImage) {
                log(
                    Buffer.from(
                        `[warn] the chosen registry (${auth.registry || "Docker Hub"}) is not where ${image} is pulled from\n`
                    )
                );
            }
            log(Buffer.from(`Authenticating to ${auth.registry || "Docker Hub"}...\n`));
            try {
                await ports.login(auth.registry, auth.username, auth.password);
            } catch {
                log(Buffer.from("[warn] registry login failed; the pull may be unauthorized\n"));
            }
        }
        const result = await run(
            {
                ports,
                target: toTargetInfo(target),
                log,
                buildContext,
                ...(builder && builderPorts
                    ? {
                          builder: {
                              ports: builderPorts,
                              name: builder.name,
                              runsOn: builder.runsOn,
                              stageDir: stagingDir()
                          }
                      }
                    : {})
            },
            driver
        );
        // An abort usually surfaces as a thrown connection error below, but work that
        // was between two steps can come back with a verdict nobody is waiting for any
        // more. Promoting it would put a release the operator stopped in front of
        // traffic, which is the one outcome a cancel must never have.
        if (controller.signal.aborted) {
            await settleCancelled(deploymentId, ownerId, controller.signal.reason);
            return;
        }
        const settled = await settleDeployment(deploymentId, {
            status: result.ok ? "running" : "failed",
            imageTag: result.imageTag,
            // Kept only when what ran is a pinned release image; a release that
            // could not be pinned deployed all the same, with nothing to roll to.
            imageKept: result.ok && isReleaseImage(result.imageTag),
            // A failure always carries a reason, so the screen has something to say.
            error: result.ok ? result.error : result.error?.trim() || NO_REASON,
            finishedAt: new Date()
        });
        // A cancel that reached the row first owns the verdict. The runner can only
        // find out here, after its own build already came back, and promoting it
        // anyway is what left a canceled deploy marked as the service's release
        // while the one before it still served.
        if (!settled) {
            await abandonRelease(deploymentId, ports).catch(() => undefined);
            return;
        }
        if (result.ok && scaledRelease) await settleScaleInPlace(deploymentId, scaledRelease);
        else if (result.ok) await promoteDeployment(deploymentId);
        else await abandonRelease(deploymentId, ports).catch(() => undefined);
        await notifyDeployFinished({ deploymentId, ownerId, ok: result.ok });
    } catch (error) {
        if (controller.signal.aborted) {
            await settleCancelled(deploymentId, ownerId, controller.signal.reason);
            return;
        }
        log(Buffer.from(`\n[error] ${error instanceof Error ? error.message : String(error)}\n`));
        await settleDeployment(deploymentId, {
            status: "failed",
            error: (error instanceof Error && error.message.trim()) || NO_REASON,
            finishedAt: new Date()
        });
        await abandonRelease(deploymentId, ports).catch(() => undefined);
        await notifyDeployFinished({ deploymentId, ownerId, ok: false });
    } finally {
        clearTimeout(deadline);
        if (running.get(deploymentId) === controller) running.delete(deploymentId);
        await ports?.dispose().catch(() => undefined);
        await builderPorts?.dispose().catch(() => undefined);
        logStream.end();
    }
}

/**
 * Record how a deployment ended, unless it has already ended.
 *
 * `updateMany` on a non-terminal row rather than a plain update, because two things
 * can be writing the verdict at once: a cancel that has already settled the row, and
 * the runner arriving at its own conclusion moments later. First one wins, and the
 * one that matters is the operator's.
 */
async function settleDeployment(
    deploymentId: string,
    data: {
        status: string;
        imageTag?: string;
        imageKept?: boolean;
        error?: string | null;
        finishedAt: Date;
    }
): Promise<boolean> {
    const written = await prisma.deployment.updateMany({
        where: { id: deploymentId, status: { notIn: [...TERMINAL_DEPLOY_STATUSES] } },
        data
    });
    if (written.count === 0) return false;
    // Here rather than at each of the four callers, for the same reason the alert
    // is raised here: this is the one place a deploy ends, and a verdict that
    // reached GitHub on some paths and not others is the gap worth closing.
    await announceDeployFinished(deploymentId, data.status);
    return true;
}

/** Finish a deployment that was stopped rather than allowed to fail: the release is
 *  never promoted, its hostname goes the way a failed build's does, and the reason
 *  says which of the two ways it was stopped. */
async function settleCancelled(
    deploymentId: string,
    ownerId: string,
    reason: unknown
): Promise<void> {
    const timedOut = reason instanceof Error && reason.message === "timed out";
    const settled = await settleDeployment(deploymentId, {
        status: "cancelled",
        error: timedOut ? timedOutReason(DEPLOY_DEADLINE_MS / 60_000) : CANCELED_REASON,
        finishedAt: new Date()
    });
    await abandonRelease(deploymentId).catch(() => undefined);
    // Only when this call is the one that settled it: a cancel from the UI has already
    // told whoever was watching, and saying it twice reads as two failed deploys.
    if (settled) await notifyDeployFinished({ deploymentId, ownerId, ok: false });
}

/**
 * Promote a just-succeeded deployment to be its application's current release.
 * Unless the app keeps release history (`keepReleases`), any prior release still
 * marked "running" is superseded to "removed" - so the Deployments tab shows one
 * ACTIVE release over a REMOVED history, the way Railway does, instead of several
 * stale "running" rows. No-op for non-application deployables.
 *
 * Promoting is what moves the service's address: `syncAppRoutes` re-points the
 * service's own domains at whichever release is current, so the address never
 * changes even though what answers on it does.
 */
async function promoteDeployment(deploymentId: string): Promise<void> {
    const dep = await prisma.deployment.findUnique({
        where: { id: deploymentId },
        select: { deployableType: true, deployableId: true, status: true, trigger: true }
    });
    if (dep?.deployableType !== "application") return;
    // Only a release that finished: a stopped or failed one never takes traffic.
    if (dep.status !== "running") return;
    promoting.add(dep.deployableId);
    try {
        // Somebody who deploys a stopped service wants it up. Left recorded as
        // stopped, the pass in `desired-state.ts` would stop it again.
        if (!dep.trigger || ASKED_FOR.has(dep.trigger))
            await prisma.application.updateMany({
                where: { id: dep.deployableId, desiredState: "stopped" },
                data: { desiredState: "running" }
            });
        await promoteRelease(deploymentId, dep);
    } finally {
        promoting.delete(dep.deployableId);
    }
}

/** The triggers that are somebody asking for the service to run. A push, a new image
 *  or a changed setting leaves one that was stopped the way it was. */
const ASKED_FOR: ReadonlySet<string> = new Set([
    "manual",
    "rollback",
    "upload",
    "promotion",
    "automation"
]);

/** The services a promotion is under way for: what it replaced is its own to
 *  drain and retire, never `retireHeldReleases`'. */
const promoting = new Set<string>();

/** Whether a promotion is under way for a service, so a sweep leaves it alone. */
export function releaseBusy(applicationId: string): boolean {
    return promoting.has(applicationId);
}

async function promoteRelease(
    deploymentId: string,
    dep: { readonly deployableId: string }
): Promise<void> {
    // The new copy of a service being moved: the service belongs to its server from
    // here, and the old copy is the move's to retire once DNS has followed.
    await serverMoves.takeOver(deploymentId);
    const [app, promoted] = await Promise.all([
        prisma.application.findUnique({
            where: { id: dep.deployableId },
            select: {
                keepReleases: true,
                drainSeconds: true,
                target: { select: { hostId: true } },
                environment: { select: { project: { select: { ownerId: true } } } }
            }
        }),
        prisma.deployment.findUnique({ where: { id: deploymentId }, select: { closesPort: true } })
    ]);
    // A release that closes the service's host port stores it closed here, before
    // the switch below, so the routes that switch writes dial the new release by
    // name rather than a port it never published.
    const closesPort = promoted?.closesPort === true;
    // What was serving until now, read before it is marked superseded: a change-over
    // takes it down once the new release has the traffic.
    const replaced = await prisma.deployment.findMany({
        where: {
            deployableType: "application",
            deployableId: dep.deployableId,
            status: "running",
            id: { not: deploymentId }
        },
        select: { id: true, commitSha: true, isolated: true, cutover: true }
    });
    await prisma.application.update({
        where: { id: dep.deployableId },
        // A release that just came up is awake, whatever its service was before.
        data: {
            currentDeploymentId: deploymentId,
            asleepSince: null,
            ...(closesPort ? { publishPort: false, publishPortChosen: false } : {})
        }
    });
    await promoteFileJobs(dep.deployableId, deploymentId).catch((error) => {
        console.error("polaris: could not take a release's scheduled jobs:", error);
    });
    // Its private names count as live from here: it is the one serving them.
    await promoteStagedNames(dep.deployableId, deploymentId).catch((error) => {
        console.error("polaris: could not record a release's private names:", error);
    });
    // The switch: the edge routes are rewritten to dial the release now current,
    // which a change-over release only becomes after it came up and opened its
    // port. A domain whose first deploy just came up starts serving here too.
    const switched = await switchEdge(app?.target.hostId ?? null);
    // A release still running beside the new one stays on record as running when
    // the edge did not take the switch - it is still the one being dialed, and it
    // is retired on the next promotion that does reach the edge.
    const held = switched ? [] : await stillServingProjects(dep.deployableId, replaced);
    if (!app?.keepReleases) {
        await prisma.deployment.updateMany({
            where: {
                deployableType: "application",
                deployableId: dep.deployableId,
                status: "running",
                id: { notIn: [deploymentId, ...held] }
            },
            data: { status: "removed", finishedAt: new Date() }
        });
    }
    // Last, once the edge already points wherever it now points - and never when
    // it could not be told, which would take down the only release it still dials.
    if (switched) {
        // The drain: the edge picks the file up, and what is in flight to the old
        // release finishes. Only when something is about to be taken down.
        if (await anythingToRetire(dep.deployableId, replaced)) await drain(app?.drainSeconds);
        // A kept release out of the window goes only now: until the edge took the
        // file, the one before this was still the one it dialed.
        await retireOldReleases(dep.deployableId).catch((error) => {
            console.error("polaris: could not retire superseded releases:", error);
        });
        await retireReplaced(dep.deployableId, replaced).catch((error) => {
            console.error("polaris: could not take the replaced release down:", error);
        });
    } else if (held.length > 0) {
        console.error(
            `polaris: kept ${held.length} replaced release(s) of ${dep.deployableId} running: the edge did not take the new route, so it still dials them`
        );
    }
    await pruneReleaseImages(dep.deployableId).catch((error) => {
        console.error("polaris: could not tidy the kept release images:", error);
    });
    // Then what the engine holds beyond what the rows say: the pins of failed and
    // canceled deploys, of deleted services, of a removal that failed once.
    void sweepReleaseImagesFor(dep.deployableId).catch((error: unknown) => {
        console.error("polaris: could not sweep the release images:", error);
    });
    // A tunnel connector pointed at the port follows the service to its name.
    if (closesPort && app) {
        await repointConnectors(dep.deployableId, app.environment.project.ownerId);
    }
    // Its other servers take the same release next.
    await serviceServers.followElsewhere(dep.deployableId);
    // Cloudflare would keep serving the previous release's assets from its cache.
    void import("./cdn").then(({ purgeAfterPromotion }) => purgeAfterPromotion(dep.deployableId));
}

/**
 * Retire what a promotion had to keep running because the edge in front of it
 * could not be told: once a later sync reached that edge, it dials the release now
 * current and the replaced one is only holding its volumes. Drained first, the way
 * a promotion does it. Never a release newer than the one serving - that is a
 * deploy on its way to being promoted - and never one a promotion is handling now.
 */
async function retireHeldReleases(unreachedHosts: ReadonlySet<string>): Promise<void> {
    const running = await prisma.deployment.findMany({
        where: { deployableType: "application", status: "running" },
        select: {
            id: true,
            deployableId: true,
            commitSha: true,
            isolated: true,
            cutover: true,
            createdAt: true
        }
    });
    const candidates = [...new Set(running.map((row) => row.deployableId))].filter(
        (applicationId) => !promoting.has(applicationId)
    );
    if (candidates.length === 0) return;
    const apps = await prisma.application.findMany({
        where: { id: { in: candidates }, currentDeploymentId: { not: null } },
        select: {
            id: true,
            keepReleases: true,
            currentDeploymentId: true,
            target: { select: { hostId: true } }
        }
    });
    const held = new Map<string, typeof running>();
    for (const app of apps) {
        if (app.target.hostId && unreachedHosts.has(app.target.hostId)) continue;
        const current = running.find((row) => row.id === app.currentDeploymentId);
        if (!current) continue;
        const replaced = running.filter(
            (row) =>
                row.deployableId === app.id &&
                row.id !== current.id &&
                row.createdAt < current.createdAt &&
                (!app.keepReleases || row.cutover)
        );
        if (replaced.length === 0) continue;
        const serving = new Set(await stillServingProjects(app.id, replaced));
        const retiring = replaced.filter((row) => serving.has(row.id));
        if (retiring.length > 0) held.set(app.id, retiring);
    }
    if (held.size === 0) return;
    await drain();
    for (const [applicationId, rows] of held) {
        if (promoting.has(applicationId)) continue;
        await retireReplaced(applicationId, rows);
        await prisma.deployment.updateMany({
            where: { id: { in: rows.map((row) => row.id) }, status: "running" },
            data: { status: "removed", finishedAt: new Date() }
        });
    }
}

/** How long a replaced release keeps answering after the change-over: the edge
 *  reads its routes from a watched file (Traefik batches what it sees for up to two
 *  seconds), and the requests already on their way to the old release get to
 *  finish. */
export const CUTOVER_DRAIN_MS = 10_000;

/** Wait out the drain. A seam, so the ordering can be tested without waiting. */
export const cutoverClock = {
    drain: (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))
};

/** Never less than the edge needs to pick its new routes up. */
function drain(seconds?: number | null): Promise<void> {
    return cutoverClock.drain(Math.max(CUTOVER_DRAIN_MS, (seconds ?? 0) * 1000));
}

/** The same wait, before a release replaced on another server is taken down. */
export const drainBeforeRetiring = drain;

/** Whether promoting leaves a release container to take down: one the change-over
 *  replaced, or a kept one fallen out of the window. */
async function anythingToRetire(
    applicationId: string,
    replaced: readonly {
        id: string;
        commitSha: string | null;
        isolated: boolean;
        cutover: boolean;
    }[]
): Promise<boolean> {
    if ((await stillServingProjects(applicationId, replaced)).length > 0) return true;
    const kept = await prisma.deployment.count({
        where: {
            deployableType: "application",
            deployableId: applicationId,
            status: "running",
            isolated: true,
            cutover: false
        }
    });
    return kept > deployReleases.KEPT_RELEASES;
}

/**
 * Rewrite the edges' routes, and say whether the one in front of a service took
 * them: this machine's file was written, and - for a service on another server -
 * that server's edge was reached. A service on another server whose edge is not
 * one Polaris pushes to is routed by its labels, which every release carries, so
 * there is nothing to wait for there.
 */
async function switchEdge(hostId: string | null): Promise<boolean> {
    try {
        const { unreachedHosts } = await publishAppRoutes();
        return !hostId || !unreachedHosts.has(hostId);
    } catch (error) {
        console.error("polaris: could not write the edge routes:", error);
        return false;
    }
}

/**
 * The replaced releases that still have containers of their own running beside the
 * one now current - the ones `retireReplaced` would take down. An ordinary redeploy
 * in place has none: it replaced what was there.
 */
async function stillServingProjects(
    applicationId: string,
    replaced: readonly {
        id: string;
        commitSha: string | null;
        isolated: boolean;
        cutover: boolean;
    }[]
): Promise<string[]> {
    const app = await prisma.application.findUnique({
        where: { id: applicationId },
        include: { environment: { include: { project: true } } }
    });
    if (!app) return [];
    const serving = await deployReleases.currentReleaseRef(app);
    const base = deployReleases.serviceRef(app.environment.project.slug, app.slug, app.id);
    return replaced
        .filter(
            (row) =>
                (row.isolated
                    ? deployReleases.releaseRef(base, deployReleases.markerOf(row)).project
                    : base.project) !== serving.project
        )
        .map((row) => row.id);
}

/**
 * Take down what a deploy replaced, wherever it ran.
 *
 * For a service that does not keep its releases, everything that was serving
 * before goes: a change-over copy, the service's own project the first change-over
 * leaves behind, or a release left running when keeping them was turned off. For
 * one that does, only change-over copies go - the kept ones are
 * `retireOldReleases`' window. Nothing that resolves to the project now serving is
 * ever taken down, which is what an ordinary redeploy in place resolves to.
 *
 * After a short wait: the replaced release has been answering beside the new one
 * under the same name, and the requests already in flight to it get to finish.
 */
async function retireReplaced(
    applicationId: string,
    replaced: readonly {
        id: string;
        commitSha: string | null;
        isolated: boolean;
        cutover: boolean;
    }[]
): Promise<void> {
    const app = await prisma.application.findUnique({
        where: { id: applicationId },
        include: { environment: { include: { project: true } }, target: true }
    });
    if (!app) return;
    const serving = await deployReleases.currentReleaseRef(app);
    const base = deployReleases.serviceRef(app.environment.project.slug, app.slug, app.id);
    // A service that keeps its releases keeps them; only a change-over copy
    // beside them goes.
    const retiring = replaced.filter((row) => !app.keepReleases || row.cutover);
    const projects = new Set(
        retiring.map((row) =>
            row.isolated
                ? deployReleases.releaseRef(base, deployReleases.markerOf(row)).project
                : base.project
        )
    );
    // Whatever resolves to what is serving now stays - an ordinary redeploy in
    // place replaces the project it came from.
    projects.delete(serving.project);
    if (projects.size === 0 && retiring.length === 0) return;
    const swarm = app.target.runtime === "swarm";
    const ports = await getPorts(app.target as TargetRow, app.environment.project.ownerId);
    try {
        for (const project of projects) {
            await (swarm ? ports.stackDown(project) : ports.composeDown(project)).catch(
                (error: unknown) => {
                    console.error(`polaris: could not take ${project} down by name:`, error);
                }
            );
        }
        // The names above are worked out again from the rows, and taken down
        // through the compose file kept for each. A release created under another
        // shape - the service's own project from before releases had their own -
        // or one whose file no longer names its container survives that, still
        // serving beside the new one. The engine's labels find it whatever it is
        // called.
        await downSupersededReleases(
            app,
            ports,
            retiring.map((row) => row.id)
        ).catch((error: unknown) => {
            console.error("polaris: could not list the replaced release's containers:", error);
        });
    } finally {
        await ports.dispose().catch(() => undefined);
    }
    await prisma.deployment.updateMany({
        where: {
            id: { in: replaced.filter((row) => row.cutover).map((row) => row.id) },
            status: "running"
        },
        data: { status: "removed", finishedAt: new Date() }
    });
}

/**
 * A change-over release that did not come up: its own project goes, so nothing is
 * left crash-looping under the service's name beside the release still serving.
 * Never the project that is serving. Anything else a failed deploy leaves (the
 * hostname a kept release was given) goes as it always has.
 */
async function abandonRelease(deploymentId: string, open?: RuntimePorts): Promise<void> {
    await dropReleaseDomain(deploymentId);
    const row = await prisma.deployment.findUnique({
        where: { id: deploymentId },
        select: { id: true, commitSha: true, cutover: true, deployableId: true }
    });
    if (!row?.cutover) return;
    const app = await prisma.application.findUnique({
        where: { id: row.deployableId },
        include: { environment: { include: { project: true } }, target: true }
    });
    if (!app) return;
    const project = deployReleases.releaseRef(
        deployReleases.serviceRef(app.environment.project.slug, app.slug, app.id),
        deployReleases.markerOf(row)
    ).project;
    if (project === (await deployReleases.currentReleaseRef(app)).project) return;
    const ports =
        open ?? (await getPorts(app.target as TargetRow, app.environment.project.ownerId));
    try {
        await ports.composeDown(project).catch(() => undefined);
    } finally {
        if (!open) await ports.dispose().catch(() => undefined);
    }
}

/**
 * Give this deployment the hostname it will answer on for as long as it is kept:
 * the service's own address with the release marker added to it. Derived from the
 * stored address rather than resolved afresh, so the release lands on the same
 * base and the same certificate as the service itself.
 *
 * Returns null when there is nothing to derive from (no address yet) or the name
 * would not fit - the deploy carries on, it simply has no release URL.
 */
async function ensureReleaseDomain(
    applicationId: string,
    release: { id: string; commitSha: string | null }
): Promise<string | null> {
    const stable = await prisma.domain.findFirst({
        where: { applicationId, deploymentId: null, kind: { in: ["auto", "lan"] } },
        orderBy: { createdAt: "asc" },
        select: { hostname: true, targetPort: true, certResolver: true, pathPrefix: true }
    });
    if (!stable) return null;
    const hostname = releaseDomain(stable.hostname, deployReleases.markerOf(release));
    if (!hostname) return null;
    // Re-deploying the same commit lands on the same hostname; point the existing
    // record at the new build rather than failing on the unique hostname.
    const existing = await prisma.domain.findUnique({
        where: { hostname },
        select: { id: true, applicationId: true }
    });
    if (existing) {
        if (existing.applicationId !== applicationId) return null;
        await prisma.domain.update({
            where: { id: existing.id },
            data: {
                deploymentId: release.id,
                targetPort: stable.targetPort,
                certResolver: stable.certResolver
            }
        });
        return hostname;
    }
    await prisma.domain.create({
        data: {
            applicationId,
            hostname,
            kind: "release",
            deploymentId: release.id,
            targetPort: stable.targetPort,
            certResolver: stable.certResolver,
            pathPrefix: stable.pathPrefix
        }
    });
    return hostname;
}

/**
 * Tear down the releases that have fallen out of the kept window: their container
 * goes, their hostname goes with it, and the row is marked removed. Without this a
 * service that keeps history would accumulate a container and a certificate per
 * commit until the host ran out of room. The current release is never a candidate.
 */
async function retireOldReleases(applicationId: string): Promise<void> {
    const app = await prisma.application.findUnique({
        where: { id: applicationId },
        include: { environment: { include: { project: true } }, target: true }
    });
    const current = app?.currentDeploymentId
        ? await prisma.deployment.findUnique({
              where: { id: app.currentDeploymentId },
              select: { isolated: true, cutover: true }
          })
        : null;
    // A change-over release is not a kept one: what it replaced goes in `retireReplaced`.
    if (!app || !current?.isolated || current.cutover) return;
    const kept = await prisma.deployment.findMany({
        where: {
            deployableType: "application",
            deployableId: applicationId,
            status: "running",
            isolated: true
        },
        orderBy: { createdAt: "desc" },
        select: { id: true, commitSha: true, cutover: true }
    });
    const retiring = kept
        .slice(deployReleases.KEPT_RELEASES)
        .filter((release) => release.id !== app.currentDeploymentId);

    const base = deployReleases.serviceRef(app.environment.project.slug, app.slug, app.id);
    const ports = await getPorts(app.target as TargetRow, app.environment.project.ownerId);
    try {
        // The service's own project, left behind the first time it started keeping its
        // releases apart. Nothing points at it any more, and it still holds the
        // service's port; downing it is a no-op once it is empty.
        await ports.composeDown(base.project).catch(() => undefined);
        for (const release of retiring) {
            await ports
                .composeDown(
                    deployReleases.releaseRef(base, deployReleases.markerOf(release)).project
                )
                .catch(() => undefined);
            await prisma.domain.deleteMany({ where: { applicationId, deploymentId: release.id } });
            await dropGrantsOfGoneDomains().catch(() => undefined);
            await prisma.deployment.update({
                where: { id: release.id },
                data: { status: "removed", finishedAt: new Date() }
            });
        }
    } finally {
        await ports.dispose().catch(() => undefined);
    }
}

/**
 * Take every release of a service down, whichever project each one runs under.
 * Used when the service itself is going away, moving server, or giving up its
 * history - anything that leaves a container behind with nothing pointing at it.
 */
async function downAllReleases(
    app: { id: string; slug: string; environment: { project: { slug: string } } },
    ports: Awaited<ReturnType<typeof getPorts>>,
    swarm: boolean
): Promise<void> {
    const base = deployReleases.serviceRef(app.environment.project.slug, app.slug, app.id);
    const releases = await prisma.deployment.findMany({
        where: {
            deployableType: "application",
            deployableId: app.id,
            status: { in: ["running", "stopped"] }
        },
        select: { id: true, commitSha: true, cutover: true }
    });
    const projects = [
        base.project,
        ...releases.map(
            (release) => deployReleases.releaseRef(base, deployReleases.markerOf(release)).project
        )
    ];
    for (const project of [...new Set(projects)]) {
        if (swarm) await ports.stackDown(project).catch(() => undefined);
        else await ports.composeDown(project).catch(() => undefined);
    }
    // And whatever the names above missed, by the engine's labels: nothing of the
    // service is kept, so every release container of it goes, volumes left alone.
    if (ports.releaseContainers && ports.removeContainer) {
        const containers = await ports.releaseContainers().catch(() => []);
        const left = supersededContainers(containers, base.project, new Set());
        const plan = removalPlan(left);
        for (const container of plan.containers)
            await ports.removeContainer(container.id).catch(() => undefined);
        for (const stack of plan.stacks) await ports.stackDown(stack).catch(() => undefined);
    }
}

/** Put a job in a server's line: alone on it, or beside others (see `target-queue.ts`). */
export function enqueueOnTarget(targetId: string, job: () => Promise<void>, beside?: Beside): void {
    queue.enqueue(targetId, job, beside);
}

// --- the line of deploys on each server (no external broker) ----------------

const queue = new TargetQueue(lanesOn);
