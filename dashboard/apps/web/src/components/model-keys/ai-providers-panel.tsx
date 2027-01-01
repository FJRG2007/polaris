/**
 * AI providers: every AI connection of one owner - provider keys, subscription
 * sign-ins, cloud accounts and agent accounts - as one list with one Add
 * connection.
 *
 * One component for both owners. An account sees its own under Polar's
 * settings (and in the Agents section of Connected accounts); an administrator
 * sees the deployment's defaults on Management, which every account falls back
 * to. The table, the catalog and the dialogs are the same; what differs is
 * whose actions they call, handed in by each page, and the parts only an
 * account has - the sign-ins kept on its own sessions' machine, and the line
 * saying which of the deployment's keys its runs fall back to.
 */

import { getTranslations } from "@/lib/i18n/request";
import { Messages } from "@/components/i18n/messages";
import type { ComponentProps, ReactNode } from "react";
import { homeSigninsOf } from "@/lib/agents/home-signins";
import { keyStatus } from "@/lib/agents/key-status";
import { keyStatuses } from "@/lib/agents/key-status-read";
import { assistedSignins, syncMachineLogins } from "@/lib/agents/signin-runtime";
import { ModelKeysView, type AssistedSignin } from "./model-keys-view";
import { ConnectionHub } from "./connection-hub";
import { connectOptions } from "@/lib/agents/connect-options";
import { CloudAccounts, type CloudAccountActions } from "./cloud-accounts";
import { ensureProviderCatalog, listCustomProviders } from "@/lib/integrations/provider-catalog";
import { ProviderLogins, type ProviderLoginActions } from "./provider-logins";
import { CustomProviderConnect } from "./custom-provider-connect";
import { requireUser } from "@/lib/session";
import { GatewayKeyTools, type GatewayKeyToolActions, type StrategyRow } from "./gateway-key-tools";
import { keyStrategies } from "@/lib/agents/key-strategy";
import { DEFAULT_KEY_STRATEGY, type KeyStrategy } from "@/lib/polar/router/distribution";
import { searchKeyProvidersAction } from "@/app/(app)/model-key-provider-actions";
import { modelProviderName, providerRowsFor } from "@/lib/agents/model-key-providers";
import { isSigninRow, signinProviderRows, type AgentSignin } from "@/lib/agents/agent-signins";
import {
    connectedProviders,
    instanceKeysAreShared,
    keySourcesFor,
    listModelKeys,
    signinEnvsFor,
    INSTANCE
} from "@/lib/agents/model-keys";
import { orgKeyOwner, ownerTag } from "@/lib/agents/key-owner";
import type { KeyAudience } from "@/lib/agents/key-audience";
import { ProvidersTable } from "@/components/polar/providers-table";
import type { LoadPage } from "@/components/paged-list/use-paged-list";
import {
    audienceKindsFor,
    audienceLabels,
    type AudiencePage
} from "@/lib/agents/key-audience-read";
import {
    DEFAULT_PROVIDERS_QUERY,
    PROVIDERS_PAGE,
    providersPage,
    type ProviderTableRow,
    type ProvidersQuery
} from "@/lib/polar/providers-table";

type ViewProps = ComponentProps<typeof ModelKeysView>;

/** Whose connections these are, and the actions that write them. */
export type ProvidersOwner =
    | {
          kind: "account";
          userId: string;
          /** The sign-ins kept on this person's sessions' machine. */
          signin: AssistedSignin["actions"];
      }
    /** `footer` is drawn under the table, told whether the keys are shared. */
    | { kind: "deployment"; footer: (shared: boolean) => ReactNode }
    /** An organization's own keys, managed by whoever holds its `polar.manage`.
     *  Provider keys and gateways only: subscription sign-ins, cloud accounts
     *  and agent accounts stay with a person or the deployment. */
    | { kind: "org"; orgId: string };

