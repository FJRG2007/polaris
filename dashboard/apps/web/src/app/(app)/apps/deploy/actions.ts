"use server";

/**
 * Deploy app server actions. Project/application management and deploys are gated
 * on deploy.manage and re-validated server-side. Creating an application resolves
 * the owner's local target lazily, so a first deploy works with no server setup.
 */

import * as recycleBin from "@/lib/deploy/recycle-bin";
import { z } from "zod";
import { domainPrivateInputSchema } from "@/lib/deploy/private-domain";
import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import * as follow from "@/lib/follow/follow";
import { listHosts } from "@/lib/host-service";
import { failure, firstIssue, reply } from "./reply";
import { normalizeRoot } from "@polaris/deploy";
import {
    requireVariableScopeAccess,
    variableScopeSchema,
    variableTargetType
} from "@/lib/deploy/variable-groups";
import { requirePermission } from "@/lib/session";
import { assertScopeOwner } from "@/lib/waf-service";
import { principalsWithinReach, setWafLogin } from "@/lib/waf-login";
import * as activity from "@/lib/activity/activity";
import * as comments from "@/lib/comments/comments";
import * as deployService from "@/lib/deploy-service";
import type { DomainOwner } from "@/lib/owner-domains";
import { parseGithubRepo } from "@/lib/repo-reference";
import { getNetworkStatus } from "@/lib/network-service";
import { githubRepoChoiceRefusal, githubTokenForUser } from "@/lib/github-access";
import * as environments from "@/lib/deploy/environments";
import { guardSupportsChallenge } from "@/lib/deploy/router";
import { NEW_ENVIRONMENT_NETWORK_MODE } from "@/lib/deploy/service-networks";
import * as templateSetup from "@/lib/deploy/template-setup";
import { requireOrgPermission } from "@/lib/orgs/org-service";
import { setDomainCertificate } from "@/lib/domain-cert-service";
import { listConnections, getDriver } from "@/lib/storage-service";
import { resolveScope, scopeOrgIdFor } from "@/lib/workspace-scope";
import { getFlagsForEnvironment } from "@/lib/deploy-project-service";
import { ensurePublicIp, getDomainConfig } from "@/lib/domain-service";
import { deployTargetOrgId, recordDeployAudit } from "@/lib/deploy-audit";
import { pickerRepoList, pickerRepoSearch } from "@/lib/github-repo-picker";
import { provisionHostnameDns, type HostnameDnsResult } from "@/lib/domain-dns";
import { applyImportedAfterCreate, importedCreate } from "@/lib/deploy/repo-import";
import { getOrCreateLocalTarget, getOrCreateHostTarget } from "@/lib/deploy-target-service";
import {
    serviceTemplate,
    serviceTemplateIdSchema,
    templateNeedsSetup,
    WAF_LIST_MAX,
    wafPrincipalGrantSchema
} from "@polaris/core";
import {
    inspectGithubRepo,
    readGithubRepoSetup,
    type GithubRepo,
    type RepoInspection
} from "@/lib/github-service";
import {
    getDomainZones,
    isBaseZoneKey,
    listDeployZones,
    type DeployZoneOption
} from "@/lib/domain-zones";
import {
    getCloudflareAccountStatus,
    type CloudflareAccountStatus
} from "@/lib/integrations/cloudflare-account-service";
import {
    envVarScope,
    listEnvVars,
    revealEnvVar,
    type EnvScope,
    type EnvVarView
} from "@/lib/env-var-service";
import {
    listVolumes,
    createVolume,
    updateVolume,
    deleteVolume,
    type VolumeView
} from "@/lib/deploy-volume-service";
import {
    getQuickTunnelStatus,
    startQuickTunnel,
    stopQuickTunnel,
    type QuickTunnelStatus
} from "@/lib/deploy/quick-tunnel-service";
import {
    getNgrokTunnelStatus,
    startNgrokTunnel,
    stopNgrokTunnel,
    type NgrokTunnelStatus
} from "@/lib/deploy/ngrok-tunnel-service";
import { listRegistries, type RegistryCredentialView } from "@/lib/registry-credential-service";
import {
    createDatabase,
    databaseConnection,
    deployDatabase,
    listDatabaseInstances,
    type DatabaseConnection,
    type DbEngine
} from "@/lib/database-service";
import {
    getNamedTunnelStatus,
    namedTunnelConnectedElsewhere,
    provisionNamedTunnel,
    setNamedTunnelEnabled,
    startNamedTunnel,
    stopNamedTunnel,
    type NamedTunnelStatus,
    type TunnelConnectedElsewhere
} from "@/lib/deploy/named-tunnel-service";
import {
    accessCan,
    accessInEnvironment,
    requireApplicationAccess,
    requireDatabaseAccess,
    requireDeploymentAccess,
    requireDomainAccess,
    requireEnvironmentAccess,
    requireProjectAccess,
    deployLimit,
    limitAllows
} from "@/lib/deploy-project-access";
import {
    appEdgeConfigSchema,
    canHostMount,
    subjectCommentSchema,
    databaseCreateSchema,
    cloudConnectSchema,
    cloudCreateSchema,
    type CloudCreateInput,
    cloudAmqpCreateSchema,
    type CloudConnectInput,
    type CloudAmqpCreateInput,
    environmentCreateSchema,
    DB_ENGINES,
    normalizeRelPath,
    runtimeVersionSchema,
    type DatabaseCreateInput,
    type DeployVolumeInput,
    type DeployVolumeUpdateInput,
    type StorageProviderKind
} from "@polaris/core";

const DEPLOY_PATH = "/apps/deploy";

/**
 * Record something that happened to a service, in both places it belongs.
 *
 * The audit log and the activity feed look like the same row and are not. The
 * audit log answers "who did this, from what address, on which session", is read
 * by administrators and by the firewall, and is kept and indexed for that. The
 * activity feed answers "what happened to this service", is read by whoever owns
 * it, and carries the before and after of the change. One event, two readers,
 * different retention - so both are written, and they are written here together
 * rather than at thirty call sites where one of them would be forgotten.
 */
async function recordServiceEvent(
    actorId: string,
    applicationId: string,
    audit: string,
    action: string,
    values?: { from?: string | null; to?: string | null }
): Promise<void> {
    await recordDeployAudit({
        actorId,
        action: audit,
        targetType: "application",
        targetId: applicationId
    });
    await activity.record({
        subjectType: "app",
        subjectId: applicationId,
        userId: actorId,
        action,
        fromValue: values?.from ?? null,
        toValue: values?.to ?? null
    });
}

export async function createProjectAction(input: {
    name: string;
}): Promise<{ error?: string; id?: string }> {
    const user = await requirePermission("deploy.manage");
    const name = input.name?.trim();
    if (!name) return { error: await reply("project.nameRequired") };
    // A project made now would be outside a limited account's own list.
    if (await deployLimit(user.id)) return { error: await reply("common.accessLimit") };
    try {
        // The project lands on whichever shelf is open. Working from an
        // organization takes being allowed to run its services - being on its
        // roster is not enough to put something on the group's shelf.
        const orgId = await scopeOrgIdFor(user.id);
        if (orgId)
            await requireOrgPermission(
                { id: user.id, isAdmin: user.isAdmin },
                orgId,
                "deploy.manage"
            );

        // Closed to every other project from the start, like Railway's.
        const project = await deployService.createProject(
            user.id,
            name,
            orgId,
            NEW_ENVIRONMENT_NETWORK_MODE
        );
        await recordDeployAudit({
            actorId: user.id,
            orgId: orgId ?? undefined,
            action: "deploy.project.create",
            targetType: "project",
            targetId: project.id
        });
        revalidatePath(DEPLOY_PATH);
        return { id: project.id };
    } catch (caught) {
        return {
            error: caught instanceof Error ? caught.message : await reply("project.createFailed")
        };
    }
}

export async function deleteProjectAction(projectId: string): Promise<{ error?: string }> {
    const user = await requirePermission("deploy.manage");
    try {
        if (!(await limitAllows(user.id, projectId, "manage")))
            return { error: await reply("common.accessLimit") };
        // Only the owner may delete a project. Being an admin *on* one is enough to
        // change everything inside it, and deliberately not enough to remove the
        // thing itself.
        // Read before the delete: afterwards nothing is left to say whose it was.
        const orgId = (await deployTargetOrgId("project", projectId)) ?? undefined;
        await recycleBin.binProject(projectId, user.id, user.id);
        await recordDeployAudit({
            actorId: user.id,
            orgId,
            action: "deploy.project.delete",
            targetType: "project",
            targetId: projectId
        });
        revalidatePath(DEPLOY_PATH);
        return {};
    } catch (caught) {
        return {
            error: caught instanceof Error ? caught.message : await reply("project.deleteFailed")
        };
    }
}

export async function createEnvironmentAction(input: {
    projectId: string;
    name: string;
    /** An environment of the same project to copy, instead of starting empty. */
    cloneFrom?: string;
    /** The branch every repository-built service in it follows. */
    branch?: string;
    /** Deploy the copy once it exists. */
    deploy?: boolean;
}): Promise<{ error?: string; id?: string }> {
    const user = await requirePermission("deploy.manage");
    const parsed = environmentCreateSchema.safeParse(input);
    if (!parsed.success) {
        return { error: await firstIssue(parsed.error, "environment.checkDetails") };
    }
    const { name, cloneFrom, branch, deploy } = parsed.data;
    try {
        const access = await requireProjectAccess(input.projectId, user.id, "project.settings");
        // A copy carries the original's variables and secrets, so it takes being
        // allowed into the original; deploying it takes being allowed to deploy.
        if (cloneFrom && !accessInEnvironment(access, cloneFrom)) {
            return { error: await reply("environment.notFound") };
        }
        if (cloneFrom && deploy && !accessCan(access, "deploy.run")) {
            return {
                error: await reply("environment.cannotDeploy")
            };
        }
        const environment = cloneFrom
            ? await environments.cloneEnvironment(cloneFrom, access.ownerId, {
                  name,
                  branch,
                  projectId: input.projectId
              })
            : await deployService.createEnvironment(
                  input.projectId,
                  access.ownerId,
                  name,
                  branch,
                  NEW_ENVIRONMENT_NETWORK_MODE
              );
        if (cloneFrom && deploy) {
            // Queued, not awaited: the caller lands on the environment and watches
            // its services come up on the board.
            void environments
                .deployEnvironment(environment.id, access.ownerId, user.id)
                .catch((error: unknown) => {
                    console.error("polaris: a copied environment could not be deployed:", error);
                });
        }
        await recordDeployAudit({
            actorId: user.id,
            action: "deploy.env.create",
            targetType: "environment",
            targetId: environment.id
        });
        revalidatePath(`${DEPLOY_PATH}/${input.projectId}`);
        return { id: environment.id };
    } catch (caught) {
        return {
            error:
                caught instanceof Error ? caught.message : await reply("environment.createFailed")
        };
    }
}

