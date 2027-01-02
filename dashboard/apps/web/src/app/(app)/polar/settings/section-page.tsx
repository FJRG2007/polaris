/**
 * One page of Polar's settings, by section: each route under
 * /polar/settings/<section> renders this with its own id.
 *
 * Every client section renders at once; only the two lists the server reads
 * stream in behind skeletons shaped like them.
 */

import { ComputerSection } from "@/components/polar/computer/computer-section";
import Link from "next/link";
import { Suspense } from "react";
import * as core from "@polaris/core";
import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { homePathForUser, requireUser, sessionCan } from "@/lib/session";
import { polarShelfOrg, type PolarOrg } from "@/lib/polar/shelf";
import { mcpTools } from "@/lib/mcp/catalog";
import { PlanUsageCards } from "@/components/polar/plan-usage/plan-usage-card";
import { PolarUsageSettings } from "./polar-usage";
import { AccountProvidersPanel } from "./providers/account-panel";
import { AccountMarket } from "./marketplace/account-market";
import { MarketSkeleton } from "@/components/polar/model-market-skeleton";
import { polarAccessFor, type PolarAccess } from "@/lib/polar/access";
import { PolarConnectors } from "./polar-connectors";
import { getTranslations } from "@/lib/i18n/request";
import { listGrants } from "@/lib/polar/tool-grants";
import { PolarToolGrants } from "./polar-tool-grants";
import { Messages } from "@/components/i18n/messages";
import { PolarRoutingSettings } from "./polar-routing";
import { Card, CardBody, settingType, Skeleton } from "@polaris/ui";
import { PolarBrowserSites } from "./polar-browser-sites";
import { PolarPermissionSettings } from "./polar-permission-settings";
import { PolarSkills } from "./polar-skills";
import { scopeChoices } from "@/lib/polar/rules/access";
import { AccessScreen } from "@/components/polar/access/access-screen";
import { RulesScreen } from "@/components/polar/rules/rules-screen";
import { EnigmaSettings } from "./enigma-settings";
import { enigmaPrefsOf } from "@/lib/polar/enigma-prefs";
import { ownEnigma } from "@/lib/agents/agent-defaults-service";
import { enigmaCatalogue } from "@/lib/polar/skills/enigma-catalogue";
import { listSkills } from "@/lib/polar/skills/store";
import { overrideSummaries } from "@/lib/polar/skills/override-store";
import { PolarAgents } from "./polar-agents";
import { PolarCustomTools } from "./polar-custom-tools";
import { PolarHooks } from "./polar-hooks";
import { PolarEnvironments } from "./polar-environments";
import { PolarGateway } from "./polar-gateway";
import { workingApiUrl } from "@/lib/api-host-status";
import { gatewaySettings } from "@/lib/polar/gateway/settings";
import { listEnvironments } from "@/lib/agents/environments/store";
import { actorForUser } from "@/lib/agents/environments/actor";
import type { SessionUser } from "@/lib/session";
import { PolarLocalModels } from "./local-models/polar-local-models";
import { ComputerModels } from "./local-models/computer-models";
import { FindModelsCard } from "./local-models/find-models-card";
import { PolarQuality } from "./polar-quality";
import { qualitySettings } from "@/lib/polar/quality/settings";
import { listHookProjects, listHookSets } from "@/lib/polar/user-hooks/store";
import * as customTools from "@/lib/polar/custom-tools/store";
import { listAgents } from "@/lib/polar/agents/store";
import type { AgentWork } from "@/lib/polar/agents/shared";
import { agentOptionsFor } from "@/lib/agents/agent-readiness";
import { agentDefaultsFor } from "@/lib/polar/agents/defaults";
import { agentEnginesFor } from "@/lib/polar/agents/composer-agents";
import { polarModelOptions } from "@/lib/polar/models";
import { withModelGroups } from "@/lib/polar/groups/store";
import { PolarModelGroups } from "./polar-model-groups";
import { connectorPolicy, listConnectorViews } from "@/lib/polar/connectors/store";
import { DisplaySettings } from "@/components/polar/polar-display";
import { OpeningSettings } from "@/components/polar/polar-open-settings";
import { PolarHelperSettings } from "@/components/polar/polar-helper-settings";
import { SessionEngineSettings } from "@/components/polar/session-engine";
import { branchPrefixOf } from "@/lib/polar/branch-prefix";
import { jobNotesOf } from "@/lib/polar/job-notes";
import { BranchPrefixSetting } from "@/components/polar/branch-prefix";
import { JobNotesSetting } from "@/components/polar/job-notes";
import { launchOptionsOf } from "@/lib/agents/launch-options-store";
import { LaunchOptionsSettings } from "@/components/polar/launch-options-settings";
import { polarPreferences } from "@/lib/polar/preferences";
import { PolarWritingSettings } from "@/components/polar/polar-writing-settings";
import { DataSettings, MemorySettings, PolarToolSettings } from "@/components/polar/polar-settings";
import {
    FIRST_SETTINGS_SECTION,
    settingsSection,
    type PolarSettingsSection
} from "@/lib/polar/settings-path";

