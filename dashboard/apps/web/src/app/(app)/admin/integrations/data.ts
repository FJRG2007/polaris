"use server";

import { headers } from "next/headers";
import { requestOrigin } from "@/lib/cli/distribution";
import { accountView } from "@/lib/ios-install/account";
import { secureOrigin } from "@/lib/ios-install/status";
import { DEFAULT_IOS_BUNDLE } from "@/lib/mobile/voip-push";
import { requireAdmin } from "@/lib/session";
import { getTranslations } from "@/lib/i18n/request";
import { isAppInstalled } from "@/lib/apps/install-presence";
import { GAME_SERVERS_APP_ID } from "@/lib/apps/games-catalog";
import { getGithubStatus } from "@/lib/github-service";
import { runnerAccessForScreen } from "@/lib/github-runners";
import { connectionProven } from "@/lib/connections/proven";
import { listIntegrationStates } from "@/lib/integration-service";
import { readConnectionFailure } from "@/lib/connections/attention";
import { readCriminalIpConfig } from "@/lib/integrations/criminalip-rules";
import { getDomainConfig, publicAppUrl } from "@/lib/domain-service";
import { CONNECTION_PROVIDERS, findConnectionProvider } from "@polaris/core";
import type { IntegrationCard } from "./integrations-view";
import { commonSetupValues, setupValuesFor } from "@/lib/integrations/setup-values";
import { listDnsAccounts } from "@/lib/dns/providers/accounts";
import { getCloudflareAccountStatus } from "@/lib/integrations/cloudflare-account-service";
import {
    OAUTH_APP_SLUGS,
    connectionCallbackUrl,
    connectionFlowOrigin
} from "@/lib/connections/oauth";
import {
    SERVICE_INTEGRATIONS,
    readDymoConfig,
    readVirusTotalConfig
} from "@/lib/integrations/registry";
import {
    connectionEmailTrusted,
    connectionLimit,
    connectionSignInAllowed
} from "@/lib/connections/store";
import { integrationWords } from "@/lib/integrations/registry-words";
import { IMAGERY_INTEGRATION, customImageryTemplate, readImageryFailure } from "@/lib/map-imagery";

/** Whether each service people can link an account of may also sign them in,
 *  keyed by slug. Read together so the cards can be built without awaiting. */
async function signInAllowances(): Promise<Map<string, boolean>> {
    const entries = await Promise.all(
        CONNECTION_PROVIDERS.map(
            async (provider) =>
                [provider.slug, await connectionSignInAllowed(provider.slug)] as const
        )
    );
    return new Map(entries);
}

/** Whether each service's word confirms the address it hands over, keyed by slug.
 *  Only the services that hand one over are in it; the rest have no switch. */
async function emailTrustAllowances(): Promise<Map<string, boolean>> {
    const entries = await Promise.all(
        CONNECTION_PROVIDERS.filter((provider) => provider.emailTrustDefault !== undefined).map(
            async (provider) =>
                [provider.slug, await connectionEmailTrusted(provider.slug)] as const
        )
    );
    return new Map(entries);
}

/** Whether each service has ever taken somebody all the way through here. Until it
 *  has, it is offered to nobody but an administrator, and the dialog says so. */
async function provenApplications(): Promise<Map<string, boolean>> {
    const entries = await Promise.all(
        CONNECTION_PROVIDERS.map(
            async (provider) => [provider.slug, await connectionProven(provider.slug)] as const
        )
    );
    return new Map(entries);
}