export async function saveLayoutAction(input: {
    environmentId: string;
    layout: string;
}): Promise<{ error?: string }> {
    const user = await requirePermission("deploy.manage");
    try {
        const access = await requireEnvironmentAccess(
            input.environmentId,
            user.id,
            "service.configure"
        );
        await deployService.saveEnvironmentLayout(
            input.environmentId,
            access.ownerId,
            input.layout
        );
        return {};
    } catch (caught) {
        return {
            error:
                caught instanceof Error ? caught.message : await reply("environment.layoutFailed")
        };
    }
}

export async function deleteEnvironmentAction(input: {
    environmentId: string;
    projectId: string;
}): Promise<{ error?: string }> {
    const user = await requirePermission("deploy.manage");
    try {
        const access = await requireEnvironmentAccess(
            input.environmentId,
            user.id,
            "project.settings"
        );
        await deployService.deleteEnvironment(input.environmentId, access.ownerId);
        await recordDeployAudit({
            actorId: user.id,
            orgId: access.orgId ?? undefined,
            action: "deploy.env.delete",
            targetType: "environment",
            targetId: input.environmentId
        });
        revalidatePath(`${DEPLOY_PATH}/${input.projectId}`);
        return {};
    } catch (caught) {
        return {
            error:
                caught instanceof Error ? caught.message : await reply("environment.deleteFailed")
        };
    }
}

/** A new service's firewall login, as the new-service form sends it. */
const createLoginSchema = z.object({
    loginAllowPrincipals: z.array(wafPrincipalGrantSchema).max(WAF_LIST_MAX),
    loginDenyPrincipals: z.array(wafPrincipalGrantSchema).max(WAF_LIST_MAX)
});

export async function createApplicationAction(input: {
    environmentId: string;
    name: string;
    sourceType?: string;
    imageRef?: string;
    repoUrl?: string;
    branch?: string;
    dockerfilePath?: string;
    rootDirectory?: string;
    provider?: string;
    port?: number;
    serverId?: string;
    /** Take the settings the repository's own deploy files set (railway.json,
     *  render.yaml, netlify.toml, vercel.json, Procfile, app.json). */
    useRepoConfig?: boolean;
    /** A one-click service: its image, port, volumes and variables come from the
     *  template, and anything given here beside a name is ignored. */
    templateId?: string;
    /** Put the service behind a Polaris login from its first deploy: the firewall's
     *  rule on the new service's own scope, naming who it admits and refuses. */
    login?: { loginAllowPrincipals: unknown[]; loginDenyPrincipals: unknown[] };
}): Promise<{ error?: string; deploymentId?: string; applicationId?: string; needs?: string[] }> {
    const user = await requirePermission("deploy.manage");
    const login = input.login === undefined ? null : createLoginSchema.safeParse(input.login);
    if (login && !login.success) return { error: await reply("service.loginInvalid") };
    let template: ReturnType<typeof serviceTemplate> = null;
    if (input.templateId !== undefined) {
        const id = serviceTemplateIdSchema.safeParse(input.templateId);
        if (!id.success) return { error: await reply("service.templateUnknown") };
        template = serviceTemplate(id.data);
        if (template)
            input = {
                ...input,
                sourceType: "image",
                imageRef: template.image,
                port: template.port
            };
    }
    const name = input.name?.trim() || template?.name;
    if (!name) return { error: await reply("service.nameRequired") };
    const isNixpacks = input.sourceType === "nixpacks";
    const isGit = input.sourceType === "dockerfile" || input.sourceType === "git" || isNixpacks;
    // The container port is stored only when the user pins it, so an image deploy
    // can otherwise default it to the image's own exposed port (see buildAppPlan) -
    // storing a guess here would suppress that detection.
    const port = Number.isInteger(input.port) ? Number(input.port) : undefined;
    // A folder to be uploaded next: built from source, detected, with nothing to
    // clone. Nothing is deployed until the upload arrives.
    const isUpload = input.sourceType === "upload";
    let sourceType = "image";
    let sourceConfig: Record<string, unknown>;
    if (isUpload) {
        sourceType = "nixpacks";
        sourceConfig = port !== undefined ? { port } : {};
    } else if (isGit) {
        const repoUrl = input.repoUrl?.trim();
        if (!repoUrl) return { error: await reply("service.repoRequired") };
        // "nixpacks" auto-builds from source (no Dockerfile); "dockerfile" uses one.
        sourceType = isNixpacks ? "nixpacks" : "dockerfile";
        sourceConfig = {
            repoUrl,
            branch: input.branch?.trim() || undefined,
            dockerfilePath: isNixpacks ? undefined : input.dockerfilePath?.trim() || "Dockerfile",
            // The service's own directory in a repository that holds several. Normalized
            // on the way in so what is stored is already confined to the build context.
            rootDirectory: normalizeRoot(input.rootDirectory),
            // Mark GitHub-sourced repos so the build authenticates its clone with the
            // connected token (private repos), transparently for public ones too.
            provider: input.provider === "github" ? "github" : undefined,
            ...(port !== undefined ? { port } : {})
        };
    } else {
        const imageRef = input.imageRef?.trim();
        if (!imageRef) return { error: await reply("service.imageRequired") };
        sourceConfig = template
            ? templateSetup.templateSource(template, template.id)
            : { imageRef, ...(port !== undefined ? { port } : {}) };
    }
    try {
        const access = await requireEnvironmentAccess(
            input.environmentId,
            user.id,
            "service.create"
        );
        // A template with a database creates one, which is a grant of its own.
        if (template?.database) {
            await requireEnvironmentAccess(input.environmentId, user.id, "databases.manage");
        }
        const owner = access.ownerId;
        // Asked before anything is created, so a refusal leaves nothing half-made: the
        // same checks the firewall makes for a rule on this project.
        if (login?.success) {
            try {
                await assertScopeOwner(user.id, "environment", input.environmentId);
            } catch {
                return { error: await reply("service.loginNotOwner") };
            }
            const sent = [...login.data.loginAllowPrincipals, ...login.data.loginDenyPrincipals];
            if (!(await principalsWithinReach(user, sent.map((grant) => grant.ref), new Set())))
                return { error: await reply("service.loginOutOfReach") };
        }
        // The clone goes out as the owner's account or the instance's App, so the
        // repository has to be one this person can see on GitHub themselves.
        if (isGit) {
            const refusal = await githubRepoChoiceRefusal(
                user,
                owner,
                sourceConfig.repoUrl as string
            );
            if (refusal) return { error: refusal };
        }
        // Resolve the chosen server: the local host by default, or a connected SSH
        // host adopted as a deploy target on first use.
        let target;
        if (input.serverId && input.serverId !== "local") {
            const host = (await listHosts(owner)).find((item) => item.id === input.serverId);
            if (!host) return { error: await reply("service.serverNotFound") };
            target = await getOrCreateHostTarget(host.id, owner, host.name);
        } else {
            target = await getOrCreateLocalTarget(owner);
        }
        // Git sources track their branch and auto-deploy on new commits by default,
        // Vercel-style (a poller picks them up even without a public webhook) -
        // unless the project has turned that default off in its flags.
        const flags = await getFlagsForEnvironment(input.environmentId);
        const branch = input.branch?.trim() || undefined;
        // What the repository's own deploy files set, read as the creator - only a
        // GitHub repository can be read before it is cloned.
        const github =
            isGit && input.provider === "github"
                ? parseGithubRepo(sourceConfig.repoUrl as string)
                : null;
        const setup =
            github && branch && input.useRepoConfig !== false
                ? await readGithubRepoSetup(
                      github.owner,
                      github.repo,
                      branch,
                      (sourceConfig.rootDirectory as string | undefined) ?? "",
                      await githubTokenForUser(user.id, github.owner)
                  ).catch(() => null)
                : null;
        const fromRepo = isGit
            ? importedCreate(setup?.imported ?? null, {
                  rootDirectory: input.rootDirectory,
                  dockerfilePath: input.dockerfilePath,
                  builder: isNixpacks ? "nixpacks" : "dockerfile"
              })
            : null;
        if (fromRepo?.rootDirectory) sourceConfig.rootDirectory = fromRepo.rootDirectory;
        if (fromRepo?.dockerfilePath) sourceConfig.dockerfilePath = fromRepo.dockerfilePath;
        const app = await deployService.createApplication(owner, {
            environmentId: input.environmentId,
            targetId: target.id,
            name,
            sourceType,
            sourceConfig,
            autoDeploy: flags.autoDeployNewServices && isGit && Boolean(branch),
            deployBranch: isGit ? (branch ?? null) : null,
            keepReleases: flags.keepReleasesByDefault,
            // Reached through the edge only, until somebody deliberately opens its port
            // on the machine's own address. Closed is the default a firewall should have.
            publishPort: false,
            safeHeaders: !template?.embedded,
            ...(fromRepo ? { buildConfig: fromRepo.buildConfig } : {}),
            // A service that keeps its previous deployments runs one copy of each.
            ...(fromRepo?.replicas && !flags.keepReleasesByDefault
                ? { replicas: fromRepo.replicas }
                : {})
        });
        const needs = await applyImportedAfterCreate(app.id, owner, setup?.imported ?? null);
        // Written before the first deploy and before any address, so the service is
        // never reachable without it; it covers whichever addresses it gets.
        if (login?.success) {
            try {
                await setWafLogin(user, "application", app.id, {
                    requireLogin: true,
                    ...login.data
                });
            } catch (error) {
                // Stopped here: no address and no deploy, so the service is not
                // reachable without the login it was asked to have.
                console.error(`[deploy] ${app.id}: the new service's login was not saved`, error);
                revalidatePath(DEPLOY_PATH);
                return { applicationId: app.id, error: await reply("service.loginNotSaved") };
            }
            await recordDeployAudit({
                actorId: user.id,
                action: "deploy.waf.set",
                targetType: "application",
                targetId: app.id
            });
        }
        await recordDeployAudit({
            actorId: user.id,
            action: "deploy.app.create",
            targetType: "application",
            targetId: app.id
        });
        // A template's volumes, variables, database and companion go on before the
        // first deploy reads them.
        const parts = template
            ? await templateSetup.addTemplateParts({
                  template,
                  service: {
                      id: app.id,
                      slug: app.slug,
                      environmentId: input.environmentId,
                      targetId: target.id
                  },
                  ownerId: owner,
                  keepReleases: flags.keepReleasesByDefault
              })
            : null;
        // Give it a free testing subdomain and kick off the first deploy right away,
        // like Railway/Dokploy. Auto-detect the server IP (Caddy's X-Server-Ip) so the
        // free sslip.io subdomain works with no setup even on a LAN.
        const requestHeaders = await headers();
        await ensurePublicIp(requestHeaders.get("x-server-ip") ?? requestHeaders.get("host"));
        const targetPort = Number.isInteger(input.port)
            ? Number(input.port)
            : isGit || isUpload
              ? 3000
              : 80;
        if (flags.autoSubdomain) {
            try {
                await deployService.addApplicationDomain(app.id, owner, { targetPort });
            } catch {
                // No public IP / free-subdomain base configured; the user can add a domain.
            }
        }
        let deploymentId: string | undefined;
        if (isUpload) {
            revalidatePath(DEPLOY_PATH);
            return { applicationId: app.id };
        }
        // A database to wait for, a companion to bring up first, or setup to run
        // once it serves: minutes of work, so it goes on after this answers and
        // reports on the service.
        if (template && parts && templateNeedsSetup(template)) {
            void templateSetup.firstTemplateDeploy({
                template,
                applicationId: app.id,
                parts,
                ownerId: owner,
                userId: user.id
            });
            revalidatePath(DEPLOY_PATH);
            return { applicationId: app.id };
        }
        try {
            deploymentId = await deployService.deployApplication(app.id, owner, user.id);
        } catch {
            // Surfaced on the app's next manual deploy; creation still succeeds.
        }
        revalidatePath(DEPLOY_PATH);
        return { deploymentId, applicationId: app.id, ...(needs.length > 0 ? { needs } : {}) };
    } catch (caught) {
        return {
            error: caught instanceof Error ? caught.message : await reply("service.createFailed")
        };
    }
}