/** The tab title: the page, then Polar's settings. */
export async function sectionMetadata(id: PolarSettingsSection): Promise<Metadata> {
    const t = await getTranslations("polar");
    const names: Record<PolarSettingsSection, string> = {
        memory: t("settings.memory.title"),
        knowledge: t("knowledge.title"),
        tools: t("settings.tools.title"),
        connectors: t("settings.nav.connectors"),
        skills: t("settings.nav.skills"),
        agents: t("settings.nav.agents"),
        hooks: t("settings.nav.hooks"),
        permissions: t("settings.nav.permissions"),
        rules: t("rules.title"),
        access: t("access.title"),
        browser: t("settings.browserSites.title"),
        display: t("settings.opening.nav"),
        extras: t("settings.helper.title"),
        writing: t("settings.writing.title"),
        routing: t("settings.nav.routing"),
        quality: t("gatewayQuality.nav"),
        "local-models": t("localModels.studio.nav"),
        api: t("gatewayApi.nav"),
        "coding-tools": t("settings.nav.codingTools"),
        environments: t("environments.nav"),
        providers: t("settings.nav.providers"),
        "model-groups": t("modelGroups.title"),
        marketplace: t("settings.nav.marketplace"),
        usage: t("settings.nav.usage"),
        data: t("settings.data.title")
    };
    return { title: `${names[id]} - ${t("settings.title")}` };
}

/** The models a setting may name, the person's model groups among them. */
async function pickableModels(userId: string, access: PolarAccess) {
    const t = await getTranslations("polar");
    const options = await polarModelOptions(userId, access).catch(() => []);
    return withModelGroups(userId, options, t("modelGroups.title"));
}

/** The list, once the grants and the tool titles are read. */
async function GrantsSection({ userId }: { userId: string }) {
    const [grants, tools] = await Promise.all([listGrants(userId), mcpTools()]);
    const titles = new Map(tools.map((entry) => [entry.name, entry.title ?? entry.name]));
    return (
        <PolarToolGrants
            grants={grants.map((grant) => ({
                id: grant.id,
                tool: grant.tool,
                title: titles.get(grant.tool) ?? null,
                targetName: grant.target ? grant.targetName || grant.target : null,
                createdAt: grant.createdAt.toISOString()
            }))}
        />
    );
}

/** The connectors, once read; secrets never leave the server. */
async function ConnectorsSection({
    userId,
    returned
}: {
    userId: string;
    returned: "signed_in" | "failed" | null;
}) {
    const [initial, policy] = await Promise.all([listConnectorViews(userId), connectorPolicy()]);
    return <PolarConnectors initial={initial} returned={returned} hosts={policy.hosts} />;
}

/** The hooks and the projects they may be scoped to, once read. */
async function HooksSection({ userId, readOnly }: { userId: string; readOnly: boolean }) {
    const [initial, projects] = await Promise.all([listHookSets(userId), listHookProjects(userId)]);
    return <PolarHooks initial={initial} projects={projects} readOnly={readOnly} />;
}