export async function AiProvidersPanel({
    owner,
    actions,
    copy,
    narrow = false,
    after,
    table,
    audienceSearch
}: {
    owner: ProvidersOwner;
    actions: {
        keys: ViewProps["actions"];
        /** Subscription sign-ins and cloud accounts; an organization's panel
         *  offers neither. */
        logins?: ProviderLoginActions;
        clouds?: CloudAccountActions;
        /** Import, export and how calls spread over a provider's keys. */
        tools?: GatewayKeyToolActions;
    };
    /** The table's words. `emptyShared` is said where an account's runs are
     *  already covered by the deployment's keys. */
    copy: ViewProps["copy"] & { emptyShared?: string };
    /** Drawn inside another page's reading column: optional columns stay folded. */
    narrow?: boolean;
    /** Drawn under the table: the deployment's custom providers. */
    after?: ReactNode;
    /** Reads a page of the providers table; with it, the table is drawn above
     *  the keys. Left out where the panel sits in another page's column. */
    table?: LoadPage<ProviderTableRow, ProvidersQuery>;
    /** The "Available to" pickers' server search, for a deployment or
     *  organization key. */
    audienceSearch?: (input: unknown) => Promise<AudiencePage>;
}) {
    const account = owner.kind === "account" ? owner : null;
    const org = owner.kind === "org" ? owner : null;
    const keyOwner = account ? account.userId : org ? orgKeyOwner(org.orgId) : INSTANCE;
    // One read, split below: agent sign-ins live in the same table as provider
    // keys and would otherwise be drawn as a credential for a provider that
    // does not exist.
    // An agent signed in on the machine is a row like any account; an account
    // from before those rows has its connected agents written as rows first.
    if (account) await syncMachineLogins(account.userId);
    const [rows, shared, viewer] = await Promise.all([
        listModelKeys(keyOwner),
        instanceKeysAreShared(),
        requireUser(),
        ensureProviderCatalog()
    ]);
    // Adding a provider is the deployment's to do: offered on its own panel
    // only, behind the same check its action makes (`requireAdmin`).
    const canAddProviders = owner.kind === "deployment" && viewer.isAdmin;
    const listed = canAddProviders
        ? (await listCustomProviders()).map((provider) => provider.slug)
        : [];
    const keys = rows.filter((row) => !isSigninRow(row.provider));
    const kinds = audienceKindsFor(keyOwner);
    const [spent, fallback, strategies, firstPage, labels] = await Promise.all([
        keyStatuses(keys),
        account ? accountFallback(account.userId, shared) : null,
        actions.tools ? keyStrategies(keyOwner).catch(() => new Map<string, KeyStrategy>()) : null,
        table && !narrow
            ? providersPage(
                  keyOwner,
                  DEFAULT_PROVIDERS_QUERY,
                  null,
                  PROVIDERS_PAGE,
                  viewer.id
              ).catch((error: unknown) => {
                  console.error(
                      "polar providers: first page unreadable",
                      error instanceof Error ? error.message : error
                  );
                  return { items: [], next: null };
              })
            : null,
        kinds.length > 0 && audienceSearch
            ? audienceLabels(keyOwner, mergedAudience(keys)).catch(() => ({}))
            : null
    ]);
    // An agent's account or machine login spends nothing the router counts, but
    // the rotation cools it down on a limit or a refusal: only that is said on
    // its row, never a spend of nothing.
    const now = Date.now();
    const cooled = rows
        .filter((row) => isSigninRow(row.provider))
        .map((row) => [row.id, keyStatus(row, undefined, "ready", now)] as const)
        .filter(([, standing]) => standing.state !== "ready");
    const health = { ...spent, ...Object.fromEntries(cooled) };

    // Only an account signs in on its own sessions' machine: the deployment
    // has no home, and an administrator would be signing a subscription that
    // is not theirs into a machine that is not theirs.
    const assisted = account ? assistedSignins() : [];
    const deploymentOrAccount = !org;
    const { emptyShared, ...words } = copy;

    // The dialogs read the account's words wherever the panel is drawn: Polar's
    // settings and Management do not carry them otherwise.
    return (
        <Messages namespaces={["account", "badges", "validation"]}>
            <ConnectionHub>
                <div className="flex flex-col gap-6">
                    {deploymentOrAccount && actions.logins ? (
                        <ProviderLogins actions={actions.logins} />
                    ) : null}
                    {deploymentOrAccount && actions.clouds ? (
                        <CloudAccounts actions={actions.clouds} />
                    ) : null}
                    {canAddProviders ? <CustomProviderConnect listed={listed} /> : null}
                    {table && firstPage ? (
                        <ProvidersTable
                            first={firstPage}
                            load={table}
                            test={
                                org
                                    ? { payer: "own", keyOwner: "org", orgId: org.orgId }
                                    : account
                                      ? { payer: "own", keyOwner: "account" }
                                      : { payer: "instance" }
                            }
                        />
                    ) : null}
                    <ModelKeysView
                        providers={[
                            ...providerRowsFor(keys.map((key) => key.provider)),
                            ...signinProviderRows(),
                            ...machineProviderRows(assisted)
                        ]}
                        searchProviders={searchKeyProvidersAction}
                        keys={rows}
                        health={health}
                        narrow={narrow}
                        connectOptions={deploymentOrAccount ? connectOptions(assisted) : []}
                        actions={actions.keys}
                        copy={{
                            ...words,
                            empty: fallback?.covered && emptyShared ? emptyShared : words.empty
                        }}
                        footer={owner.kind === "deployment" ? owner.footer(shared) : undefined}
                        tools={
                            actions.tools && strategies ? (
                                <GatewayKeyTools
                                    actions={actions.tools}
                                    providers={strategyRows(keys, strategies)}
                                />
                            ) : undefined
                        }
                        assist={
                            account && fallback
                                ? {
                                      signins: assisted,
                                      connected: fallback.connected,
                                      actions: account.signin
                                  }
                                : undefined
                        }
                        deployment={fallback?.deployment}
                        audience={
                            audienceSearch && labels
                                ? {
                                      kinds,
                                      owner: ownerTag(keyOwner),
                                      search: audienceSearch,
                                      labels
                                  }
                                : undefined
                        }
                    />
                    {after}
                </div>
            </ConnectionHub>
        </Messages>
    );
}