export async function setAutoDeployAction(input: {
    applicationId: string;
    autoDeploy: boolean;
    deployBranch?: string;
    commitFilter?: string;
    watchPaths?: string;
    keepReleases?: boolean;
    waitForCi?: boolean;
}): Promise<{ error?: string }> {
    const user = await requirePermission("deploy.manage");
    try {
        const access = await requireApplicationAccess(
            input.applicationId,
            user.id,
            "service.configure"
        );
        await deployService.updateAutoDeploy(input.applicationId, access.ownerId, {
            autoDeploy: input.autoDeploy,
            deployBranch: input.deployBranch,
            commitFilter: input.commitFilter,
            watchPaths: input.watchPaths,
            keepReleases: input.keepReleases,
            ...(typeof input.waitForCi === "boolean" ? { waitForCi: input.waitForCi } : {})
        });
        revalidatePath(DEPLOY_PATH);
        return {};
    } catch (caught) {
        return {
            error: caught instanceof Error ? caught.message : await reply("service.settingsFailed")
        };
    }
}

/**
 * A variable written, removed or revealed, in the audit trail.
 *
 * The name and whether it is a secret, never the value - the trail is read by
 * administrators and by the organization's own history, and a secret copied
 * into it would be a secret stored in the clear in a table built to be read.
 */
async function recordVariableEvent(
    actorId: string,
    orgId: string | null,
    scope: EnvScope,
    scopeId: string,
    action: string,
    metadata: Record<string, unknown>
): Promise<void> {
    await recordDeployAudit({
        actorId,
        orgId: orgId ?? undefined,
        action,
        targetType: variableTargetType(scope),
        targetId: scopeId,
        metadata
    });
}

/** Env vars for a scope (application service or shared environment); secrets masked. */
export async function listEnvVarsAction(scope: EnvScope, scopeId: string): Promise<EnvVarView[]> {
    const user = await requirePermission("deploy.read");
    const parsed = variableScopeSchema.safeParse({ scope, scopeId });
    if (!parsed.success) throw new Error("Variables not found");
    const access = await requireVariableScopeAccess(
        parsed.data.scope,
        parsed.data.scopeId,
        user,
        "variables.read"
    );
    return listEnvVars(scope, scopeId, access.ownerId);
}

export async function revealEnvVarAction(
    id: string
): Promise<{ value?: string | null; error?: string }> {
    const user = await requirePermission("deploy.read");
    try {
        const scope = await envVarScope(id);
        if (!scope) return { error: await reply("variables.gone") };
        // A group's secret is shown only to who may edit the group.
        const access = await requireVariableScopeAccess(
            scope.scope,
            scope.scopeId,
            user,
            "variables.read",
            { reveal: true }
        );
        const value = await revealEnvVar(id, access.ownerId);
        // Written only once the value has actually been handed over: a reveal is
        // the one read in Deploy that puts a secret on somebody's screen, and the
        // question an incident asks first is who looked.
        await recordVariableEvent(
            user.id,
            access.orgId,
            scope.scope,
            scope.scopeId,
            "deploy.variable.reveal",
            {
                key: scope.key
            }
        );
        return { value };
    } catch (caught) {
        return {
            error: caught instanceof Error ? caught.message : await reply("variables.revealFailed")
        };
    }
}

/** An application's deployment history. */
export async function listDeploymentsAction(
    applicationId: string
): Promise<deployService.DeploymentSummary[]> {
    const user = await requirePermission("deploy.read");
    const access = await requireApplicationAccess(applicationId, user.id, "logs.read");
    return deployService.listDeployments(applicationId, access.ownerId);
}

/** What has happened to this service, releases aside. */
export async function serviceHistoryAction(
    applicationId: string
): Promise<activity.ActivityLine[]> {
    const user = await requirePermission("deploy.read");
    try {
        const access = await requireApplicationAccess(applicationId, user.id, "project.read");
        return await deployService.serviceHistory(applicationId, access.ownerId);
    } catch {
        return [];
    }
}

/** Run a one-click service's setup commands again, after they failed. Answers
 *  once they are started; how they went lands in the service's activity. */
export async function rerunServiceSetupAction(applicationId: string): Promise<{ error?: string }> {
    const user = await requirePermission("deploy.manage");
    const id = z.string().uuid().safeParse(applicationId);
    if (!id.success) return { error: await reply("service.gone") };
    try {
        const access = await requireApplicationAccess(id.data, user.id, "service.configure");
        await templateSetup.rerunTemplateSetup(id.data, access.ownerId);
        await recordDeployAudit({
            actorId: user.id,
            action: "deploy.app.setup",
            targetType: "application",
            targetId: id.data
        });
        return {};
    } catch (caught) {
        return {
            error: caught instanceof Error ? caught.message : await reply("service.setupFailed")
        };
    }
}

/** Whether the reader hears about this service, and changing that. */
export async function serviceFollowStateAction(
    applicationId: string
): Promise<{ following: boolean }> {
    const user = await requirePermission("deploy.read");
    try {
        const access = await requireApplicationAccess(applicationId, user.id, "project.read");
        return {
            following: await deployService.isFollowingService(
                applicationId,
                access.ownerId,
                user.id
            )
        };
    } catch {
        return { following: false };
    }
}

export async function setServiceFollowAction(input: {
    applicationId: string;
    following: boolean;
}): Promise<{ error?: string }> {
    const user = await requirePermission("deploy.manage");
    try {
        const access = await requireApplicationAccess(input.applicationId, user.id, "project.read");
        await deployService.setFollowingService(
            input.applicationId,
            access.ownerId,
            user.id,
            input.following
        );
        return {};
    } catch (caught) {
        return {
            error: caught instanceof Error ? caught.message : await reply("service.changeFailed")
        };
    }
}

/** The notes people have left on this service. */
export async function serviceCommentsAction(
    applicationId: string
): Promise<comments.CommentView[]> {
    const user = await requirePermission("deploy.read");
    try {
        const access = await requireApplicationAccess(applicationId, user.id, "project.read");
        return await deployService.serviceComments(applicationId, access.ownerId);
    } catch {
        return [];
    }
}

export async function postServiceCommentAction(input: {
    applicationId: string;
    body: string;
}): Promise<{ error?: string }> {
    const user = await requirePermission("deploy.manage");
    const parsed = subjectCommentSchema.safeParse({
        subjectId: input.applicationId,
        body: input.body
    });
    if (!parsed.success) return { error: await firstIssue(parsed.error, "notes.invalid") };
    try {
        const access = await requireApplicationAccess(
            parsed.data.subjectId,
            user.id,
            "project.read"
        );
        await deployService.postServiceComment(
            parsed.data.subjectId,
            access.ownerId,
            user.id,
            parsed.data.body
        );
        return {};
    } catch (caught) {
        return {
            error: caught instanceof Error ? caught.message : await reply("notes.postFailed")
        };
    }
}