/** The quality settings, with the models a Fusion panel may name. */
async function QualitySection({ userId, readOnly }: { userId: string; readOnly: boolean }) {
    const access = await polarAccessFor(userId);
    const [initial, providers] = await Promise.all([
        qualitySettings(userId),
        pickableModels(userId, access)
    ]);
    const models = providers
        .flatMap((provider) =>
            provider.models.map((option) => ({
                value: `${option.provider}/${option.model}`,
                label: `${option.providerName}: ${option.name}`
            }))
        )
        .slice(0, 1000);
    return <PolarQuality initial={initial} models={models} readOnly={readOnly} />;
}

/** The coding tools' connection card reads which address the API answers on. */
async function ToolsRoutingSection() {
    return <PolarRoutingSettings part="tools" apiHost={await workingApiUrl()} />;
}

/** The models the client setups may name, and for an administrator the
 *  deployment's options. */
async function GatewaySection({ user }: { user: SessionUser }) {
    const access = await polarAccessFor(user.id);
    const admin = user.isAdmin && !user.viewingAs;
    const [providers, options, apiHost] = await Promise.all([
        polarModelOptions(user.id, access).catch(() => []),
        admin ? gatewaySettings() : Promise.resolve(null),
        workingApiUrl()
    ]);
    const models = providers
        .flatMap((provider) =>
            provider.models.map((option) => `${option.provider}/${option.model}`)
        )
        .slice(0, 1000);
    return (
        <PolarGateway
            models={models}
            options={options}
            apiHost={apiHost}
            admin={admin}
            readOnly={Boolean(user.viewingAs)}
        />
    );
}

/** The Code environments this person may use, once read. Secrets by name only. */
async function EnvironmentsSection({ user }: { user: SessionUser }) {
    const actor = await actorForUser(user);
    const initial = actor ? await listEnvironments(actor) : [];
    // The variables are Deploy's editor, in its words (its raw editor finds with the Drive viewer's bar).
    return (
        <Messages namespaces={["deployConfig", "driveViewer"]}>
            <PolarEnvironments
                initial={initial}
                manageOrganization={actor?.manageOrganization ?? false}
                readOnly={Boolean(user.viewingAs)}
            />
        </Messages>
    );
}

/** The skills, once read; a viewer acting as somebody else reads and never writes. */
async function SkillsSection({
    userId,
    readOnly,
    org
}: {
    userId: string;
    readOnly: boolean;
    org: PolarOrg;
}) {
    const [initial, summaries] = await Promise.all([
        listSkills(userId, org),
        overrideSummaries(userId, [])
    ]);
    return <PolarSkills initial={initial} summaries={summaries} readOnly={readOnly} />;
}

/** Enigma's settings and skills, from the person's own tier and the pinned catalog. */
async function EnigmaSection({ userId, readOnly }: { userId: string; readOnly: boolean }) {
    const [{ resolved }, catalogue] = await Promise.all([ownEnigma(userId), enigmaCatalogue()]);
    const summaries = await overrideSummaries(userId, catalogue.skills);
    return (
        <EnigmaSettings
            initial={enigmaPrefsOf(resolved)}
            available={catalogue.available}
            skills={catalogue.skills.map(({ name, description }) => ({ name, description }))}
            summaries={summaries}
            readOnly={readOnly}
        />
    );
}

/** The writing settings, with the names of the skills a rewrite may follow. */
async function WritingSection({
    userId,
    readOnly,
    org
}: {
    userId: string;
    readOnly: boolean;
    org: PolarOrg;
}) {
    const skills = await listSkills(userId, org);
    return (
        <PolarWritingSettings
            skills={skills.filter((skill) => skill.enabled).map((skill) => skill.name)}
            readOnly={readOnly}
        />
    );
}