/** Every integration as the cards show it, asked for after the paint. */
export async function loadIntegrationsAction() {
    await requireAdmin();
    const t = await getTranslations("admin");
    const [
        states,
        github,
        domains,
        cloudflare,
        baseUrl,
        publicUrl,
        githubLimit,
        oauthLimits,
        signIn,
        proven,
        emailTrust,
        imageryFailure,
        gamesApp,
        appleAccount,
        here,
        dnsAccounts
    ] = await Promise.all([
        listIntegrationStates(),
        getGithubStatus(),
        // DuckDNS config lives with the domain settings (Setting keys), not an Integration row.
        getDomainConfig(),
        // Cloudflare's API tokens (DNS records and named tunnels) are separate from the
        // marketplace connector token that runs the server-wide tunnel.
        getCloudflareAccountStatus(),
        // The address every connection round trip runs on, which is what decides
        // the redirect URI an operator has to register on their OAuth client. The
        // same function the flow itself calls, so what is copied from here is the
        // string that will be sent.
        connectionFlowOrigin(),
        // The same address, but only when GitHub's own servers could reach it: a
        // new App is created without a webhook when they cannot, and the dialog
        // says so before somebody creates one and waits for events.
        publicAppUrl(),
        // How many accounts of each service one person may connect, shown in the
        // dialog that sets it.
        connectionLimit("github"),
        Promise.all(
            OAUTH_APP_SLUGS.map(async (slug) => [slug, await connectionLimit(slug)] as const)
        ),
        // Whether each of those services may sign anybody in here. Resolved for
        // every provider at once so the card mapping below stays synchronous.
        signInAllowances(),
        provenApplications(),
        // And whether each one's word confirms the address it hands over. Same
        // reason: resolved up front so the mapping below stays synchronous.
        emailTrustAllowances(),
        // The last time the chosen satellite imagery provider refused its key.
        readImageryFailure(),
        // Minecraft accounts only matter to the Game servers app, so its card is
        // offered only while that app is installed. Its stored settings stay.
        isAppInstalled(GAME_SERVERS_APP_ID).catch(() => false),
        accountView(),
        headers(),
        // Accounts at other DNS hosts are rows of their own, several to a card.
        listDnsAccounts()
    ]);
    const accountLimits = new Map(oauthLimits);
    // iOS installs only over HTTPS on a real name: this address or the published one.
    const iosSecure = Boolean(
        secureOrigin(requestOrigin(here) ?? "") ?? secureOrigin(publicUrl ?? "")
    );
    // What a step can ask the operator to paste in: the public pages a review desk
    // reads, the domain under them, and the logo Epic wants uploaded. Built from
    // the address the round trips run on, so what is copied is what is sent.
    const common = commonSetupValues(baseUrl);

    const offered = SERVICE_INTEGRATIONS.filter((entry) => entry.slug !== "minecraft" || gamesApp);
    const cards: IntegrationCard[] = offered.map((entry) => {
        const state = states.get(entry.slug);
        // The service's own copy, in the reader's words.
        const words = integrationWords(t, entry);
        // Set only for the services somebody can link an account of; the rest
        // have nothing to sign in with, so the switch is left out entirely.
        const connection = findConnectionProvider(entry.slug);
        const virustotal =
            entry.slug === "virustotal" ? readVirusTotalConfig(state?.config) : undefined;
        const dymo = entry.slug === "dymo" ? readDymoConfig(state?.config) : undefined;
        // Criminal IP carries the same shape - which verdicts block - read through
        // its own module because the rule names are theirs, not Dymo's.
        const criminalIp =
            entry.slug === "criminalip" ? readCriminalIpConfig(state?.config) : undefined;
        const isDuck = entry.slug === "duckdns";
        const isDnsAccounts = entry.slug === "dns-accounts";
        const duckConfigured =
            isDuck && domains.hasDuckdnsToken && Boolean(domains.duckdnsSubdomain);
        // The signing account lives in its own table, not in an Integration row.
        const isSigning = entry.slug === "apple-signing";
        return {
            slug: entry.slug,
            name: entry.name,
            category: entry.category,
            summary: words.summary,
            description: words.description,
            docsUrl: entry.docsUrl,
            setupLinks: words.setupLinks,
            // Per provider, because each one returns to its own path.
            setupValues: setupValuesFor(entry.slug, common, {
                oauthApp: OAUTH_APP_SLUGS.includes(entry.slug),
                baseUrl
            }),
            // A refused authorization, or a paid service that stopped answering.
            failure: readConnectionFailure(state?.config) ?? undefined,
            signInAllowed: connection
                ? (signIn.get(entry.slug) ?? connection.signInDefault)
                : undefined,
            signInWarning: connection?.signInWarning,
            // Undefined for a service that vouches for no address, which is what
            // leaves the switch out rather than drawing one that decides nothing.
            emailTrusted: emailTrust.get(entry.slug),
            requiresApiKey: entry.requiresApiKey,
            apiKeyLabel: words.apiKeyLabel,
            apiKeyHelp: words.apiKeyHelp,
            enabled: isDuck
                ? duckConfigured
                : isSigning
                  ? Boolean(appleAccount && !appleAccount.lastError)
                  : isDnsAccounts
                    ? dnsAccounts.length > 0
                    : (state?.enabled ?? false),
            hasSecret: isDuck
                ? domains.hasDuckdnsToken
                : isSigning
                  ? Boolean(appleAccount)
                  : isDnsAccounts
                    ? dnsAccounts.length > 0
                    : (state?.hasSecret ?? false),
            iosSigning: isSigning ? { account: appleAccount, secure: iosSecure } : undefined,
            dnsAccounts: isDnsAccounts ? dnsAccounts : undefined,
            duckdnsSubdomain: isDuck ? domains.duckdnsSubdomain : undefined,
            scanDropPoints: virustotal?.scanDropPoints ?? true,
            onDetection: virustotal?.onDetection ?? "block",
            verifyAccessIp: dymo?.verifyAccessIp ?? true,
            deny: dymo?.deny ?? criminalIp?.deny ?? ["FRAUD"],
            githubMethod: entry.slug === "github" ? github.method : undefined,
            githubLogin: entry.slug === "github" ? (github.login ?? undefined) : undefined,
            githubInstallations: entry.slug === "github" ? github.installations : undefined,
            githubHtmlUrl: entry.slug === "github" ? (github.htmlUrl ?? undefined) : undefined,
            githubPublicUrl: entry.slug === "github" ? (publicUrl ?? undefined) : undefined,
            cloudflareApiConnected: entry.slug === "cloudflare" ? cloudflare.connected : undefined,
            cloudflareDnsConnected: entry.slug === "cloudflare" ? cloudflare.dnsReady : undefined,
            cloudflareAccountName:
                entry.slug === "cloudflare" ? (cloudflare.accountName ?? undefined) : undefined,
            oauthClientId:
                OAUTH_APP_SLUGS.includes(entry.slug) && typeof state?.config.clientId === "string"
                    ? state.config.clientId
                    : undefined,
            oauthCallbackUrl: OAUTH_APP_SLUGS.includes(entry.slug)
                ? connectionCallbackUrl(entry.slug, baseUrl)
                : undefined,
            // Whether anybody has been taken through this application yet. Set for
            // the services somebody links an account of, and only where there is
            // an application to prove - Steam has none.
            proven:
                connection && entry.slug !== "steam"
                    ? (proven.get(entry.slug) ?? false)
                    : undefined,
            // Where the licensed call filter is served from. Not a secret - the
            // token beside it is - so it is read back into the dialog.
            filterModuleUrl:
                entry.slug === "krisp" && typeof state?.config.moduleUrl === "string"
                    ? state.config.moduleUrl
                    : undefined,
            // The Apple key's identifiers. Not secret - the .p8 beside them is.
            applePush:
                entry.slug === "apple-push"
                    ? {
                          keyId: typeof state?.config.keyId === "string" ? state.config.keyId : "",
                          teamId: typeof state?.config.teamId === "string" ? state.config.teamId : "",
                          bundleId:
                              typeof state?.config.bundleId === "string"
                                  ? state.config.bundleId
                                  : DEFAULT_IOS_BUNDLE,
                          sandbox: state?.config.sandbox === true
                      }
                    : undefined,
            // The imagery provider is config, not a secret; the key beside it is.
            imagery:
                entry.slug === IMAGERY_INTEGRATION
                    ? {
                          provider:
                              state?.enabled &&
                              (state.config.provider === "maptiler" || state.config.provider === "esri")
                                  ? state.config.provider
                                  : "default",
                          envOverride: customImageryTemplate() !== null,
                          failure: imageryFailure
                      }
                    : undefined,
            accountLimit:
                entry.slug === "github"
                    ? githubLimit
                    : OAUTH_APP_SLUGS.includes(entry.slug)
                      ? (accountLimits.get(entry.slug) ?? 1)
                      : undefined
        };
    });

    return { cards, githubConnected: github.connected };
}

/**
 * Whether the GitHub connection can also register self-hosted runners. Neither
 * method asks for the permission by default, so this is where the operator finds
 * out - before provisioning a machine, not after. It asks GitHub, so it is a
 * read of its own that only the note in the GitHub dialog waits for, and a failed
 * check leaves the note out rather than failing the cards.
 */
export async function loadRunnerAccessAction() {
    await requireAdmin();
    try {
        const access = await runnerAccessForScreen();
        if (!access) return null;
        return { ready: access.ready, advice: access.advice };
    } catch (error) {
        console.error("[integrations] runner access check failed", error);
        return null;
    }
}