export async function deleteServiceCommentAction(input: {
    applicationId: string;
    commentId: string;
}): Promise<{ error?: string }> {
    const user = await requirePermission("deploy.manage");
    try {
        const access = await requireApplicationAccess(input.applicationId, user.id, "project.read");
        await deployService.deleteServiceComment(
            input.applicationId,
            access.ownerId,
            user.id,
            input.commentId
        );
        return {};
    } catch (caught) {
        return {
            error: caught instanceof Error ? caught.message : await reply("notes.deleteFailed")
        };
    }
}

export async function deployApplicationAction(
    applicationId: string
): Promise<{ error?: string; deploymentId?: string }> {
    const user = await requirePermission("deploy.manage");
    try {
        // Backfill a free subdomain for apps that never got one (e.g. created before
        // a public IP was known), so redeploying is enough to make it reachable.
        const access = await requireApplicationAccess(applicationId, user.id, "deploy.run");
        const requestHeaders = await headers();
        await ensurePublicIp(requestHeaders.get("x-server-ip") ?? requestHeaders.get("host"));
        try {
            await deployService.ensureApplicationDomain(applicationId, access.ownerId);
        } catch {
            // No public IP / free-subdomain base; the app can still deploy without one.
        }
        const deploymentId = await deployService.deployApplication(
            applicationId,
            access.ownerId,
            user.id
        );
        // The audit entry is the deploy's own; only the service's history is ours.
        await activity.record({
            subjectType: "app",
            subjectId: applicationId,
            userId: user.id,
            action: "deployed"
        });
        revalidatePath(DEPLOY_PATH);
        return { deploymentId };
    } catch (caught) {
        return {
            error: caught instanceof Error ? caught.message : await reply("deployment.startFailed")
        };
    }
}

/** Stop a deploy that is still queued or building. Also the way out of one whose
 *  runner died with an earlier process - see `cancelDeployment`. */
export async function cancelDeploymentAction(deploymentId: string): Promise<{ error?: string }> {
    const user = await requirePermission("deploy.manage");
    try {
        const access = await requireDeploymentAccess(deploymentId, user.id, "deploy.run");
        await deployService.cancelDeployment(deploymentId, access.ownerId);
        await recordDeployAudit({
            actorId: user.id,
            action: "deploy.app.cancel",
            targetType: "deployment",
            targetId: deploymentId
        });
        revalidatePath(DEPLOY_PATH);
        return {};
    } catch (caught) {
        return {
            error: caught instanceof Error ? caught.message : await reply("deployment.stopFailed")
        };
    }
}

/** Put an earlier release back live from its kept image - see
 *  `rollbackToDeployment`. The same capability a deploy needs, because it is
 *  one: a different version goes in front of the same traffic. */
export async function rollbackDeploymentAction(
    deploymentId: string
): Promise<{ error?: string; deploymentId?: string }> {
    const user = await requirePermission("deploy.manage");
    try {
        const access = await requireDeploymentAccess(deploymentId, user.id, "deploy.run");
        const started = await deployService.rollbackToDeployment(
            deploymentId,
            access.ownerId,
            user.id
        );
        await recordServiceEvent(
            user.id,
            started.applicationId,
            "deploy.app.rollback",
            "rolled back",
            { to: started.commitSha?.slice(0, 7) ?? deploymentId }
        );
        revalidatePath(DEPLOY_PATH);
        return { deploymentId: started.deploymentId };
    } catch (caught) {
        return {
            error:
                caught instanceof Error ? caught.message : await reply("deployment.rollbackFailed")
        };
    }
}

/**
 * Deploy again a release the vulnerability check refused, letting this one
 * through - see `deployAnyway`. Asks what a redeploy asks, because it is one,
 * and records who let it through on the new deployment and in the audit trail.
 */
export async function deployAnywayAction(
    deploymentId: unknown
): Promise<{ error?: string; deploymentId?: string }> {
    const user = await requirePermission("deploy.manage");
    const id = z.string().uuid().safeParse(deploymentId);
    if (!id.success) return { error: await reply("deployment.overrideFailed") };
    try {
        const access = await requireDeploymentAccess(id.data, user.id, "deploy.run");
        const started = await deployService.deployAnyway(id.data, access.ownerId, user.id);
        await recordServiceEvent(
            user.id,
            started.applicationId,
            "deploy.app.securityOverride",
            "deployed"
        );
        revalidatePath(DEPLOY_PATH);
        return { deploymentId: started.deploymentId };
    } catch (caught) {
        return {
            error:
                caught instanceof Error ? caught.message : await reply("deployment.overrideFailed")
        };
    }
}

/** Keep a release's image past the rollback window, or give it back to it. */
export async function pinDeploymentAction(
    deploymentId: string,
    pinned: boolean
): Promise<{ error?: string }> {
    const user = await requirePermission("deploy.manage");
    try {
        const access = await requireDeploymentAccess(deploymentId, user.id, "deploy.run");
        await deployService.setDeploymentPinned(deploymentId, access.ownerId, pinned);
        await recordDeployAudit({
            actorId: user.id,
            action: pinned ? "deploy.app.pin" : "deploy.app.unpin",
            targetType: "deployment",
            targetId: deploymentId
        });
        revalidatePath(DEPLOY_PATH);
        return {};
    } catch (caught) {
        return {
            error:
                caught instanceof Error ? caught.message : await reply("deployment.releaseFailed")
        };
    }
}

/** Send a share of a service's traffic to one of its kept releases, or stop. The
 *  capability a deploy needs, because a version goes in front of real traffic. */
export async function setDeploymentTrafficAction(
    deploymentId: string,
    percent: number | null
): Promise<{ error?: string }> {
    const user = await requirePermission("deploy.manage");
    if (percent !== null && (!Number.isInteger(percent) || percent < 1 || percent > 50)) {
        return { error: await reply("deployment.trafficRange") };
    }
    try {
        const access = await requireDeploymentAccess(deploymentId, user.id, "deploy.run");
        await deployService.setDeploymentCanary(deploymentId, access.ownerId, percent);
        await recordDeployAudit({
            actorId: user.id,
            action: percent === null ? "deploy.app.canary.stop" : "deploy.app.canary",
            targetType: "deployment",
            targetId: deploymentId,
            metadata: { percent }
        });
        revalidatePath(DEPLOY_PATH);
        return {};
    } catch (caught) {
        return {
            error:
                caught instanceof Error ? caught.message : await reply("deployment.trafficFailed")
        };
    }
}

export async function setAppPortAction(
    applicationId: string,
    port: number
): Promise<{ error?: string }> {
    const user = await requirePermission("deploy.manage");
    try {
        const access = await requireApplicationAccess(applicationId, user.id, "service.configure");
        await deployService.setApplicationPort(applicationId, access.ownerId, port);
        await activity.record({
            subjectType: "app",
            subjectId: applicationId,
            userId: user.id,
            action: "port",
            toValue: String(port)
        });
        revalidatePath(DEPLOY_PATH);
        return {};
    } catch (caught) {
        return {
            error: caught instanceof Error ? caught.message : await reply("service.portFailed")
        };
    }
}

export async function setAppSourcePathsAction(input: {
    applicationId: string;
    rootDirectory?: string;
    dockerfilePath?: string;
    installCommand?: string;
    buildCommand?: string;
    startCommand?: string;
    runtimeVersion?: string;
    outputDirectory?: string;
}): Promise<{ error?: string }> {
    const user = await requirePermission("deploy.manage");
    // Blank clears it; anything else has to be a version an image can be named by.
    const runtimeVersion = input.runtimeVersion?.trim()
        ? runtimeVersionSchema.safeParse(input.runtimeVersion)
        : null;
    if (runtimeVersion && !runtimeVersion.success) {
        return { error: await firstIssue(runtimeVersion.error, "service.runtimeCheck") };
    }
    try {
        const access = await requireApplicationAccess(
            input.applicationId,
            user.id,
            "service.configure"
        );
        await deployService.setApplicationSourcePaths(input.applicationId, access.ownerId, {
            rootDirectory: input.rootDirectory,
            dockerfilePath: input.dockerfilePath,
            installCommand: input.installCommand,
            buildCommand: input.buildCommand,
            startCommand: input.startCommand,
            ...(input.runtimeVersion !== undefined
                ? { runtimeVersion: runtimeVersion?.data ?? "" }
                : {}),
            ...(input.outputDirectory !== undefined
                ? { outputDirectory: input.outputDirectory }
                : {})
        });
        revalidatePath(DEPLOY_PATH);
        return {};
    } catch (caught) {
        return {
            error: caught instanceof Error ? caught.message : await reply("service.pathsFailed")
        };
    }
}

export async function setAppServerAction(
    applicationId: string,
    serverId: string
): Promise<{ error?: string }> {
    const user = await requirePermission("deploy.manage");
    try {
        const access = await requireApplicationAccess(applicationId, user.id, "service.configure");
        await deployService.setApplicationServer(applicationId, access.ownerId, serverId);
        await recordDeployAudit({
            actorId: user.id,
            action: "deploy.app.move",
            targetType: "application",
            targetId: applicationId,
            metadata: { serverId }
        });
        revalidatePath(DEPLOY_PATH);
        return {};
    } catch (caught) {
        return {
            error: caught instanceof Error ? caught.message : await reply("service.serverFailed")
        };
    }
}

export async function restartApplicationAction(applicationId: string): Promise<{ error?: string }> {
    const user = await requirePermission("deploy.manage");
    try {
        const access = await requireApplicationAccess(applicationId, user.id, "deploy.run");
        await deployService.restartApplication(applicationId, access.ownerId);
        await recordServiceEvent(user.id, applicationId, "deploy.app.restart", "restarted");
        revalidatePath(DEPLOY_PATH);
        return {};
    } catch (caught) {
        return {
            error:
                caught instanceof Error ? caught.message : await reply("deployment.restartFailed")
        };
    }
}

export async function setApplicationRunningAction(
    applicationId: string,
    running: boolean
): Promise<{ error?: string }> {
    const user = await requirePermission("deploy.manage");
    try {
        const access = await requireApplicationAccess(applicationId, user.id, "deploy.run");
        await deployService.setApplicationRunning(applicationId, access.ownerId, running, user.id);
        await recordServiceEvent(
            user.id,
            applicationId,
            running ? "deploy.app.start" : "deploy.app.stop",
            running ? "started" : "stopped"
        );
        revalidatePath(DEPLOY_PATH);
        return {};
    } catch (caught) {
        return {
            error: caught instanceof Error ? caught.message : await reply("deployment.updateFailed")
        };
    }
}