/** The agents, with the skills, connectors and models they can be given. */
async function AgentsSection({
    userId,
    readOnly,
    admin,
    part,
    org
}: {
    userId: string;
    readOnly: boolean;
    admin: boolean;
    part: "agents" | "tools";
    org: PolarOrg;
}) {
    const access = await polarAccessFor(userId);
    const [agents, skills, connectors, providers, engines, defaults] = await Promise.all([
        listAgents(userId, org),
        listSkills(userId, org),
        access.connectors ? listConnectorViews(userId) : Promise.resolve([]),
        pickableModels(userId, access),
        agentOptionsFor(userId)
            .then(agentEnginesFor)
            .catch(() => []),
        agentDefaultsFor(userId).catch(() => new Map<string, AgentWork>())
    ]);
    const models = providers
        .flatMap((provider) =>
            provider.models.map((option) => ({
                provider: option.provider,
                model: option.model,
                label: `${option.providerName}: ${option.name}`,
                providerName: option.providerName
            }))
        )
        .slice(0, 1000);
    return (
        <PolarAgents
            part={part}
            initial={agents}
            defaults={[...defaults.values()]}
            readOnly={readOnly}
            admin={admin}
            picks={{
                skills: skills.map((skill) => skill.name),
                connectors: connectors.map((entry) => ({ id: entry.id, name: entry.name })),
                models,
                engines
            }}
        />
    );
}

async function BranchPrefixSection({ userId, readOnly }: { userId: string; readOnly: boolean }) {
    return <BranchPrefixSetting initial={await branchPrefixOf(userId)} readOnly={readOnly} />;
}

async function JobNotesSection({ userId, readOnly }: { userId: string; readOnly: boolean }) {
    return <JobNotesSetting initial={await jobNotesOf(userId)} readOnly={readOnly} />;
}

/** The person's own arguments and variables, for the tools they can run. */
async function LaunchOptionsSection({ userId, readOnly }: { userId: string; readOnly: boolean }) {
    const [offered, saved] = await Promise.all([
        agentOptionsFor(userId),
        launchOptionsOf(userId)
    ]);
    const tools = [...new Set(offered.map((option) => option.cli))].filter(
        (id) => core.agentCliById(id) !== null
    );
    return <LaunchOptionsSettings tools={tools} initial={saved} readOnly={readOnly} />;
}

/** The session engine setting, with the coding tools this person can run. */
async function SessionEngineSection({ userId, readOnly }: { userId: string; readOnly: boolean }) {
    const [options, stored] = await Promise.all([
        agentOptionsFor(userId),
        polarPreferences(userId)
            .then((preferences) => preferences.sessionEngine)
            .catch(() => null)
    ]);
    const tools = [...new Set(options.map((option) => option.cli))].filter(
        (id) => core.agentCliById(id) !== null
    );
    return <SessionEngineSettings tools={tools} initial={stored} readOnly={readOnly} />;
}

export function ListSkeleton() {
    return (
        <Card>
            <CardBody className="flex flex-col gap-2">
                <Skeleton className="h-10 w-full" />
                <Skeleton className="h-10 w-full" />
            </CardBody>
        </Card>
    );
}

async function RulesSection({ user }: { user: SessionUser }) {
    return <RulesScreen scopes={await scopeChoices(user)} readOnly={Boolean(user.viewingAs)} />;
}