/** Every id any of these keys' audiences names, in one audience, so their
 *  names are read in one pass. Pure. */
function mergedAudience(keys: readonly { audience?: KeyAudience | null }[]): KeyAudience {
    const merged: KeyAudience = { groups: [], roles: [], teams: [], orgRoles: [] };
    for (const key of keys) {
        if (!key.audience) continue;
        merged.groups.push(...key.audience.groups);
        merged.roles.push(...key.audience.roles);
        merged.teams.push(...key.audience.teams);
        merged.orgRoles.push(...key.audience.orgRoles);
    }
    return merged;
}

/** Each provider these keys belong to, with how many and how calls spread
 *  over them; most keys first. */
function strategyRows(
    keys: readonly { provider: string }[],
    strategies: ReadonlyMap<string, KeyStrategy>
): StrategyRow[] {
    const counts = new Map<string, number>();
    for (const key of keys) counts.set(key.provider, (counts.get(key.provider) ?? 0) + 1);
    return [...counts]
        .map(([slug, count]) => ({
            slug,
            name: modelProviderName(slug),
            keys: count,
            strategy: strategies.get(slug) ?? DEFAULT_KEY_STRATEGY
        }))
        .sort((a, b) => b.keys - a.keys || a.name.localeCompare(b.name));
}

/** What an account's runs fall back to: the deployment's keys, and which of
 *  them a run of this person's would actually spend. */
async function accountFallback(userId: string, shared: boolean) {
    const t = await getTranslations("account");
    const [sources, held, fromPlatform, connected] = await Promise.all([
        keySourcesFor(userId),
        connectedProviders(),
        // What the deployment holds, asked as the deployment, so a row it covers
        // can say so instead of reading as missing. Empty when sharing is off.
        signinEnvsFor(INSTANCE),
        // The agents this person connected on their sessions' machine.
        homeSigninsOf(userId).catch(() => null)
    ]);
    // Only what this person may actually spend: a deployment key restricted to
    // groups they are not in is not theirs to fall back to (`key-audience.ts`).
    const rows = held
        .filter((slug) => sources.has(slug))
        .map((slug) => ({
            slug,
            name: modelProviderName(slug),
            yours: sources.get(slug) === "own"
        }));
    const coveredByDeployment = [...sources.values()].some((source) => source === "instance");
    return {
        covered: (shared && coveredByDeployment) || fromPlatform.size > 0,
        connected: connected ? [...connected] : null,
        deployment: {
            rows: shared ? rows : [],
            note: !shared
                ? t("aiKeys.fallback.notShared")
                : rows.length > 0
                  ? t("aiKeys.fallback.shared")
                  : t("aiKeys.fallback.noKeys")
        }
    };
}

/** The provider each machine login's row names: the agent, with its logo. */
function machineProviderRows(assisted: readonly AgentSignin[]): ViewProps["providers"] {
    return assisted
        .filter((signin) => signin.home)
        .map((signin) => ({
            slug: signin.slug,
            name: signin.serves[0]?.label ?? signin.label,
            aliases: [signin.label],
            apiKeyLabel: null,
            apiKeyHelp: null,
            createUrl: signin.url,
            isGateway: false,
            checkable: false,
            freeTier: null,
            ...(signin.serves[0] ? { logo: signin.serves[0].id } : {})
        }));
}