export async function removeApplicationDeploymentAction(
    applicationId: string
): Promise<{ error?: string }> {
    const user = await requirePermission("deploy.manage");
    try {
        const access = await requireApplicationAccess(applicationId, user.id, "deploy.run");
        await deployService.removeApplicationDeployment(applicationId, access.ownerId);
        await recordServiceEvent(user.id, applicationId, "deploy.app.remove", "torn down");
        revalidatePath(DEPLOY_PATH);
        return {};
    } catch (caught) {
        return {
            error: caught instanceof Error ? caught.message : await reply("deployment.removeFailed")
        };
    }
}

export async function deleteApplicationAction(applicationId: string): Promise<{ error?: string }> {
    const user = await requirePermission("deploy.manage");
    try {
        const access = await requireApplicationAccess(applicationId, user.id, "service.delete");
        await recycleBin.binApplication(applicationId, access.ownerId, user.id);
        await recordDeployAudit({
            actorId: user.id,
            orgId: access.orgId ?? undefined,
            action: "deploy.app.delete",
            targetType: "application",
            targetId: applicationId
        });
        // The audit row stays - it is the record that somebody deleted this - but
        // the feed and the notes were about a service that no longer exists, so
        // they go with it. Neither cascades; both live in a table shared by every
        // app and have no foreign key to follow.
        await activity.forget("app", applicationId);
        await comments.forget("app", applicationId);
        await follow.forget("app", applicationId);
        revalidatePath(DEPLOY_PATH);
        return {};
    } catch (caught) {
        return {
            error: caught instanceof Error ? caught.message : await reply("service.deleteFailed")
        };
    }
}

export async function duplicateApplicationAction(
    applicationId: string
): Promise<{ error?: string; id?: string }> {
    const user = await requirePermission("deploy.manage");
    try {
        const access = await requireApplicationAccess(applicationId, user.id, "service.create");
        const id = await deployService.duplicateApplication(applicationId, access.ownerId);
        await recordServiceEvent(user.id, applicationId, "deploy.app.duplicate", "duplicated");
        revalidatePath(DEPLOY_PATH);
        return { id };
    } catch (caught) {
        return {
            error: caught instanceof Error ? caught.message : await reply("service.duplicateFailed")
        };
    }
}

export async function addDomainAction(input: {
    applicationId: string;
    hostname?: string;
    targetPort: number;
    cert?: "internal" | "le" | "none";
    zoneLabel?: string;
    random?: boolean;
    subdomain?: string;
}): Promise<{ error?: string; hostname?: string; dns?: HostnameDnsResult }> {
    const user = await requirePermission("deploy.manage");
    const port = Number(input.targetPort);
    if (!Number.isInteger(port) || port < 1 || port > 65535)
        return { error: await reply("domains.portRequired") };
    const requestHeaders = await headers();
    await ensurePublicIp(requestHeaders.get("x-server-ip") ?? requestHeaders.get("host"));
    try {
        const access = await requireApplicationAccess(
            input.applicationId,
            user.id,
            "domains.manage"
        );
        const hostname = await deployService.addApplicationDomain(
            input.applicationId,
            access.ownerId,
            {
                hostname: input.hostname,
                targetPort: port,
                cert: input.cert,
                zoneLabel: input.zoneLabel,
                random: input.random,
                subdomain: input.subdomain
            }
        );
        await recordDeployAudit({
            actorId: user.id,
            action: "deploy.domain.add",
            targetType: "application",
            targetId: input.applicationId
        });
        revalidatePath(DEPLOY_PATH);
        // A zone name rides its wildcard, and a LAN or proxied name is not Polaris's
        // to point. The two that need a record of their own are a hostname the
        // operator typed and a name minted straight on the base domain. Best-effort,
        // and reported rather than thrown - the domain is added either way, and
        // missing DNS only delays the certificate.
        const needsRecord = Boolean(input.hostname) || isBaseZoneKey(input.zoneLabel);
        const dns =
            needsRecord && (input.cert ?? "le") === "le"
                ? await provisionHostnameDns(hostname)
                : undefined;
        return { hostname, dns };
    } catch (caught) {
        return {
            error: caught instanceof Error ? caught.message : await reply("domains.addFailed")
        };
    }
}

/**
 * The "Free subdomain (auto)" flow, made always-reachable: create the auto domain
 * (a `<app>.plr.local` LAN name on a NATed box, or a public sslip.io name on a
 * reachable one), and when the box is behind NAT also bring up a free Cloudflare
 * quick tunnel so there is a working public URL - until the operator connects a
 * Cloudflare account or a custom domain for a stable one. The tunnel is best-effort:
 * the domain is still created if it cannot start.
 */
export async function autoExposeAction(input: {
    applicationId: string;
    targetPort: number;
}): Promise<{
    error?: string;
    hostname?: string;
    lanOnly?: boolean;
    tunnelUrl?: string | null;
    tunnelError?: string;
}> {
    const user = await requirePermission("deploy.manage");
    const port = Number(input.targetPort);
    if (!Number.isInteger(port) || port < 1 || port > 65535)
        return { error: await reply("domains.portRequired") };
    const requestHeaders = await headers();
    await ensurePublicIp(requestHeaders.get("x-server-ip") ?? requestHeaders.get("host"));
    try {
        const access = await requireApplicationAccess(
            input.applicationId,
            user.id,
            "domains.manage"
        );
        const hostname = await deployService.addApplicationDomain(
            input.applicationId,
            access.ownerId,
            { targetPort: port }
        );
        await recordDeployAudit({
            actorId: user.id,
            action: "deploy.domain.add",
            targetType: "application",
            targetId: input.applicationId
        });
        const status = await getNetworkStatus();
        if (status.autoSubdomainsPublic) {
            revalidatePath(DEPLOY_PATH);
            return { hostname, lanOnly: false };
        }
        // Behind NAT: the LAN name only resolves on the local network, so start a free
        // Cloudflare quick tunnel for public reachability.
        try {
            const tunnel = await startQuickTunnel(input.applicationId, access.ownerId);
            revalidatePath(DEPLOY_PATH);
            return { hostname, lanOnly: true, tunnelUrl: tunnel.url };
        } catch (caught) {
            revalidatePath(DEPLOY_PATH);
            return {
                hostname,
                lanOnly: true,
                tunnelError:
                    caught instanceof Error ? caught.message : await reply("tunnels.publicFailed")
            };
        }
    } catch (caught) {
        return {
            error: caught instanceof Error ? caught.message : await reply("domains.subdomainFailed")
        };
    }
}

/** The configured DuckDNS subdomain, so the domain form can ask for only the label
 *  (the `.<sub>.duckdns.org` base is already known) instead of a full hostname. */
/** The wildcard LAN domain this box's mDNS responder answers for deployed apps. */
export async function localAppDomainAction(): Promise<{ appDomain: string }> {
    await requirePermission("deploy.manage");
    const { getLocalName } = await import("@/lib/local-name");
    return { appDomain: (await getLocalName()).appDomain };
}

export async function duckdnsSubdomainAction(): Promise<{ subdomain: string | null }> {
    await requirePermission("deploy.manage");
    const config = await getDomainConfig();
    return { subdomain: config.duckdnsSubdomain || null };
}

/**
 * What the exposure picker offers: the deploy zones a service can get a hostname in -
 * empty when no domain is configured, so the form falls back to the free-subdomain
 * path - plus the base domain on its own. The base domain comes back even when no zone
 * is proven, because it is what the custom-domain field suggests a name on, and that
 * path writes the record for the exact hostname rather than riding a wildcard.
 */
export async function deployZonesAction(): Promise<{
    baseDomain: string;
    zones: DeployZoneOption[];
    /** Where adding another domain happens, for the shelf that is open. */
    manageHref: string;
}> {
    const user = await requirePermission("deploy.manage");
    // The shelf that is open decides whose brought domains are offered: an
    // organization's names belong to its projects, and somebody's own names must
    // not be on the list while they are deploying for a client.
    const scope = await resolveScope(user.id);
    const owner: DomainOwner = scope.org
        ? { kind: "org", id: scope.org.id }
        : { kind: "user", id: user.id };
    const [config, zones] = await Promise.all([getDomainZones(), listDeployZones(owner)]);
    return {
        baseDomain: config.baseDomain,
        zones,
        manageHref: scope.org
            ? `/account/organizations/${scope.org.slug}/domains`
            : "/account/domains"
    };
}

const zoneSubdomainSchema = z.object({
    applicationId: z.string().uuid(),
    zoneLabel: z.string().max(63).optional(),
    subdomain: z.string().max(120).optional()
});

/**
 * The subdomain a zone hostname would take, and whether it is still free. Called as
 * the operator types, so it answers with what to show rather than throwing: an
 * unusable name and a taken one are both a normal state of the field. A zone that
 * cannot mint at all reports the reason, which is what the picker already handles.
 */
export async function zoneSubdomainAction(input: {
    applicationId: string;
    zoneLabel?: string;
    subdomain?: string;
}): Promise<{
    subdomain: string;
    hostname: string;
    available: boolean;
    invalid?: boolean;
    error?: string;
}> {
    const user = await requirePermission("deploy.manage");
    const parsed = zoneSubdomainSchema.safeParse(input);
    if (!parsed.success)
        return {
            subdomain: "",
            hostname: "",
            available: false,
            error: await reply("common.invalidRequest")
        };
    try {
        const access = await requireApplicationAccess(
            parsed.data.applicationId,
            user.id,
            "domains.manage"
        );
        const result = await deployService.checkZoneSubdomain(
            parsed.data.applicationId,
            access.ownerId,
            {
                zoneLabel: parsed.data.zoneLabel,
                subdomain: parsed.data.subdomain
            }
        );
        if (typeof result === "string") {
            return { subdomain: "", hostname: "", available: false, error: result };
        }
        return result;
    } catch {
        return {
            subdomain: "",
            hostname: "",
            available: false,
            error: await reply("domains.subdomainCheckFailed")
        };
    }
}