export async function SettingsSectionPage({
    id,
    connector = null
}: {
    id: PolarSettingsSection;
    /** How a connector sign-in came back, on the connectors page. */
    connector?: string | null;
}) {
    const user = await requireUser();
    const org = await polarShelfOrg(user);
    const access = await polarAccessFor(user.id);
    // The layout sends somebody without Polar away; this is the same gate for
    // a page reached on its own.
    if (!access.use) redirect(await homePathForUser(user));
    const connectorsListed = access.connectors && !user.viewingAs;
    if (id === "connectors" && !connectorsListed) redirect(settingsSection(FIRST_SETTINGS_SECTION));
    const returned = connector === "signed_in" || connector === "failed" ? connector : null;
    switch (id) {
        case "memory":
            return <MemorySettings />;
        case "tools":
            return (
                <div className="flex flex-col gap-8">
                    <PolarToolSettings connectorsListed={connectorsListed} />
                    <Suspense fallback={<ListSkeleton />}>
                        <CustomToolsSection userId={user.id} readOnly={Boolean(user.viewingAs)} />
                    </Suspense>
                </div>
            );
        case "hooks":
            return (
                <Suspense fallback={<ListSkeleton />}>
                    <HooksSection userId={user.id} readOnly={Boolean(user.viewingAs)} />
                </Suspense>
            );
        case "permissions": {
            const account = await getTranslations("account");
            const polar = await getTranslations("polar");
            return (
                <section className="flex flex-col gap-2">
                    <h2 className="text-sm font-medium text-foreground">
                        {polar("permissionMode.settingsTitle")}
                    </h2>
                    <PolarPermissionSettings readOnly={Boolean(user.viewingAs)} />
                    <div className="mt-4 min-w-0">
                        <ComputerSection />
                    </div>
                    <div className="mt-4 min-w-0">
                        <h2 className="text-sm font-medium text-foreground">
                            {account("polarTools.title")}
                        </h2>
                        <p className={settingType.hint}>{account("polarTools.intro")}</p>
                        <p className={settingType.hint}>{account("polarTools.stillChecked")}</p>
                    </div>
                    {/* The two lists moved here from the account pages and still
                        read their words from there. */}
                    <Messages namespaces={["account"]}>
                        <Suspense fallback={<ListSkeleton />}>
                            <GrantsSection userId={user.id} />
                        </Suspense>
                    </Messages>
                </section>
            );
        }
        case "access":
            return (
                <Suspense fallback={<ListSkeleton />}>
                    <AccessSection user={user} />
                </Suspense>
            );
        case "rules":
            return (
                <Suspense fallback={<ListSkeleton />}>
                    <RulesSection user={user} />
                </Suspense>
            );
        case "browser": {
            const t = await getTranslations("polar");
            return (
                <section className="flex flex-col gap-2">
                    <div className="min-w-0">
                        <h2 className="text-sm font-medium text-foreground">
                            {t("settings.browserSites.title")}
                        </h2>
                        <p className={settingType.hint}>{t("settings.browserSites.intro")}</p>
                    </div>
                    <PolarBrowserSites />
                </section>
            );
        }
        case "connectors":
            return (
                <Messages namespaces={["account"]}>
                    <Suspense fallback={<ListSkeleton />}>
                        <ConnectorsSection userId={user.id} returned={returned} />
                    </Suspense>
                </Messages>
            );
        case "skills":
            return (
                <div className="flex flex-col gap-8">
                    <Suspense fallback={<ListSkeleton />}>
                        <SkillsSection
                            userId={user.id}
                            readOnly={Boolean(user.viewingAs)}
                            org={org}
                        />
                    </Suspense>
                    <Suspense fallback={<ListSkeleton />}>
                        <EnigmaSection userId={user.id} readOnly={Boolean(user.viewingAs)} />
                    </Suspense>
                </div>
            );
        case "agents":
            return (
                <Suspense fallback={<ListSkeleton />}>
                    <AgentsSection
                        userId={user.id}
                        readOnly={Boolean(user.viewingAs)}
                        admin={user.isAdmin && !user.viewingAs}
                        part="agents"
                        org={org}
                    />
                </Suspense>
            );
        case "display":
            return (
                <div className="flex flex-col gap-6">
                    <OpeningSettings />
                    <DisplaySettings />
                </div>
            );
        case "extras":
            return <PolarHelperSettings />;
        case "writing":
            return (
                <Suspense fallback={<ListSkeleton />}>
                    <WritingSection userId={user.id} readOnly={Boolean(user.viewingAs)} org={org} />
                </Suspense>
            );
        case "routing":
            return <PolarRoutingSettings part="fallbacks" />;
        case "quality":
            return (
                <Suspense fallback={<ListSkeleton />}>
                    <QualitySection userId={user.id} readOnly={Boolean(user.viewingAs)} />
                </Suspense>
            );
        case "coding-tools":
            return (
                <div className="flex flex-col gap-8">
                    <Suspense fallback={<ListSkeleton />}>
                        <SessionEngineSection userId={user.id} readOnly={Boolean(user.viewingAs)} />
                    </Suspense>
                    <Suspense fallback={<ListSkeleton />}>
                        <BranchPrefixSection userId={user.id} readOnly={Boolean(user.viewingAs)} />
                        <JobNotesSection userId={user.id} readOnly={Boolean(user.viewingAs)} />
                    </Suspense>
                    <Suspense fallback={<ListSkeleton />}>
                        <LaunchOptionsSection userId={user.id} readOnly={Boolean(user.viewingAs)} />
                    </Suspense>
                    <Suspense fallback={<ListSkeleton />}>
                        <AgentsSection
                            userId={user.id}
                            readOnly={Boolean(user.viewingAs)}
                            admin={user.isAdmin && !user.viewingAs}
                            part="tools"
                            org={org}
                        />
                    </Suspense>
                    <Suspense fallback={<ListSkeleton />}>
                        <ToolsRoutingSection />
                    </Suspense>
                </div>
            );
        case "api":
            return (
                <Suspense fallback={<ListSkeleton />}>
                    <GatewaySection user={user} />
                </Suspense>
            );
        case "environments":
            return (
                <Suspense fallback={<ListSkeleton />}>
                    <EnvironmentsSection user={user} />
                </Suspense>
            );
        case "providers":
            return <ProvidersSection user={user} />;
        case "model-groups":
            return <PolarModelGroups readOnly={Boolean(user.viewingAs)} />;
        case "marketplace":
            return (
                <Suspense fallback={<MarketSkeleton />}>
                    <AccountMarket user={user} />
                </Suspense>
            );
        case "usage":
            return <PolarUsageSettings />;
        case "local-models": {
            // The deployment's servers for whoever may run them; their own
            // computers' models for whoever may start sessions on them.
            const computers = await sessionCan(user, "agents.manage");
            if (!access.servers && !computers) redirect(settingsSection(FIRST_SETTINGS_SECTION));
            return (
                <div className="flex flex-col gap-8">
                    <FindModelsCard
                        runsOn={[
                            ...(computers ? ["computer" as const] : []),
                            ...(access.servers ? ["server" as const] : [])
                        ]}
                    />
                    {computers ? <ComputerModels /> : null}
                    {access.servers ? (
                        <Messages namespaces={["servers", "account"]}>
                            <PolarLocalModels />
                        </Messages>
                    ) : null}
                </div>
            );
        }
        case "data":
            return <DataSettings />;
    }
}