/**
 * Put an operator's own certificate on a domain, or clear it with a null.
 *
 * Refuses one that would not be served - wrong name, expired, key that does not match
 * - rather than storing it and silently falling back to the managed certificate, which
 * would leave the panel claiming a certificate is in use that is not.
 */
export async function setDomainCertificateAction(
    domainId: string,
    input: { certPem: string; keyPem: string } | null
): Promise<{ error?: string; warning?: string }> {
    const user = await requirePermission("deploy.manage");
    try {
        const access = await requireDomainAccess(domainId, user.id, "domains.manage");
        const result = await setDomainCertificate(domainId, access.ownerId, input);
        if (result.error) return result;
        await recordDeployAudit({
            actorId: user.id,
            action: input ? "deploy.domain.cert.set" : "deploy.domain.cert.clear",
            targetType: "domain",
            targetId: domainId
        });
        revalidatePath(DEPLOY_PATH);
        return result;
    } catch (caught) {
        return {
            error:
                caught instanceof Error ? caught.message : await reply("domains.certificateFailed")
        };
    }
}

/** The current probe result for a service's domains, so the panel can settle its own
 *  status dots rather than leaving them gray until the page is reloaded. */
export async function domainHealthAction(applicationId: string): Promise<
    {
        id: string;
        healthStatus: string | null;
        healthCode: number | null;
        healthDetail: string | null;
    }[]
> {
    const user = await requirePermission("deploy.read");
    const access = await requireApplicationAccess(applicationId, user.id, "project.read");
    return deployService.applicationDomainHealth(applicationId, access.ownerId);
}

export async function removeDomainAction(domainId: string): Promise<void> {
    const user = await requirePermission("deploy.manage");
    const access = await requireDomainAccess(domainId, user.id, "domains.manage");
    await deployService.removeApplicationDomain(domainId, access.ownerId);
    revalidatePath(DEPLOY_PATH);
}

/** Make an address private - only people signed in to Polaris and allowed in reach
 *  it - or public again with `access: null`. */
export async function setDomainPrivateAction(
    input: z.input<typeof domainPrivateInputSchema>
): Promise<{ error?: string; unpublished?: true }> {
    const parsed = domainPrivateInputSchema.safeParse(input);
    if (!parsed.success) return { error: await firstIssue(parsed.error, "domains.updateFailed") };
    const user = await requirePermission("deploy.manage");
    try {
        const access = await requireDomainAccess(parsed.data.domainId, user.id, "domains.manage");
        const { published } = await deployService.setApplicationDomainPrivate(
            parsed.data.domainId,
            access.ownerId,
            parsed.data.access
        );
        await recordDeployAudit({
            actorId: user.id,
            action: parsed.data.access ? "deploy.domain.private.on" : "deploy.domain.private.off",
            targetType: "domain",
            targetId: parsed.data.domainId
        });
        revalidatePath(DEPLOY_PATH);
        return published ? {} : { unpublished: true };
    } catch (caught) {
        return {
            error: caught instanceof Error ? caught.message : await reply("domains.updateFailed")
        };
    }
}

/** Turn a domain on or off without deleting it (drops or restores its route). */
export async function setDomainEnabledAction(
    domainId: string,
    enabled: boolean
): Promise<{ error?: string }> {
    const user = await requirePermission("deploy.manage");
    try {
        const access = await requireDomainAccess(domainId, user.id, "domains.manage");
        await deployService.setApplicationDomainEnabled(domainId, access.ownerId, enabled);
        await recordDeployAudit({
            actorId: user.id,
            action: "deploy.domain.toggle",
            targetType: "domain",
            targetId: domainId
        });
        revalidatePath(DEPLOY_PATH);
        return {};
    } catch (caught) {
        return {
            error: caught instanceof Error ? caught.message : await reply("domains.updateFailed")
        };
    }
}

/**
 * Choose who answers this service's addresses.
 *
 * Set for every domain of the service at once, because it is one decision about
 * one service: its addresses all resolve to the same place or they are a puzzle.
 * The reverse is possible in the database and deliberately not offered here.
 *
 * The same capability as enabling a domain - it is the same kind of change, made
 * from the same panel, and it decides where traffic for that name lands.
 */
export async function setServedByAction(
    applicationId: string,
    servedBy: "server" | "polaris"
): Promise<{ error?: string }> {
    const user = await requirePermission("deploy.manage");
    if (servedBy !== "server" && servedBy !== "polaris")
        return { error: await reply("common.unknownChoice") };
    try {
        const access = await requireApplicationAccess(applicationId, user.id, "domains.manage");
        await deployService.setApplicationServedBy(applicationId, access.ownerId, servedBy);
        await recordDeployAudit({
            actorId: user.id,
            action: "deploy.domain.servedBy",
            targetType: "application",
            targetId: applicationId,
            metadata: { servedBy }
        });
        revalidatePath(DEPLOY_PATH);
        return {};
    } catch (caught) {
        return {
            error: caught instanceof Error ? caught.message : await reply("domains.updateFailed")
        };
    }
}

/**
 * A service's edge settings, plus whether this machine's edge guard can enforce the
 * browser challenge - a guard older than the setting reads it and ignores it, and the
 * screen says so instead of letting somebody believe a service is protected.
 */
export async function edgeSettingsAction(
    applicationId: string
): Promise<
    { error: string } | (deployService.EdgeSettingsView & { guardChallenge: boolean | null })
> {
    const user = await requirePermission("deploy.manage");
    try {
        const access = await requireApplicationAccess(applicationId, user.id, "project.read");
        const view = await deployService.getApplicationEdgeSettings(applicationId, access.ownerId);
        // Only this machine's guard can be asked; a remote server's is reached over SSH
        // and is updated with the rest of that server's edge.
        return { ...view, guardChallenge: view.local ? await guardSupportsChallenge() : null };
    } catch (caught) {
        return {
            error: caught instanceof Error ? caught.message : await reply("edge.readFailed")
        };
    }
}

/** Save what the edge does in front of a service. Validated whole, and in force on
 *  every edge serving it as soon as it is saved. */
export async function saveEdgeSettingsAction(
    applicationId: string,
    input: unknown
): Promise<{ error?: string }> {
    const user = await requirePermission("deploy.manage");
    const parsed = appEdgeConfigSchema.safeParse(input);
    if (!parsed.success) {
        return { error: await firstIssue(parsed.error, "edge.invalid") };
    }
    try {
        const access = await requireApplicationAccess(applicationId, user.id, "domains.manage");
        await deployService.setApplicationEdgeConfig(applicationId, access.ownerId, parsed.data);
        await recordDeployAudit({
            actorId: user.id,
            action: "deploy.edge.update",
            targetType: "application",
            targetId: applicationId,
            metadata: {
                rateLimits: parsed.data.rateLimits.length,
                concurrency: parsed.data.concurrency,
                challenge: parsed.data.challenge,
                headers: parsed.data.headers.preset,
                redirects: parsed.data.redirects.length,
                rewrites: parsed.data.rewrites.length
            }
        });
        revalidatePath(DEPLOY_PATH);
        return {};
    } catch (caught) {
        return {
            error: caught instanceof Error ? caught.message : await reply("edge.saveFailed")
        };
    }
}

/** Open or close a service's port on the host's own address. Redeploys a deployed
 *  service, since the port only opens or closes when its container is recreated. */
export async function setPublishPortAction(
    applicationId: string,
    publish: boolean
): Promise<{ error?: string; redeployed?: boolean }> {
    const user = await requirePermission("deploy.manage");
    if (typeof publish !== "boolean") return { error: await reply("common.unknownChoice") };
    try {
        const access = await requireApplicationAccess(applicationId, user.id, "service.configure");
        const outcome = await deployService.setApplicationPublishPort(
            applicationId,
            access.ownerId,
            publish,
            user.id
        );
        await recordDeployAudit({
            actorId: user.id,
            action: "deploy.app.publishPort",
            targetType: "application",
            targetId: applicationId,
            metadata: { publish }
        });
        revalidatePath(DEPLOY_PATH);
        return { redeployed: outcome.redeployed };
    } catch (caught) {
        return {
            error: caught instanceof Error ? caught.message : await reply("domains.portFailed")
        };
    }
}

/** Current public URL / state of an app's Cloudflare Quick Tunnel (no account). */
export async function quickTunnelStatusAction(applicationId: string): Promise<QuickTunnelStatus> {
    const user = await requirePermission("deploy.manage");
    try {
        const access = await requireApplicationAccess(applicationId, user.id, "project.read");
        return await getQuickTunnelStatus(applicationId, access.ownerId);
    } catch {
        return { running: false, url: null, reachable: false };
    }
}

/** Start (or refresh) an app's Cloudflare Quick Tunnel and return its public URL. */
export async function startQuickTunnelAction(
    applicationId: string
): Promise<{ error?: string; url?: string | null }> {
    const user = await requirePermission("deploy.manage");
    try {
        const access = await requireApplicationAccess(applicationId, user.id, "domains.manage");
        const status = await startQuickTunnel(applicationId, access.ownerId);
        await recordDeployAudit({
            actorId: user.id,
            action: "deploy.tunnel.start",
            targetType: "application",
            targetId: applicationId
        });
        return { url: status.url };
    } catch (caught) {
        return {
            error: caught instanceof Error ? caught.message : await reply("tunnels.startFailed")
        };
    }
}

/** Stop an app's Cloudflare Quick Tunnel. */
export async function stopQuickTunnelAction(applicationId: string): Promise<{ error?: string }> {
    const user = await requirePermission("deploy.manage");
    try {
        const access = await requireApplicationAccess(applicationId, user.id, "domains.manage");
        await stopQuickTunnel(applicationId, access.ownerId);
        await recordDeployAudit({
            actorId: user.id,
            action: "deploy.tunnel.stop",
            targetType: "application",
            targetId: applicationId
        });
        return {};
    } catch (caught) {
        return {
            error: caught instanceof Error ? caught.message : await reply("tunnels.stopFailed")
        };
    }
}