/**
 * The person's AI providers: the table Management shows for the deployment's
 * defaults, here for their own. Its words are the account's, where the screen
 * lived before it moved under Polar.
 */
async function ProvidersSection({ user }: { user: SessionUser }) {
    const t = await getTranslations("account");
    return (
        <section className="flex flex-col gap-6">
            <div className="min-w-0">
                <h2 className="text-sm font-medium text-foreground">{t("aiKeys.page.title")}</h2>
                <p className={settingType.hint}>{t("aiKeys.page.intro")}</p>
            </div>
            <Suspense fallback={<ListSkeleton />}>
                <AccountProvidersPanel userId={user.id} narrow />
            </Suspense>
            <PlanUsageCards linkToUsage onlyWithAccounts />
            <p className={settingType.hint}>
                {t.rich("aiKeys.page.marketLink", {
                    link: (chunks) => (
                        <Link
                            href={settingsSection("marketplace")}
                            className="text-foreground underline underline-offset-2"
                        >
                            {chunks}
                        </Link>
                    )
                })}
            </p>
        </section>
    );
}

/** The person's custom tools and plugins, read on the server. */
async function CustomToolsSection({ userId, readOnly }: { userId: string; readOnly: boolean }) {
    const [tools, plugins] = await Promise.all([
        customTools.listTools(userId),
        customTools.listPlugins(userId)
    ]);
    return <PolarCustomTools tools={tools} plugins={plugins} readOnly={readOnly} />;
}

/** Who may use what, for the whole deployment and each organization the person
 *  manages. Somebody with neither has no such page. */
async function AccessSection({ user }: { user: SessionUser }) {
    const choices = (await scopeChoices(user)).filter((choice) => choice.level !== "user");
    if (choices.length === 0) notFound();
    return <AccessScreen choices={choices} />;
}