export async function ngrokTunnelStatusAction(applicationId: string): Promise<NgrokTunnelStatus> {
    const user = await requirePermission("deploy.manage");
    try {
        const access = await requireApplicationAccess(applicationId, user.id, "project.read");
        return await getNgrokTunnelStatus(applicationId, access.ownerId);
    } catch {
        return { running: false, url: null, configured: false };
    }
}

/** Start (or refresh) an app's ngrok tunnel and return its public URL. */
export async function startNgrokTunnelAction(
    applicationId: string
): Promise<{ error?: string; url?: string | null }> {
    const user = await requirePermission("deploy.manage");
    try {
        const access = await requireApplicationAccess(applicationId, user.id, "domains.manage");
        const status = await startNgrokTunnel(applicationId, access.ownerId);
        await recordDeployAudit({
            actorId: user.id,
            action: "deploy.tunnel.start",
            targetType: "application",
            targetId: applicationId
        });
        return { url: status.url };
    } catch (caught) {
        return {
            error: caught instanceof Error ? caught.message : await reply("tunnels.startFailed")
        };
    }
}

/** Stop an app's ngrok tunnel. */
export async function stopNgrokTunnelAction(applicationId: string): Promise<{ error?: string }> {
    const user = await requirePermission("deploy.manage");
    try {
        const access = await requireApplicationAccess(applicationId, user.id, "domains.manage");
        await stopNgrokTunnel(applicationId, access.ownerId);
        await recordDeployAudit({
            actorId: user.id,
            action: "deploy.tunnel.stop",
            targetType: "application",
            targetId: applicationId
        });
        return {};
    } catch (caught) {
        return {
            error: caught instanceof Error ? caught.message : await reply("tunnels.stopFailed")
        };
    }
}

/** State of an app's Cloudflare named tunnel (stable custom hostname). */
export async function namedTunnelStatusAction(applicationId: string): Promise<NamedTunnelStatus> {
    const user = await requirePermission("deploy.manage");
    try {
        const access = await requireApplicationAccess(applicationId, user.id, "project.read");
        return await getNamedTunnelStatus(applicationId, access.ownerId);
    } catch {
        return { running: false, hostname: null, configured: false, managed: false, enabled: true };
    }
}

/** Enable or disable an app's named tunnel while keeping its hostname reserved. */
export async function setNamedTunnelEnabledAction(input: {
    applicationId: string;
    enabled: boolean;
}): Promise<{ error?: string }> {
    const user = await requirePermission("deploy.manage");
    try {
        const access = await requireApplicationAccess(
            input.applicationId,
            user.id,
            "domains.manage"
        );
        await setNamedTunnelEnabled(input.applicationId, access.ownerId, input.enabled);
        await recordDeployAudit({
            actorId: user.id,
            action: input.enabled ? "deploy.named-tunnel.start" : "deploy.named-tunnel.stop",
            targetType: "application",
            targetId: input.applicationId
        });
        return {};
    } catch (caught) {
        return {
            error: caught instanceof Error ? caught.message : await reply("tunnels.updateFailed")
        };
    }
}

/** Whether a Cloudflare API token is connected, so the panel can offer the automatic
 *  (pick-a-hostname) path instead of the manual connector-token flow. */
export async function cloudflareAccountStatusAction(): Promise<CloudflareAccountStatus> {
    await requirePermission("deploy.manage");
    try {
        return await getCloudflareAccountStatus();
    } catch {
        return {
            connected: false,
            dnsReady: false,
            slots: { dns: false, tunnel: false },
            accountId: null,
            accountName: null
        };
    }
}

/** Automatically create the tunnel + DNS for a hostname using the connected Cloudflare
 *  token; the operator only supplies the hostname. */
export async function provisionNamedTunnelAction(input: {
    applicationId: string;
    hostname: string;
}): Promise<{ error?: string; hostname?: string | null }> {
    const user = await requirePermission("deploy.manage");
    try {
        const access = await requireApplicationAccess(
            input.applicationId,
            user.id,
            "domains.manage"
        );
        const status = await provisionNamedTunnel(input.applicationId, access.ownerId, {
            hostname: input.hostname
        });
        await recordDeployAudit({
            actorId: user.id,
            action: "deploy.named-tunnel.provision",
            targetType: "application",
            targetId: input.applicationId
        });
        return { hostname: status.hostname };
    } catch (caught) {
        return {
            error: caught instanceof Error ? caught.message : await reply("tunnels.setupFailed")
        };
    }
}

/** Save the connector token + hostname and start the named-tunnel sidecar. */
/** Whether the tunnel a pasted connector token runs is already connected from
 *  another machine, asked before starting it here. Null when it cannot be told. */
export async function namedTunnelElsewhereAction(input: {
    applicationId: string;
    token: string;
}): Promise<TunnelConnectedElsewhere | null> {
    const user = await requirePermission("deploy.manage");
    const parsed = z
        .object({ applicationId: z.string().min(1).max(200), token: z.string().trim().min(1).max(4096) })
        .safeParse(input);
    if (!parsed.success) return null;
    try {
        const access = await requireApplicationAccess(
            parsed.data.applicationId,
            user.id,
            "domains.manage"
        );
        return await namedTunnelConnectedElsewhere(
            parsed.data.applicationId,
            access.ownerId,
            parsed.data.token
        );
    } catch {
        return null;
    }
}

export async function startNamedTunnelAction(input: {
    applicationId: string;
    token: string;
    hostname: string;
}): Promise<{ error?: string; hostname?: string | null }> {
    const user = await requirePermission("deploy.manage");
    try {
        const access = await requireApplicationAccess(
            input.applicationId,
            user.id,
            "domains.manage"
        );
        const status = await startNamedTunnel(input.applicationId, access.ownerId, {
            token: input.token,
            hostname: input.hostname
        });
        await recordDeployAudit({
            actorId: user.id,
            action: "deploy.named-tunnel.start",
            targetType: "application",
            targetId: input.applicationId
        });
        return { hostname: status.hostname };
    } catch (caught) {
        return {
            error: caught instanceof Error ? caught.message : await reply("tunnels.startFailed")
        };
    }
}

/** Stop an app's named tunnel and forget its token. */
export async function stopNamedTunnelAction(applicationId: string): Promise<{ error?: string }> {
    const user = await requirePermission("deploy.manage");
    try {
        const access = await requireApplicationAccess(applicationId, user.id, "domains.manage");
        await stopNamedTunnel(applicationId, access.ownerId);
        await recordDeployAudit({
            actorId: user.id,
            action: "deploy.named-tunnel.stop",
            targetType: "application",
            targetId: applicationId
        });
        return {};
    } catch (caught) {
        return {
            error: caught instanceof Error ? caught.message : await reply("tunnels.stopFailed")
        };
    }
}

export async function createDatabaseAction(
    input: DatabaseCreateInput
): Promise<{ error?: string }> {
    const user = await requirePermission("deploy.manage");
    const parsed = databaseCreateSchema.safeParse(input);
    if (!parsed.success)
        return {
            error: await firstIssue(parsed.error, "databases.invalid")
        };
    const { serverId, ...settings } = parsed.data;
    try {
        const access = await requireEnvironmentAccess(
            settings.environmentId,
            user.id,
            "databases.manage"
        );
        const owner = access.ownerId;
        let target;
        if (serverId && serverId !== "local") {
            const host = (await listHosts(owner)).find((item) => item.id === serverId);
            if (!host) return { error: await reply("service.serverNotFound") };
            target = await getOrCreateHostTarget(host.id, owner, host.name);
        } else {
            target = await getOrCreateLocalTarget(owner);
        }
        const database = await createDatabase(owner, { ...settings, targetId: target.id });
        await recordDeployAudit({
            actorId: user.id,
            action: "deploy.db.create",
            targetType: "database",
            targetId: database.id
        });
        revalidatePath(DEPLOY_PATH);
        return {};
    } catch (caught) {
        return {
            error: caught instanceof Error ? caught.message : await reply("databases.createFailed")
        };
    }
}

/** Connect a data engine that already runs in a cloud, after testing it. */
export async function connectCloudDatabaseAction(
    input: CloudConnectInput
): Promise<{ error?: string }> {
    const user = await requirePermission("deploy.manage");
    const parsed = cloudConnectSchema.safeParse(input);
    if (!parsed.success) return { error: await firstIssue(parsed.error, "databases.invalid") };
    try {
        const access = await requireEnvironmentAccess(
            parsed.data.environmentId,
            user.id,
            "databases.manage"
        );
        const target = await getOrCreateLocalTarget(access.ownerId);
        const { connectCloudDatabase } = await import("@/lib/data-cloud/service");
        const database = await connectCloudDatabase(access.ownerId, input, target.id);
        await recordDeployAudit({
            actorId: user.id,
            action: "deploy.db.create",
            targetType: "database",
            targetId: database.id
        });
        revalidatePath(DEPLOY_PATH);
        return {};
    } catch (caught) {
        return { error: await failure(caught, "databases.createFailed") };
    }
}

/** Create a RabbitMQ in CloudAMQP with the user's own API key. */
export async function createCloudAmqpDatabaseAction(
    input: CloudAmqpCreateInput
): Promise<{ error?: string }> {
    const user = await requirePermission("deploy.manage");
    const parsed = cloudAmqpCreateSchema.safeParse(input);
    if (!parsed.success) return { error: await firstIssue(parsed.error, "databases.invalid") };
    try {
        const access = await requireEnvironmentAccess(
            parsed.data.environmentId,
            user.id,
            "databases.manage"
        );
        const target = await getOrCreateLocalTarget(access.ownerId);
        const { createCloudAmqpDatabase } = await import("@/lib/data-cloud/service");
        const database = await createCloudAmqpDatabase(access.ownerId, input, target.id);
        await recordDeployAudit({
            actorId: user.id,
            action: "deploy.db.create",
            targetType: "database",
            targetId: database.id
        });
        revalidatePath(DEPLOY_PATH);
        return {};
    } catch (caught) {
        return { error: await failure(caught, "databases.createFailed") };
    }
}

/** Create PostgreSQL at Neon or Supabase, or Redis at Upstash, with the user's key. */
export async function createCloudDatabaseAction(
    input: CloudCreateInput
): Promise<{ error?: string }> {
    const user = await requirePermission("deploy.manage");
    const parsed = cloudCreateSchema.safeParse(input);
    if (!parsed.success) return { error: await firstIssue(parsed.error, "databases.invalid") };
    try {
        const access = await requireEnvironmentAccess(
            parsed.data.environmentId,
            user.id,
            "databases.manage"
        );
        const target = await getOrCreateLocalTarget(access.ownerId);
        const { createCloudDatabase } = await import("@/lib/data-cloud/service");
        const database = await createCloudDatabase(access.ownerId, input, target.id);
        await recordDeployAudit({
            actorId: user.id,
            action: "deploy.db.create",
            targetType: "database",
            targetId: database.id
        });
        revalidatePath(DEPLOY_PATH);
        return {};
    } catch (caught) {
        return { error: await failure(caught, "databases.createFailed") };
    }
}

/** Instances in this environment a new database of `engine` could be created
 *  inside, so the form can offer sharing one instead of starting another. */
export async function listDatabaseInstancesAction(
    environmentId: string,
    engine: string
): Promise<{ id: string; name: string; version: string; status: string; databases: number }[]> {
    const user = await requirePermission("deploy.read");
    if (!DB_ENGINES.includes(engine as DbEngine)) return [];
    const access = await requireEnvironmentAccess(environmentId, user.id, "databases.manage");
    return listDatabaseInstances(environmentId, engine as DbEngine, access.ownerId);
}

/** A database's address and credentials. Gated on deploy.manage rather than
 *  deploy.read: this hands out the password, not a description of it. */
export async function databaseConnectionAction(
    databaseId: string
): Promise<{ error?: string; connection?: DatabaseConnection }> {
    const user = await requirePermission("deploy.manage");
    try {
        const access = await requireDatabaseAccess(databaseId, user.id, "databases.manage");
        return { connection: await databaseConnection(databaseId, access.ownerId) };
    } catch (caught) {
        return { error: await failure(caught, "databases.connectionFailed") };
    }
}

export async function deployDatabaseAction(
    databaseId: string
): Promise<{ error?: string; deploymentId?: string }> {
    const user = await requirePermission("deploy.manage");
    try {
        const access = await requireDatabaseAccess(databaseId, user.id, "databases.manage");
        const deploymentId = await deployDatabase(databaseId, access.ownerId, user.id);
        revalidatePath(DEPLOY_PATH);
        return { deploymentId };
    } catch (caught) {
        return {
            error:
                caught instanceof Error ? caught.message : await reply("databases.provisionFailed")
        };
    }
}

/** The open shelf's registry logins (password-free), for Integrations. */
export async function listRegistryCredentialsAction(): Promise<RegistryCredentialView[]> {
    const user = await requirePermission("deploy.read");
    const shelf = await listRegistries(user, await scopeOrgIdFor(user.id)).catch(() => null);
    return shelf?.registries ?? [];
}

/** Inspect a repo to auto-configure a deploy (find a Dockerfile, detect the
 *  framework). Gated on deploy.manage. */
export async function inspectRepoAction(input: {
    owner: string;
    repo: string;
    branch: string;
}): Promise<RepoInspection> {
    const user = await requirePermission("deploy.manage");
    try {
        const token = await githubTokenForUser(user.id, input.owner);
        return await inspectGithubRepo(input.owner, input.repo, input.branch, token);
    } catch {
        return { dockerfile: null, framework: null, builder: "nixpacks", imported: null };
    }
}

export async function listVolumesAction(applicationId: string): Promise<VolumeView[]> {
    const user = await requirePermission("deploy.read");
    const access = await requireApplicationAccess(applicationId, user.id, "project.read");
    return listVolumes(applicationId, access.ownerId);
}

/** Host-mountable storage connections that can back a NAS volume, for the picker.
 *  Only kinds Polaris kernel-mounts at `/mnt/polaris/<id>` (nfs, smb, unifi-unas)
 *  expose a host path a bind can target. */
export async function listNasConnectionsAction(): Promise<
    { id: string; name: string; active: boolean }[]
> {
    const user = await requirePermission("deploy.manage");
    const rows = await listConnections(user.id);
    return rows
        .filter((row) => canHostMount(row.kind as StorageProviderKind))
        .map((row) => ({ id: row.id, name: row.name, active: row.status === "active" }));
}

/** List sub-folders of a path on a host-mountable connection, for the volume
 *  folder picker. Ownership is enforced by getDriver (owner-scoped). */
export async function listNasFoldersAction(
    connectionId: string,
    path: string
): Promise<{ folders: string[]; error?: string }> {
    const user = await requirePermission("deploy.manage");
    let driver;
    try {
        driver = await getDriver(connectionId, user.id);
        const result = await driver.list(normalizeRelPath(path));
        const folders = result.entries
            .filter((entry) => entry.kind === "dir")
            .map((entry) => entry.name)
            .sort();
        return { folders };
    } catch (caught) {
        return {
            folders: [],
            error: caught instanceof Error ? caught.message : await reply("volumes.foldersFailed")
        };
    } finally {
        // A driver is a live session to the storage; the picker opens one per
        // keystroke-driven browse, so leaving them open exhausts the NAS.
        await driver?.dispose().catch(() => undefined);
    }
}

export async function createVolumeAction(input: DeployVolumeInput): Promise<{ error?: string }> {
    const user = await requirePermission("deploy.manage");
    try {
        const access = await requireApplicationAccess(
            input.applicationId,
            user.id,
            "volumes.manage"
        );
        await createVolume(access.ownerId, input);
        await recordDeployAudit({
            actorId: user.id,
            action: "deploy.volume.add",
            targetType: "application",
            targetId: input.applicationId
        });
        // Apply on the running service (a volume takes effect on container recreate),
        // only if it is currently deployed - same Vercel-style flow as env vars.
        void deployService
            .redeployForEnvScope("application", input.applicationId, access.ownerId, user.id)
            .catch(() => undefined);
        revalidatePath(DEPLOY_PATH);
        return {};
    } catch (caught) {
        return {
            error: caught instanceof Error ? caught.message : await reply("volumes.addFailed")
        };
    }
}

/**
 * The standing that decides a write to one volume, taken from the service the
 * volume is actually on rather than from the id the caller sent beside it.
 *
 * `updateVolume` and `deleteVolume` match on the project owner, who owns every
 * project they created - so authorizing against a service the caller names would
 * let a volume in one of the owner's projects be changed from another.
 */
async function volumeWriteAccess(
    volumeId: string,
    userId: string
): Promise<{ ownerId: string; applicationId: string; projectId: string }> {
    const summary = await deployService.getVolumeOwner(volumeId);
    if (!summary?.applicationId) throw new Error(await reply("volumes.notFound"));
    const access = await requireApplicationAccess(summary.applicationId, userId, "volumes.manage");
    return {
        ownerId: access.ownerId,
        applicationId: summary.applicationId,
        projectId: access.projectId
    };
}

export async function updateVolumeAction(
    input: DeployVolumeUpdateInput & { applicationId: string }
): Promise<{ error?: string }> {
    const user = await requirePermission("deploy.manage");
    try {
        const { ownerId, applicationId } = await volumeWriteAccess(input.id, user.id);
        await updateVolume(ownerId, input);
        await recordDeployAudit({
            actorId: user.id,
            action: "deploy.volume.update",
            targetType: "application",
            targetId: applicationId
        });
        void deployService
            .redeployForEnvScope("application", applicationId, ownerId, user.id)
            .catch(() => undefined);
        revalidatePath(DEPLOY_PATH);
        return {};
    } catch (caught) {
        return {
            error: caught instanceof Error ? caught.message : await reply("volumes.updateFailed")
        };
    }
}

export async function deleteVolumeAction(input: {
    id: string;
    applicationId: string;
}): Promise<{ error?: string }> {
    const user = await requirePermission("deploy.manage");
    try {
        const { ownerId, applicationId, projectId } = await volumeWriteAccess(input.id, user.id);
        if (!(await limitAllows(user.id, projectId, "manage")))
            return { error: await reply("common.accessLimit") };
        await deleteVolume(input.id, ownerId);
        await recordDeployAudit({
            actorId: user.id,
            action: "deploy.volume.remove",
            targetType: "application",
            targetId: applicationId
        });
        void deployService
            .redeployForEnvScope("application", applicationId, ownerId, user.id)
            .catch(() => undefined);
        revalidatePath(DEPLOY_PATH);
        return {};
    } catch (caught) {
        return {
            error: caught instanceof Error ? caught.message : await reply("volumes.removeFailed")
        };
    }
}

/**
 * The caller's own GitHub accounts and the repositories they reach, for the
 * Deploy "GitHub Repository" picker.
 *
 * Their accounts, not the instance's: the picker used to list whatever the
 * operator's token could see, which showed one person's private repositories to
 * everybody with deploy.manage. Somebody who has linked nothing gets an empty
 * list and the card sends them to their connections. Gated on deploy.manage.
 */
export async function githubReposAction(): Promise<{
    connected: boolean;
    login: string | null;
    repos: GithubRepo[];
}> {
    const user = await requirePermission("deploy.manage");
    return pickerRepoList(user.id);
}

/**
 * Repositories matching what was typed in the Deploy picker, beyond the connected
 * account's own list: the exact repository when the input names one (a pasted URL,
 * an SSH remote, `owner/repo`), and GitHub's public search otherwise.
 *
 * Called as the operator types, so a query GitHub will not answer - too short,
 * rate limited, no such repository - is an empty list rather than an error; the
 * field keeps showing whatever the local list already matched. Gated on
 * deploy.manage.
 */
export async function searchGithubReposAction(
    query: string,
    owner?: string
): Promise<{ repos: GithubRepo[] }> {
    const user = await requirePermission("deploy.manage");
    return { repos: await pickerRepoSearch(user.id, query, { owner }) };
}
