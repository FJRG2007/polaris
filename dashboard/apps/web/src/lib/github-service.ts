/**
 * GitHub integration. Instance-wide, stored as the `github` Integration row.
 *
 * Two connection methods share one repo-listing / clone-auth surface, so callers
 * (the Deploy picker, the build clone) never learn which is in use:
 *  - "pat": a Personal Access Token. config = { method, login }; the token is the
 *    encrypted secret. Simplest to set up.
 *  - "app": a GitHub App, created in one click via the App Manifest flow (or an
 *    existing app pasted in). config = { method, appId, appName, htmlUrl,
 *    clientId, installations[] }; the secret is a JSON bundle { pem, clientSecret,
 *    webhookSecret }. Repo access and clone tokens are minted per installation.
 *    This is the path the future build/webhook system builds on.
 */

import { appsIn, type RepoApp } from "@/lib/deploy/repo-apps";
import { readStack, STACK_FILE_NAMES, type StackInput } from "@/lib/deploy/stack-file";
import { createHmac, createSign, timingSafeEqual } from "node:crypto";
import * as scoping from "@/lib/github-installation-scope";
import {
    getIntegrationSecret,
    getIntegrationState,
    upsertIntegration
} from "./integration-service";
import {
    CONFIG_FILES,
    detectBuild,
    importDeployConfig,
    importedAnything,
    LANGUAGE_FILES,
    type ImportedConfig,
    type PackageManifest
} from "@polaris/deploy";

const PROVIDER = "github";
const API = "https://api.github.com";

export interface GithubStatus {
    connected: boolean;
    method: "pat" | "app" | null;
    login: string | null;
    /** App method: the accounts/orgs the app is installed on. */
    installations: string[];
    /** App method: the app's GitHub page, for the Install button. */
    htmlUrl: string | null;
}

export interface GithubRepo {
    /** owner/name */
    fullName: string;
    defaultBranch: string;
    private: boolean;
}

interface Installation {
    id: number;
    login: string;
    /** The permissions this installation was granted, as GitHub reports them.
     *  Recorded so Polaris can say which capability is missing before a call
     *  fails, rather than surfacing a bare 403. Absent on rows written before
     *  runner support existed; a refresh fills them in. */
    permissions?: Record<string, string>;
    /** "Organization" or "User", which decides whether org-level runner
     *  registration is even possible for it. */
    accountType?: string;
}

interface AppSecrets {
    appId: string;
    pem: string;
    clientSecret?: string;
    webhookSecret?: string;
}

/** Common headers for a token-authenticated GitHub REST call. */
function apiHeaders(token: string): HeadersInit {
    return {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "polaris"
    };
}

/** Headers for a call that also works signed out. The stored credentials are used
 *  when there are any, which both reaches private repositories and lifts the far
 *  lower anonymous rate limit. */
function optionalAuthHeaders(token: string | null): HeadersInit {
    if (token) return apiHeaders(token);
    return {
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "polaris"
    };
}

// --- Personal Access Token method ------------------------------------------
//
// No longer something an administrator can connect: a personal token speaks for
// one person, and connecting one instance-wide let everybody here list and clone
// that person's repositories. People connect their own under Connected accounts.
// What remains is the reader, so a token connected before that stays usable
// until it has been handed back to its owner (see adopt-github-pat).

/** The stored PAT (pat method only), or null. */
async function getPatToken(): Promise<string | null> {
    const state = await getIntegrationState(PROVIDER);
    if (state?.config.method !== "pat") return null;
    return getIntegrationSecret(PROVIDER);
}

// --- GitHub App method ------------------------------------------------------

/** Sign a short-lived app JWT (RS256) as required for app-level GitHub calls. */
function appJwt(appId: string, pem: string): string {
    const now = Math.floor(Date.now() / 1000);
    const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT" })).toString("base64url");
    // iat backdated 60s to tolerate clock skew; GitHub caps exp at 10 minutes.
    const payload = Buffer.from(
        JSON.stringify({ iat: now - 60, exp: now + 540, iss: appId })
    ).toString("base64url");
    const data = `${header}.${payload}`;
    const signature = createSign("RSA-SHA256").update(data).sign(pem).toString("base64url");
    return `${data}.${signature}`;
}

/** The app id + private key bundle (app method only), or null. */
async function getAppSecrets(): Promise<AppSecrets | null> {
    const state = await getIntegrationState(PROVIDER);
    if (state?.config.method !== "app") return null;
    const raw = await getIntegrationSecret(PROVIDER);
    if (!raw) return null;
    let parsed: { pem?: string; clientSecret?: string; webhookSecret?: string };
    try {
        parsed = JSON.parse(raw);
    } catch {
        return null;
    }
    const appId = String(state.config.appId ?? "");
    if (!parsed.pem || !appId) return null;
    return {
        appId,
        pem: parsed.pem,
        clientSecret: parsed.clientSecret,
        webhookSecret: parsed.webhookSecret
    };
}

/** GitHub answered with a status that is not a success. */
export class GitHubStatusError extends Error {
    constructor(
        readonly status: number,
        message: string
    ) {
        super(message);
        this.name = "GitHubStatusError";
    }
}

/** Mint a short-lived installation access token used to reach that installation's repos. */
async function installationToken(
    installationId: number,
    appId: string,
    pem: string,
    scope?: scoping.InstallationScope
): Promise<string> {
    const scoped = scoping.installationTokenBody(scope);
    const res = await fetch(`${API}/app/installations/${installationId}/access_tokens`, {
        method: "POST",
        headers: scoped
            ? { ...apiHeaders(appJwt(appId, pem)), "Content-Type": "application/json" }
            : apiHeaders(appJwt(appId, pem)),
        ...(scoped ? { body: scoped } : {}),
        cache: "no-store"
    });
    if (!res.ok)
        throw new GitHubStatusError(
            res.status,
            `GitHub returned ${res.status} minting an installation token`
        );
    const body = (await res.json()) as { token?: string };
    if (!body.token) throw new Error("GitHub did not return an installation token");
    return body.token;
}

/** Every account/org the app is installed on. Validates the pem (it signs the JWT). */
async function fetchInstallations(appId: string, pem: string): Promise<Installation[]> {
    const res = await fetch(`${API}/app/installations?per_page=100`, {
        headers: apiHeaders(appJwt(appId, pem)),
        cache: "no-store"
    });
    if (res.status === 401)
        throw new Error("GitHub rejected the app credentials (check the App ID and private key)");
    if (!res.ok) throw new Error(`GitHub returned ${res.status} listing installations`);
    const body = (await res.json()) as Array<{
        id: number;
        account?: { login?: string; type?: string };
        permissions?: Record<string, string>;
    }>;
    return body.map((row) => ({
        id: row.id,
        login: row.account?.login ?? "",
        permissions: row.permissions ?? {},
        accountType: row.account?.type
    }));
}

/**
 * What the App ITSELF currently asks for, as GitHub holds it.
 *
 * Not the same question as what an installation was granted, and the difference
 * is the one this whole area kept getting wrong. `APP_PERMISSIONS` is the set
 * Polaris wants; it is sent once, in the manifest that creates the App, and
 * GitHub publishes no way to change it afterwards - not by API, not by any URL
 * that accepts one. Only the App's owner can, by hand, on the App's own settings
 * page.
 *
 * So an App created before a permission was added to that list does not request
 * it, no installation is holding a request for it, and there is nothing anywhere
 * for anybody to accept. Polaris said "so-and-so has not granted Deployments"
 * and sent people to a page with no Review request on it, every few minutes,
 * forever. Reading this is what tells the two apart.
 */
async function fetchAppPermissions(
    appId: string,
    pem: string
): Promise<{ permissions: Record<string, string>; events: string[] | null } | null> {
    try {
        const res = await fetch(`${API}/app`, {
            headers: apiHeaders(appJwt(appId, pem)),
            cache: "no-store"
        });
        if (!res.ok) return null;
        const body = (await res.json()) as {
            permissions?: Record<string, string>;
            events?: unknown;
        };
        if (!body.permissions) return null;
        const events = Array.isArray(body.events)
            ? body.events.filter((event): event is string => typeof event === "string")
            : null;
        return { permissions: body.permissions, events };
    } catch {
        // Unknown, which every reader below treats as "assume the App asks for
        // everything" - the state things were in before this existed, and the one
        // that cannot invent a step for somebody to take.
        return null;
    }
}

/** Where GitHub sends somebody back after they authorize Polaris as themselves.
 *  Registered on the app at creation, because a user authorization with no
 *  callback registered is one GitHub refuses. */
export function githubLinkCallbackUrl(baseUrl: string): string {
    return `${baseUrl}/api/integrations/github/link/callback`;
}

/** The single webhook URL a GitHub App has. Everything Polaris listens for arrives
 *  here: push drives auto-deploy, workflow_job tells the runner pools which
 *  repository has work waiting, and the rest are what start an agent run. */
export function githubWebhookUrl(baseUrl: string): string {
    return `${baseUrl}/api/deploy/github/webhook`;
}

/**
 * The manifest describing the app GitHub will create for this Polaris instance.
 *
 * Two addresses, because two different parties follow them. `origin` is where the
 * administrator's browser is right now, so it is what the redirect back has to land
 * on - that is the only host the CSRF cookie was set for. `publicUrl` is where
 * GitHub's own servers can reach this instance, and it is null on a LAN-only one.
 *
 * A webhook URL GitHub cannot resolve does not merely sit idle: GitHub validates it
 * while reading the manifest and refuses the whole thing ("Hook url is not supported
 * because it isn't reachable over the public Internet"), so no app is created at all.
 * The subscription is therefore declared only when there is a public address. Without
 * one the app is created with no webhook, which is what a LAN install can have: Deploy
 * and the runner pools already poll, and the URL can be filled in on GitHub once the
 * instance has a domain.
 */
export function buildAppManifest(input: {
    name: string;
    origin: string;
    publicUrl: string | null;
    linkOrigin?: string | null;
}): Record<string, unknown> {
    const { name, origin, publicUrl, linkOrigin } = input;
    // Where a person is returned to after linking their own GitHub account to their
    // Polaris one, which is what lets a runner pool serve "these people's
    // repositories" without anybody typing a login for them. Every address that
    // round trip can run on is registered, because GitHub refuses a callback it was
    // not told about: the one this app is being created from, the one the internet
    // reaches this instance at, and the one linking actually uses - which is the
    // deployment's own address rather than whichever name this browser is on.
    const callbacks: string[] = [];
    for (const address of [origin, publicUrl, linkOrigin]) {
        const callback = address ? githubLinkCallbackUrl(address) : null;
        if (callback && !callbacks.includes(callback)) callbacks.push(callback);
    }
    return {
        name,
        url: publicUrl ?? origin,
        callback_urls: callbacks,
        ...(publicUrl
            ? {
                  hook_attributes: { url: githubWebhookUrl(publicUrl), active: true },
                  default_events: [...APP_EVENTS]
              }
            : {}),
        redirect_url: `${origin}/api/integrations/github/callback`,
        setup_url: `${origin}/api/integrations/github/callback`,
        setup_on_update: true,
        public: false,
        default_permissions: { ...APP_PERMISSIONS }
    };
}

/**
 * What the App asks for, and why each one is here.
 *
 * Deploy needed two read permissions. An agent works inside the repository, so it
 * needs to write what it is there to produce, and nothing beyond that: there is
 * no administration, no member management and no access to another installation.
 *
 * Widening this list does not widen an App that already exists. GitHub requires
 * the owner to accept new permissions, which is why `missingAppPermissions`
 * exists and why Integrations surfaces the gap instead of letting a dispatch fail
 * with a bare 403.
 */
export const APP_PERMISSIONS: Readonly<Record<string, string>> = {
    // Read the repository, and write the branches an agent pushes.
    contents: "write",
    metadata: "read",
    // Open pull requests, review them, and comment on them.
    pull_requests: "write",
    // Triage issues and answer them.
    issues: "write",
    // Dispatch the workflow a run happens in, and read its logs when CI fails.
    actions: "write",
    // Post the run-status check a pull request shows while a run is in flight.
    checks: "write",
    // Announce a deploy on the commit it came from, so the repository shows what
    // Polaris is doing with it the way it shows Vercel and Railway.
    deployments: "write",
    // Put a deploy's line in the commit's checks with a Details link that opens
    // Polaris. A check run's Details always opens GitHub's own page for the run,
    // with Polaris one more click away; a commit status links straight to its
    // target, which is how Vercel's and Railway's rows go to them.
    statuses: "write",
    // Write the workflow file itself. GitHub gates this separately from contents.
    workflows: "write",
    // Register self-hosted runners on a repository, which is what a runner pool
    // is. Asked for here rather than left to the operator because the alternative
    // was an instruction nobody could follow: the screen said "grant
    // Administration: Read and write", and GitHub never offers a permission the
    // App does not request - it would have to be added to the App first. The
    // narrower `organization_self_hosted_runners` covers organizations only, and
    // most installs are on a user account where it does not apply.
    administration: "write"
};

// Deliberately absent: `secrets`. A run gets its provider key from this instance
// over its authenticated run-context call, not from a copy written into the
// repository. That keeps one place to rotate a key, leaves no copy behind on a
// repository somebody later disables, and costs the App one less permission.

/** Events the App subscribes to. Everything an agent can be started by, plus the
 *  two Deploy and Runners already relied on. */
export const APP_EVENTS: readonly string[] = [
    "push",
    "workflow_job",
    "workflow_run",
    "issues",
    "issue_comment",
    "pull_request",
    "pull_request_review",
    "pull_request_review_comment",
    "check_suite"
];

/**
 * Permissions this installation was never granted, in the order they are declared.
 *
 * GitHub reports what it granted, so this compares against what the App now asks
 * for. `write` satisfies a `read` requirement; nothing else does. An installation
 * with no recorded permissions is treated as complete rather than broken: those
 * rows predate the recording, and a refresh fills them in.
 */
export function missingAppPermissions(granted: Record<string, string>): string[] {
    if (Object.keys(granted).length === 0) return [];
    return Object.entries(APP_PERMISSIONS)
        .filter(([name, needed]) => {
            const held = granted[name];
            if (!held) return true;
            return needed === "write" && held !== "write";
        })
        .map(([name]) => name);
}

/** Where the manifest form POSTs to create the app under the user's account. */
export const GITHUB_APP_NEW_URL = "https://github.com/settings/apps/new";

/**
 * Exchange the temporary code from the manifest redirect for the created app's
 * credentials and store them. Returns the app page URL so the caller can send the
 * user to install it.
 */
export async function exchangeManifestCode(code: string): Promise<{ htmlUrl: string }> {
    const res = await fetch(`${API}/app-manifests/${encodeURIComponent(code)}/conversions`, {
        method: "POST",
        headers: {
            Accept: "application/vnd.github+json",
            "User-Agent": "polaris",
            "X-GitHub-Api-Version": "2022-11-28"
        },
        cache: "no-store"
    });
    if (!res.ok) throw new Error(`GitHub returned ${res.status} creating the app`);
    const body = (await res.json()) as {
        id: number;
        slug: string;
        name: string;
        client_id: string;
        client_secret: string;
        webhook_secret: string | null;
        pem: string;
        html_url: string;
    };
    await upsertIntegration(PROVIDER, {
        enabled: true,
        config: {
            method: "app",
            appId: String(body.id),
            appSlug: body.slug,
            appName: body.name,
            htmlUrl: body.html_url,
            clientId: body.client_id,
            installations: []
        },
        secret: JSON.stringify({
            pem: body.pem,
            clientSecret: body.client_secret,
            webhookSecret: body.webhook_secret ?? undefined
        })
    });
    return { htmlUrl: body.html_url };
}

/** Connect an existing GitHub App by its id + private key (validated by listing installations). */
export async function connectGithubApp(input: {
    appId: string;
    pem: string;
    appName?: string;
    htmlUrl?: string;
    clientId?: string;
    clientSecret?: string;
    webhookSecret?: string;
}): Promise<{ installations: number }> {
    const appId = input.appId.trim();
    const pem = input.pem.trim();
    if (!appId || !pem) throw new Error("An App ID and private key are required");
    const installations = await fetchInstallations(appId, pem);
    await upsertIntegration(PROVIDER, {
        enabled: true,
        config: {
            method: "app",
            appId,
            appName: input.appName?.trim() || `App ${appId}`,
            htmlUrl: input.htmlUrl,
            clientId: input.clientId?.trim() || undefined,
            installations
        },
        secret: JSON.stringify({
            pem,
            clientSecret: input.clientSecret,
            webhookSecret: input.webhookSecret
        })
    });
    return { installations: installations.length };
}

// --- Authorizing as a person, rather than as the installation ----------------

/**
 * The app's OAuth client, which is what lets somebody prove to Polaris which
 * GitHub account is theirs. Present only for the App method, and only when the app
 * was created through Polaris or its client credentials were pasted in - an app
 * connected with nothing but an id and a private key can act on repositories but
 * cannot ask anybody who they are.
 */
export async function getGithubUserAuth(): Promise<{
    clientId: string;
    clientSecret: string;
} | null> {
    const state = await getIntegrationState(PROVIDER);
    if (state?.config.method !== "app") return null;
    const clientId = typeof state.config.clientId === "string" ? state.config.clientId : "";
    const secrets = await getAppSecrets();
    if (!clientId || !secrets?.clientSecret) return null;
    return { clientId, clientSecret: secrets.clientSecret };
}

/** One GitHub account, as GitHub describes it to a token issued for that person. */
export interface GithubAccount {
    /** GitHub's numeric id. The identity that survives a rename. */
    id: number;
    login: string;
    /** The display name the person set on GitHub, when they set one. */
    name?: string | null;
    avatarUrl: string | null;
    /** The account's public address, when it has one. GitHub only lets a verified
     *  address be published, so this is one GitHub has proved - but most accounts
     *  publish none, which is why nothing here depends on it. */
    email: string | null;
}

/** A user-to-server token, as GitHub issues it. The refresh token and expiry are
 *  present only when the app was set to expire user tokens; without them the
 *  access token simply keeps working. */
export interface GithubUserToken {
    accessToken: string;
    refreshToken?: string;
    /** Epoch milliseconds the access token stops being accepted at. */
    expiresAt?: number;
    scope: string;
}

/**
 * Turn the code GitHub handed back into the account that authorized it, and the
 * token that speaks for them.
 *
 * The token is kept, unlike before: it is what lists the repositories that
 * person - and nobody else on this Polaris - can reach. Acting on those
 * repositories is still done with the installation's own credentials, so a
 * build keeps working after somebody's token expires.
 */
export async function authorizeGithubUser(
    code: string,
    redirectUri: string
): Promise<{ account: GithubAccount; token: GithubUserToken }> {
    const auth = await getGithubUserAuth();
    if (!auth) throw new Error("This GitHub connection cannot verify accounts");

    const token = await exchangeUserToken(auth, {
        code,
        redirect_uri: redirectUri,
        grant_type: "authorization_code"
    });
    return { account: await readGithubAccount(token.accessToken), token };
}

/**
 * Trade a refresh token for a fresh access token. Only apps set to expire user
 * tokens ever reach this; the rest hold one that keeps working.
 */
export async function refreshGithubUserToken(refreshToken: string): Promise<GithubUserToken> {
    const auth = await getGithubUserAuth();
    if (!auth) throw new Error("This GitHub connection cannot refresh accounts");
    return exchangeUserToken(auth, { refresh_token: refreshToken, grant_type: "refresh_token" });
}

/** The account a user token speaks for. */
export async function readGithubAccount(token: string): Promise<GithubAccount> {
    const res = await fetch(`${API}/user`, { headers: apiHeaders(token), cache: "no-store" });
    if (res.status === 401) throw new Error("GitHub rejected the token (unauthorized)");
    if (!res.ok) throw new Error(`GitHub returned ${res.status} reading the account`);
    const body = (await res.json()) as {
        id?: number;
        login?: string;
        name?: string | null;
        avatar_url?: string;
        email?: string | null;
    };
    if (typeof body.id !== "number" || !body.login)
        throw new Error("GitHub did not return an account");
    return {
        id: body.id,
        login: body.login,
        name: typeof body.name === "string" && body.name.trim() ? body.name.trim() : null,
        avatarUrl: body.avatar_url ?? null,
        email:
            typeof body.email === "string" && body.email.includes("@")
                ? body.email.trim().toLowerCase()
                : null
    };
}

async function exchangeUserToken(
    auth: { clientId: string; clientSecret: string },
    fields: Record<string, string>
): Promise<GithubUserToken> {
    const exchange = await fetch("https://github.com/login/oauth/access_token", {
        method: "POST",
        headers: {
            Accept: "application/json",
            "content-type": "application/json",
            "User-Agent": "polaris"
        },
        body: JSON.stringify({
            ...fields,
            client_id: auth.clientId,
            client_secret: auth.clientSecret
        }),
        cache: "no-store"
    });
    if (!exchange.ok) throw new Error(`GitHub returned ${exchange.status} verifying the account`);
    const granted = (await exchange.json()) as {
        access_token?: string;
        refresh_token?: string;
        expires_in?: number;
        scope?: string;
        error_description?: string;
        error?: string;
    };
    if (!granted.access_token) {
        throw new Error(
            granted.error_description ?? granted.error ?? "GitHub declined the authorization"
        );
    }
    return {
        accessToken: granted.access_token,
        refreshToken: granted.refresh_token,
        // A minute of headroom, so a token is never spent on the request that
        // discovers it has just expired.
        ...(granted.expires_in
            ? { expiresAt: Date.now() + granted.expires_in * 1000 - 60_000 }
            : {}),
        scope: granted.scope ?? ""
    };
}

/** Refresh the stored installation list (call after the user installs the app). */
export async function refreshInstallations(): Promise<void> {
    const secrets = await getAppSecrets();
    if (!secrets) return;
    const installations = await fetchInstallations(secrets.appId, secrets.pem);
    // Read alongside, on the same schedule and from the same credentials: an App
    // widened by hand on GitHub has to stop being reported as un-widened here
    // without anybody pressing anything, exactly as an acceptance does.
    const app = await fetchAppPermissions(secrets.appId, secrets.pem);
    const state = await getIntegrationState(PROVIDER);
    await upsertIntegration(PROVIDER, {
        config: {
            ...(state?.config ?? {}),
            installations,
            // Left alone rather than written as null when GitHub could not be
            // asked: a blink must not read as an App that requests nothing.
            ...(app ? { appPermissions: app.permissions } : {}),
            // The events it subscribes to, so a screen that relies on one can say
            // when it is off - Deploy's "Wait for CI" listens for check_suite.
            ...(app?.events ? { appEvents: app.events } : {})
        }
    });
}

// --- Shared surface ---------------------------------------------------------

/** Public connection state for the UI (never exposes secrets). */
export async function getGithubStatus(): Promise<GithubStatus> {
    const state = await getIntegrationState(PROVIDER);
    if (!state?.hasSecret)
        return { connected: false, method: null, login: null, installations: [], htmlUrl: null };
    if (state.config.method === "app") {
        const installs = Array.isArray(state.config.installations)
            ? (state.config.installations as Installation[])
            : [];
        return {
            connected: true,
            method: "app",
            login: typeof state.config.appName === "string" ? state.config.appName : null,
            installations: installs.map((row) => row.login).filter(Boolean),
            htmlUrl: typeof state.config.htmlUrl === "string" ? state.config.htmlUrl : null
        };
    }
    return {
        connected: true,
        method: "pat",
        login: typeof state.config.login === "string" ? state.config.login : null,
        installations: [],
        htmlUrl: null
    };
}

/**
 * The App installations as last recorded, with the permissions each was granted.
 * Runner registration reads these to say which capability is missing before it
 * makes a call that would 403. Empty for the PAT method, which has no
 * installations.
 */
export async function listGithubInstallations(): Promise<
    Array<{ login: string; accountType?: string; permissions: Record<string, string> }>
> {
    const state = await getIntegrationState(PROVIDER);
    if (state?.config.method !== "app") return [];
    const installs = Array.isArray(state.config.installations)
        ? (state.config.installations as Installation[])
        : [];
    return installs.map((install) => ({
        login: install.login,
        accountType: install.accountType,
        permissions: install.permissions ?? {}
    }));
}

export interface GithubPermissionGap {
    /** Installations that have not accepted everything the App now asks for,
     *  each with the page its owner accepts them on - null where the account
     *  type was never recorded and neither of GitHub's two paths is known to
     *  apply. The gap is still reported; only the link is missing. */
    installations: Array<{ login: string; missing: string[]; reviewUrl: string | null }>;
    /** Where to send somebody when there is no single installation to point at.
     *  Re-running the install prompts for the current permission set, which is
     *  the same acceptance by another route. */
    reviewUrl: string | null;
    /**
     * Permissions the APP does not yet ask GitHub for.
     *
     * The step before every other one, and the one that was missing. Nothing an
     * installation's owner does can grant a permission the App does not request:
     * GitHub shows them no Review request, because there is no request. Until
     * this is empty, the installation rows below are unreachable and saying
     * "so-and-so has not granted Deployments" is telling somebody to press a
     * button that is not on their screen.
     *
     * Empty when the App asks for everything, and also when GitHub could not be
     * asked - an unknown is not a gap.
     */
    appMissing: string[];
    /** Where the App's owner adds them, which is the only place they can be
     *  added. Null for the PAT method and for an App whose name was not kept. */
    appPermissionsUrl: string | null;
}

/**
 * Where an installation's owner accepts a pending permission request.
 *
 * Not on the App's own page: `https://github.com/apps/<slug>` is the public
 * listing and has no `/permissions/update` under it, so linking there was a 404
 * for everybody who followed it. The request is held against the *installation*,
 * and the installation lives in the account's settings - which is a different
 * path for a user and for an organization.
 */
function installationSettingsUrl(
    installation: Installation,
    htmlUrl: string | null
): string | null {
    if (installation.accountType === "Organization") {
        return `https://github.com/organizations/${installation.login}/settings/installations/${installation.id}`;
    }
    if (installation.accountType === "User") {
        return `https://github.com/settings/installations/${installation.id}`;
    }
    // Written before the type was recorded, so which of the two paths applies is
    // unknown. Guessing produces another 404; re-running the install prompts for
    // the same acceptance and is right either way. `htmlUrl` is the App's own
    // page and is derived from its slug where it was never stored, so this only
    // comes back null for a deployment that has neither - which is a deployment
    // with no App at all.
    return htmlUrl ? `${htmlUrl}/installations/new` : null;
}

/**
 * The App's own page, from whatever the connection recorded.
 *
 * Stored as `htmlUrl` since the App was created here, but an older connection
 * has only the slug - and the slug is enough, because GitHub's address for an
 * App is its name. Worth deriving rather than giving up on: this is the one
 * value every fallback link below is built out of, and a row with no link at all
 * is a row telling somebody to go and find a page it will not name.
 */
function appPageUrl(config: Record<string, unknown>): string | null {
    const htmlUrl = typeof config.htmlUrl === "string" ? config.htmlUrl : "";
    if (htmlUrl) return htmlUrl.replace(/\/+$/, "");
    const slug = typeof config.appSlug === "string" ? config.appSlug : "";
    return slug ? `https://github.com/apps/${slug}` : null;
}

/**
 * Installations still running on an older permission set.
 *
 * An App that gains a permission does not gain it on anything it is already
 * installed on: GitHub holds the request until the owner accepts it. Until they
 * do, every call needing the new permission fails with a 403 that names nothing,
 * on a screen that had no reason to expect it. So the gap is reported where the
 * App is managed, before anybody enables a repository against it.
 */
export async function githubPermissionGap(): Promise<GithubPermissionGap> {
    const state = await getIntegrationState(PROVIDER);
    if (state?.config.method !== "app") {
        return { installations: [], reviewUrl: null, appMissing: [], appPermissionsUrl: null };
    }
    const installs = Array.isArray(state.config.installations)
        ? (state.config.installations as Installation[])
        : [];
    const htmlUrl = appPageUrl(state.config);
    const gaps = installs
        .map((install) => ({
            login: install.login,
            missing: missingAppPermissions(install.permissions ?? {}),
            reviewUrl: installationSettingsUrl(install, htmlUrl)
        }))
        // Only the gap decides whether a row belongs here. It used to have to
        // carry a link as well, so an installation recorded before the account
        // type was - the one case with no derivable URL - was dropped from the
        // gap and its refusals went unexplained. A row with nowhere to point is
        // still a row somebody has to be told about.
        .filter((row) => row.missing.length > 0);

    const asked =
        state.config.appPermissions && typeof state.config.appPermissions === "object"
            ? (state.config.appPermissions as Record<string, string>)
            : null;

    return {
        installations: gaps,
        // One installation has a page of its own; several have no single page, so
        // the install flow stands in - it prompts for the current permission set,
        // which accepts the same request.
        reviewUrl:
            gaps.length === 1 && gaps[0]?.reviewUrl
                ? gaps[0].reviewUrl
                : htmlUrl
                  ? `${htmlUrl}/installations/new`
                  : null,
        // Null means GitHub was never asked, or could not be. Reported as no gap:
        // an unknown must not put a step in front of somebody.
        appMissing: asked ? missingAppPermissions(asked) : [],
        appPermissionsUrl: appPermissionsUrl(state.config)
    };
}

/**
 * The App's install page, where the person picks the account or organization
 * to install it on (or asks an organization owner to). Null when this Polaris
 * has no App to install.
 */
export async function githubAppInstallUrl(): Promise<string | null> {
    const state = await getIntegrationState(PROVIDER);
    const page = state ? appPageUrl(state.config) : null;
    return page ? `${page}/installations/new` : null;
}

/** How long the App's visibility is kept: it changes only when its owner flips it. */
const VISIBILITY_TTL_MS = 60_000;
let visibility: { at: number; slug: string; public: boolean } | null = null;

/**
 * Whether the App may be installed on accounts other than the one that created
 * it. A private App ("Only on this account") can only ever be installed there:
 * GitHub's install page for anybody else jumps straight to the owner's existing
 * installation, so "Install Polaris on <org>" leads nowhere until it is public.
 *
 * Asked anonymously, because that is the question: GitHub answers
 * `GET /apps/<slug>` without credentials for a public App and 404 for a private
 * one (docs.github.com, rest/apps/apps#get-an-app). Null when there is no App or
 * GitHub could not be asked - an unknown is not reported as a step.
 */
export async function githubAppIsPublic(): Promise<boolean | null> {
    const state = await getIntegrationState(PROVIDER);
    const slug = typeof state?.config.appSlug === "string" ? state.config.appSlug : "";
    if (!slug) return null;
    if (visibility && visibility.slug === slug && Date.now() - visibility.at < VISIBILITY_TTL_MS)
        return visibility.public;
    try {
        const response = await fetch(`https://api.github.com/apps/${encodeURIComponent(slug)}`, {
            headers: {
                Accept: "application/vnd.github+json",
                "X-GitHub-Api-Version": "2022-11-28",
                "User-Agent": "polaris"
            },
            cache: "no-store",
            signal: AbortSignal.timeout(10_000)
        });
        if (response.status !== 200 && response.status !== 404) return null;
        visibility = { at: Date.now(), slug, public: response.status === 200 };
        return visibility.public;
    } catch {
        return null;
    }
}

/** Where the App's owner makes it public: its Advanced settings on GitHub. */
export async function githubAppVisibilityUrl(): Promise<string | null> {
    const state = await getIntegrationState(PROVIDER);
    const slug = typeof state?.config.appSlug === "string" ? state.config.appSlug : "";
    return slug ? `https://github.com/settings/apps/${slug}/advanced` : null;
}

/**
 * Whether the App can read the checks on `owner`'s repositories, which is what
 * Deploy's "Wait for CI" reads, and whether GitHub tells it when they finish.
 *
 * Only what was recorded: an unknown answers "ok", because an unknown must not
 * put a step in front of somebody. Null for an instance without an App (a
 * personal token reads checks with the repository scope it already has).
 */
export async function githubChecksAccess(owner: string): Promise<{
    /** "app": the App does not ask for Checks; "install": the installation on
     *  `owner` has not accepted it; "events": both are fine, but the App does not
     *  subscribe to check suites, so results arrive by polling. */
    gap: "app" | "install" | "events" | null;
    url: string | null;
} | null> {
    const state = await getIntegrationState(PROVIDER);
    if (state?.config.method !== "app") return null;
    const asked =
        state.config.appPermissions && typeof state.config.appPermissions === "object"
            ? (state.config.appPermissions as Record<string, string>)
            : null;
    if (asked && Object.keys(asked).length > 0 && !asked.checks) {
        return { gap: "app", url: appPermissionsUrl(state.config) };
    }
    const installs = Array.isArray(state.config.installations)
        ? (state.config.installations as Installation[])
        : [];
    const install = installs.find((row) => row.login.toLowerCase() === owner.toLowerCase());
    const granted = install?.permissions ?? {};
    if (install && Object.keys(granted).length > 0 && !granted.checks) {
        return { gap: "install", url: installationSettingsUrl(install, appPageUrl(state.config)) };
    }
    const events = Array.isArray(state.config.appEvents)
        ? (state.config.appEvents as unknown[])
        : null;
    if (events && !events.includes("check_suite")) {
        return { gap: "events", url: appPermissionsUrl(state.config) };
    }
    return { gap: null, url: null };
}

/** Where the App's own requested permissions are edited. Built from the slug,
 *  because GitHub's address for an App is its name. */
function appPermissionsUrl(config: Record<string, unknown>): string | null {
    const slug = typeof config.appSlug === "string" ? config.appSlug : "";
    return slug ? `https://github.com/settings/apps/${slug}/permissions` : null;
}

/**
 * The login people write to address the App, without the `[bot]` suffix GitHub
 * appends to the account it creates for it.
 *
 * Instance-specific: the App is named when it is created, so nothing that matches
 * a mention may be a constant. Null for the PAT method, which has no App and
 * therefore nothing to address.
 */
export async function githubAppHandle(): Promise<string | null> {
    const state = await getIntegrationState(PROVIDER);
    if (state?.config.method !== "app") return null;
    const slug = typeof state.config.appSlug === "string" ? state.config.appSlug : null;
    return slug || null;
}

/** Forget the GitHub connection and its secret(s). */
export async function disconnectGithub(): Promise<void> {
    await upsertIntegration(PROVIDER, { enabled: false, config: {}, secret: null });
}

/** Deduplicate repos by full name, keeping first seen. */
function dedupeRepos(repos: GithubRepo[]): GithubRepo[] {
    const seen = new Set<string>();
    const unique: GithubRepo[] = [];
    for (const repo of repos) {
        if (seen.has(repo.fullName)) continue;
        seen.add(repo.fullName);
        unique.push(repo);
    }
    return unique;
}

function toRepo(row: { full_name: string; default_branch: string; private: boolean }): GithubRepo {
    return {
        fullName: row.full_name,
        defaultBranch: row.default_branch || "main",
        private: row.private
    };
}

/** Most pages a list follows: 1,000 entries at GitHub's page size, a bound so
 *  an account with an unusual number of repositories cannot hold a request open. */
const LIST_PAGE_LIMIT = 10;

/** The `rel="next"` address of a GitHub `Link` header, or null on the last page. */
export function nextPageUrl(link: string | null): string | null {
    if (!link) return null;
    for (const part of link.split(",")) {
        const match = /<([^>]+)>\s*;\s*rel="next"/.exec(part);
        if (match?.[1]?.startsWith(`${API}/`)) return match[1];
    }
    return null;
}

/**
 * Every page of a GitHub list, following its `Link` header up to
 * `LIST_PAGE_LIMIT` pages. `read` takes one page's body to its entries; the
 * first page's failure is thrown, a later one ends the list where it is.
 */
async function readAllPages<T>(
    first: string,
    token: string,
    read: (body: unknown) => T[],
    what: string
): Promise<T[]> {
    const out: T[] = [];
    let url: string | null = first;
    for (let page = 0; url && page < LIST_PAGE_LIMIT; page++) {
        const res: Response = await fetch(url, { headers: apiHeaders(token), cache: "no-store" });
        if (!res.ok) {
            if (page > 0) break;
            if (res.status === 401) throw new Error("GitHub rejected the token (unauthorized)");
            throw new Error(`GitHub returned ${res.status} listing ${what}`);
        }
        out.push(...read(await res.json()));
        url = nextPageUrl(res.headers.get("link"));
    }
    return out;
}

type RepoRow = { full_name: string; default_branch: string; private: boolean };

/**
 * Repositories a personal access token reaches, most-recently-pushed first:
 * the ones it owns, collaborates on and reaches through its organizations,
 * every page of them.
 */
export async function listReposForPat(token: string): Promise<GithubRepo[]> {
    const url = `${API}/user/repos?per_page=100&sort=pushed&affiliation=owner,collaborator,organization_member`;
    const rows = await readAllPages(
        url,
        token,
        (body) => (Array.isArray(body) ? (body as RepoRow[]) : []),
        "repositories"
    );
    return dedupeRepos(rows.map(toRepo));
}

/**
 * Repositories a person reaches through this app, asked as them.
 *
 * This is the answer that differs per account and the reason user tokens are
 * kept at all: GitHub intersects what the app was installed on with what that
 * person can see, so somebody who is not on an organization never learns its
 * repositories exist - which listing them with the app's own credentials would
 * have told them.
 */
export async function listReposForUserToken(token: string): Promise<GithubRepo[]> {
    const installs = await readAllPages(
        `${API}/user/installations?per_page=100`,
        token,
        (body) => (body as { installations?: Array<{ id: number }> }).installations ?? [],
        "installations"
    );
    const repos: GithubRepo[] = [];
    for (const install of installs) {
        // One installation GitHub will not list is skipped, not the whole answer.
        const listed = await readAllPages(
            `${API}/user/installations/${install.id}/repositories?per_page=100`,
            token,
            (body) => (body as { repositories?: RepoRow[] }).repositories ?? [],
            "repositories"
        ).catch(() => []);
        repos.push(...listed.map(toRepo));
    }
    return dedupeRepos(repos);
}

/**
 * Every repository one account owns, as far as this connection can see it.
 *
 * Where the App is installed on that account this is the installation's own list,
 * which includes the private repositories it was given. Otherwise it falls back to
 * the account's public repositories, authenticated when there are credentials only
 * because the rate limit is higher - the answer is the same either way.
 *
 * Ordered most recently pushed first and capped, so a scope pointed at an account
 * with hundreds of repositories takes the ones anybody is actually working in.
 *
 * `asToken` is the credential of whoever the scope names, when they have linked
 * one: their own account is the most accurate answer for "their repositories",
 * and it is used before the installation's.
 */
export async function listReposForOwner(
    login: string,
    limit = 100,
    asToken?: string | null
): Promise<GithubRepo[]> {
    const owner = login.trim();
    if (!owner) return [];

    if (asToken) {
        const mine = await listReposForUserToken(asToken).catch(() => null);
        if (mine) {
            const theirs = mine.filter(
                (repo) => repo.fullName.split("/")[0]?.toLowerCase() === owner.toLowerCase()
            );
            if (theirs.length > 0) return theirs.slice(0, limit);
        }
    }

    const state = await getIntegrationState(PROVIDER);

    if (state?.config.method === "app") {
        const secrets = await getAppSecrets();
        const installs = Array.isArray(state.config.installations)
            ? (state.config.installations as Installation[])
            : [];
        const install = installs.find((row) => row.login.toLowerCase() === owner.toLowerCase());
        if (secrets && install) {
            const token = await installationToken(install.id, secrets.appId, secrets.pem);
            const res = await fetch(`${API}/installation/repositories?per_page=100`, {
                headers: apiHeaders(token),
                cache: "no-store"
            });
            if (res.ok) {
                const body = (await res.json()) as {
                    repositories?: Array<{
                        full_name: string;
                        default_branch: string;
                        private: boolean;
                    }>;
                };
                return (body.repositories ?? [])
                    .filter(
                        (repo) =>
                            repo.full_name.split("/")[0]?.toLowerCase() === owner.toLowerCase()
                    )
                    .slice(0, limit)
                    .map((repo) => ({
                        fullName: repo.full_name,
                        defaultBranch: repo.default_branch || "main",
                        private: repo.private
                    }));
            }
        }
    }

    const res = await fetch(
        `${API}/users/${encodeURIComponent(owner)}/repos?per_page=100&type=owner&sort=pushed`,
        { headers: optionalAuthHeaders(await apiToken(owner)), cache: "no-store" }
    );
    if (!res.ok) return [];
    const body = (await res.json()) as Array<{
        full_name: string;
        default_branch: string;
        private: boolean;
        archived?: boolean;
    }>;
    return body
        .filter((repo) => repo.archived !== true)
        .slice(0, limit)
        .map((repo) => ({
            fullName: repo.full_name,
            defaultBranch: repo.default_branch || "main",
            private: repo.private
        }));
}

/**
 * One repository by name, or null when GitHub does not serve it to whoever is
 * asking - which is the same answer for "no such repository" and "private, and
 * not one of yours", exactly as GitHub reports it.
 *
 * The token is the caller's, never the instance's: resolving a name with shared
 * credentials would confirm the existence of a private repository to somebody who
 * cannot reach it, and then let them deploy it.
 */
export async function resolveGithubRepo(
    owner: string,
    repo: string,
    token: string | null
): Promise<GithubRepo | null> {
    const url = `${API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
    const res = await fetch(url, { headers: optionalAuthHeaders(token), cache: "no-store" });
    if (!res.ok) return null;
    const body = (await res.json()) as {
        full_name: string;
        default_branch: string;
        private: boolean;
    };
    return {
        fullName: body.full_name,
        defaultBranch: body.default_branch || "main",
        private: body.private
    };
}

/**
 * What a token turns out to be worth against one repository.
 *
 * Four answers rather than a boolean, because they are four different things to
 * go and do and the clone failure that prompts the question looks identical for
 * all of them: git asks for a username, is refused a terminal, and stops.
 */
export type RepoAccess =
    "reachable" | "token-refused" | "out-of-reach" | "sso-required" | "unknown";

/**
 * Ask GitHub about `owner/repo` as this token, and report which of the four it
 * is.
 *
 * Only ever asked after something has already gone wrong. GitHub deliberately
 * answers 404 rather than 403 for a repository a token may not see - it does not
 * confirm that private repositories exist - so "not there" and "not yours" are
 * one answer here, and the sentence built from it has to name both.
 */
export async function repoAccessFor(
    owner: string,
    repo: string,
    token: string
): Promise<RepoAccess> {
    const url = `${API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
    let res: Response;
    try {
        res = await fetch(url, { headers: apiHeaders(token), cache: "no-store" });
    } catch {
        return "unknown";
    }
    if (res.ok) return "reachable";
    if (res.status === 401) return "token-refused";
    // An organization with SAML on it names that in a header rather than in
    // anything the body says, and it is the one 403 with an answer of its own.
    if (res.status === 403)
        return res.headers.get("x-github-sso") ? "sso-required" : "out-of-reach";
    if (res.status === 404) return "out-of-reach";
    return "unknown";
}

/**
 * Public repositories matching a phrase, best match first. GitHub's search index
 * only covers public repositories however the call is authenticated, so private
 * ones are reached through the caller's own list instead; a token is still passed
 * because it triples the searches allowed per minute.
 */
export async function searchGithubRepos(
    query: string,
    token: string | null,
    limit = 8
): Promise<GithubRepo[]> {
    const term = query.trim();
    if (term.length < 2) return [];
    const url = `${API}/search/repositories?q=${encodeURIComponent(term)}&per_page=${limit}`;
    const res = await fetch(url, { headers: optionalAuthHeaders(token), cache: "no-store" });
    if (!res.ok) return [];
    const body = (await res.json()) as {
        items?: Array<{ full_name: string; default_branch: string; private: boolean }>;
    };
    return (body.items ?? []).map((item) => ({
        fullName: item.full_name,
        defaultBranch: item.default_branch || "main",
        private: item.private
    }));
}

/** An API token for REST calls scoped to `owner` (installation token for the App
 *  method, the PAT otherwise), or null when not connected / for a public call.
 *  Exported so sibling modules (runner registration) authenticate the same way
 *  instead of each learning which method is in use. */
export async function githubApiToken(owner?: string): Promise<string | null> {
    return apiToken(owner);
}

/**
 * An installation token for `owner`, or null when this instance is not connected
 * through a GitHub App.
 *
 * This is the only instance-wide credential anything acts on somebody else's
 * behalf with. An installation is a grant an administrator deliberately put on a
 * set of repositories, which a personal token connected to the same row is not -
 * so work with nobody watching uses this and never the token.
 */
export async function githubAppInstallationToken(
    owner?: string,
    /** Narrow the token to these repositories and permissions. A scoped request
     *  also never falls back to another account's installation: an owner the App
     *  is not installed on gets null. */
    scope?: scoping.InstallationScope
): Promise<string | null> {
    const state = await getIntegrationState(PROVIDER);
    if (!state?.hasSecret || state.config.method !== "app") return null;
    const secrets = await getAppSecrets();
    if (!secrets) return null;
    const installs = Array.isArray(state.config.installations)
        ? (state.config.installations as Installation[])
        : [];
    const inst = scope
        ? scoping.installationFor(installs, owner ?? "")
        : (owner && installs.find((row) => row.login.toLowerCase() === owner.toLowerCase())) ||
          installs[0];
    if (!inst) return null;
    const granted = scope
        ? { ...scope, permissions: scoping.withinGrant(scope.permissions, inst.permissions) }
        : undefined;
    return installationToken(inst.id, secrets.appId, secrets.pem, granted);
}

async function apiToken(owner?: string): Promise<string | null> {
    const state = await getIntegrationState(PROVIDER);
    if (!state?.hasSecret) return null;
    if (state.config.method === "app") return githubAppInstallationToken(owner);
    return getPatToken();
}

export interface RepoInspection {
    /** Path to a Dockerfile in the repo, or null if none was found. */
    dockerfile: string | null;
    /** Detected stack/framework (informational), or null. */
    framework: string | null;
    /** The build strategy to default to. */
    builder: "dockerfile" | "nixpacks";
    /** What the repository's own deploy files set, for the form to show before
     *  anything is created. Null when it has none. */
    imported: ImportedConfig | null;
    /** Its Compose files, the one closest to the top first. */
    stackFiles?: string[];
    /** The apps it holds in folders of their own, when there are several. */
    apps?: RepoApp[];
}

/** The most of one file read from a repository for detection. */
const REPO_FILE_LIMIT = 64 * 1024;

/** Every file and directory in a branch, by path. Empty on any API hiccup. */
async function repoTree(
    owner: string,
    repo: string,
    branch: string,
    headers: HeadersInit
): Promise<Map<string, "blob" | "tree">> {
    const entries = new Map<string, "blob" | "tree">();
    try {
        const res = await fetch(
            `${API}/repos/${owner}/${repo}/git/trees/${encodeURIComponent(branch)}?recursive=1`,
            {
                headers,
                cache: "no-store"
            }
        );
        if (!res.ok) return entries;
        const body = (await res.json()) as { tree?: Array<{ path?: string; type?: string }> };
        for (const entry of body.tree ?? []) {
            if (entry.path && (entry.type === "blob" || entry.type === "tree"))
                entries.set(entry.path, entry.type);
        }
    } catch {
        // Nothing known about the tree.
    }
    return entries;
}

/** One file's text, or undefined when it cannot be read or is too big to be a
 *  manifest. */
async function repoText(
    owner: string,
    repo: string,
    branch: string,
    path: string,
    token: string | null
): Promise<string | undefined> {
    const headers = optionalAuthHeaders(token);
    try {
        if (!token) {
            // Without an account the API answers 60 requests an hour, which following
            // branches needs more than reading a manifest does.
            const at = [owner, repo, ...branch.split("/"), ...path.split("/")];
            const raw = await fetch(
                `https://raw.githubusercontent.com/${at.map(encodeURIComponent).join("/")}`,
                { headers: { "User-Agent": "polaris" }, cache: "no-store" }
            );
            if (raw.status === 404) return undefined;
            if (raw.ok) {
                const bytes = Buffer.from(await raw.arrayBuffer());
                return bytes.byteLength > REPO_FILE_LIMIT ? undefined : bytes.toString("utf8");
            }
        }
        const res = await fetch(
            `${API}/repos/${owner}/${repo}/contents/${path.split("/").map(encodeURIComponent).join("/")}?ref=${encodeURIComponent(branch)}`,
            { headers, cache: "no-store" }
        );
        if (!res.ok) return undefined;
        const body = (await res.json()) as { content?: string; size?: number };
        if (!body.content || (body.size ?? 0) > REPO_FILE_LIMIT) return undefined;
        return Buffer.from(body.content, "base64").toString("utf8");
    } catch {
        return undefined;
    }
}

/** The files and folders directly inside one directory of the tree. */
function namesIn(tree: Map<string, "blob" | "tree">, directory: string): string[] {
    const prefix = directory ? `${directory}/` : "";
    return [...tree.keys()]
        .filter((path) => path.startsWith(prefix) && !path.slice(prefix.length).includes("/"))
        .map((path) => path.slice(prefix.length));
}

/** What a repository says about deploying it, read at the repository root and at
 *  the service's own directory - the service's directory winning where both say
 *  something. */
export interface RepoSetup {
    readonly framework: string | null;
    readonly imported: ImportedConfig;
}

/** One branch of a repository, read file by file. */
export interface RepoReader {
    /** Every file and directory, by path. Empty when nothing could be read. */
    tree(): Promise<Map<string, "blob" | "tree">>;
    /** One file's text, or undefined when it cannot be read or is too big. */
    text(path: string): Promise<string | undefined>;
}

export function githubReader(
    owner: string,
    repo: string,
    branch: string,
    token: string | null
): RepoReader {
    const headers = optionalAuthHeaders(token);
    return {
        tree: () => repoTree(owner, repo, branch, headers),
        text: (path) => repoText(owner, repo, branch, path, token)
    };
}

async function readRepoSetupFrom(
    reader: RepoReader,
    rootDirectory: string,
    tree: Map<string, "blob" | "tree">
): Promise<RepoSetup> {
    const wanted = new Set<string>([...CONFIG_FILES, ...LANGUAGE_FILES, "package.json"]);
    const directories = [...new Set(["", rootDirectory])];
    const texts: Record<string, string> = {};
    let serviceTexts: Record<string, string> = {};
    for (const directory of directories) {
        const found: Record<string, string> = {};
        const present = namesIn(tree, directory).filter(
            (name) =>
                wanted.has(name) && tree.get(directory ? `${directory}/${name}` : name) === "blob"
        );
        await Promise.all(
            present.map(async (name) => {
                const text = await reader.text(directory ? `${directory}/${name}` : name);
                if (text !== undefined) found[name] = text;
            })
        );
        Object.assign(texts, found);
        if (directory === rootDirectory) serviceTexts = found;
    }
    let manifest: PackageManifest | undefined;
    try {
        manifest = serviceTexts["package.json"]
            ? (JSON.parse(serviceTexts["package.json"]) as PackageManifest)
            : undefined;
    } catch {
        manifest = undefined;
    }
    const detected = detectBuild(
        {
            levels: [
                {
                    path: rootDirectory,
                    files: namesIn(tree, rootDirectory),
                    manifest,
                    texts: serviceTexts
                }
            ]
        },
        { languages: true }
    );
    return {
        framework: detected?.framework ?? (manifest ? "Node.js" : null),
        imported: importDeployConfig(texts)
    };
}

/** Read what a GitHub repository says about deploying the service at `rootDirectory`. */
export async function readGithubRepoSetup(
    owner: string,
    repo: string,
    branch: string,
    rootDirectory: string,
    token: string | null
): Promise<RepoSetup | null> {
    return readRepoSetup(githubReader(owner, repo, branch, token), rootDirectory);
}

/** The same, from whichever server the reader reads. */
export async function readRepoSetup(
    reader: RepoReader,
    rootDirectory: string
): Promise<RepoSetup | null> {
    const tree = await reader.tree();
    return tree.size === 0 ? null : readRepoSetupFrom(reader, rootDirectory, tree);
}

/**
 * Inspect a repo to auto-configure a deploy: find a Dockerfile, detect the stack,
 * and read what its own deploy files set. Best-effort - returns nulls on any API
 * hiccup and defaults to a nixpacks (auto) build.
 *
 * Reads the tree as whoever asked, for the same reason resolving a name does: the
 * file list of a private repository is its contents by another route.
 */
export async function inspectGithubRepo(
    owner: string,
    repo: string,
    branch: string,
    token: string | null
): Promise<RepoInspection> {
    return inspectRepo(githubReader(owner, repo, branch, token));
}

/** The same, from whichever server the reader reads. */
export async function inspectRepo(reader: RepoReader): Promise<RepoInspection> {
    const tree = await reader.tree();
    const paths = [...tree].filter(([, type]) => type === "blob").map(([path]) => path);
    const dockerfile =
        paths.find((p) => p === "Dockerfile") ??
        paths.find((p) => p.endsWith("/Dockerfile")) ??
        null;
    const setup = tree.size > 0 ? await readRepoSetupFrom(reader, "", tree) : null;
    return {
        dockerfile,
        framework: setup?.framework ?? null,
        builder: dockerfile ? "dockerfile" : "nixpacks",
        imported: setup && importedAnything(setup.imported) ? setup.imported : null,
        stackFiles: stackFilesIn(paths),
        apps: await appsIn(reader, tree).catch(() => [])
    };
}

/** The Compose files of a repository: the closest to the top first, and in one
 *  folder the name the tools prefer. */
export function stackFilesIn(paths: readonly string[]): string[] {
    const rank = (path: string) =>
        (STACK_FILE_NAMES as readonly string[]).indexOf(path.split("/").pop() ?? "");
    const depth = (path: string) => path.split("/").length;
    return paths
        .filter((path) => rank(path) >= 0 && !path.includes("node_modules/"))
        .sort((a, b) => depth(a) - depth(b) || rank(a) - rank(b) || a.localeCompare(b))
        .slice(0, 50);
}

/** The most files a Compose file may name beside it. */
const MAX_STACK_READS = 60;

/**
 * A repository's Compose file and the files it names - env files, configuration
 * it mounts - read as whoever asked. `path` picks one when there are several; a
 * path the repository does not hold falls back to the first. Null when it has none.
 */
export async function readGithubStack(
    owner: string,
    repo: string,
    branch: string,
    path: string | undefined,
    token: string | null
): Promise<{ input: StackInput; path: string; candidates: string[] } | null> {
    return readRepoStack(githubReader(owner, repo, branch, token), path);
}

/** The same, from whichever server the reader reads. */
export async function readRepoStack(
    reader: RepoReader,
    path: string | undefined
): Promise<{ input: StackInput; path: string; candidates: string[] } | null> {
    const tree = await reader.tree();
    const blobs = [...tree].filter(([, type]) => type === "blob").map(([name]) => name);
    const candidates = stackFilesIn(blobs);
    const chosen = path && candidates.includes(path) ? path : candidates[0];
    const text = chosen ? await reader.text(chosen) : undefined;
    if (!chosen || text === undefined) return null;
    const directory = chosen.split("/").slice(0, -1).join("/");
    const wanted = readStack({ text, directory }).reads.filter((name) => tree.get(name) === "blob");
    const files = new Map<string, string>();
    await Promise.all(
        wanted.slice(0, MAX_STACK_READS).map(async (name) => {
            const content = await reader.text(name);
            if (content !== undefined) files.set(name, content);
        })
    );
    return { input: { text, directory, files }, path: chosen, candidates };
}

/**
 * A git basic-auth header value that authenticates a clone with `token`, or null
 * when there is none and the clone is a public one. Used as `http.extraHeader` so
 * the token never appears in the clone URL or the deployment log. GitHub reads the
 * token from the password field regardless of the username.
 */
export function cloneAuthHeader(token: string | null): string | null {
    if (!token) return null;
    return `Authorization: Basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}`;
}

/**
 * Latest commit (sha + message) on a repo's branch, used by the auto-deploy
 * poller. A connected token authenticates the call (required for private repos);
 * a public repo also resolves unauthenticated. Null on any error, so a poll tick
 * simply skips this repo rather than failing.
 */
export interface CommitInfo {
    sha: string;
    message: string;
    /** Commit author's display name (GitHub login or the git author name). */
    authorName: string | null;
    /** Commit author's GitHub avatar URL, when the author is a GitHub user. */
    authorAvatarUrl: string | null;
}

export async function getLatestCommit(
    owner: string,
    repo: string,
    ref: string,
    token: string | null
): Promise<CommitInfo | null> {
    const headers = optionalAuthHeaders(token);
    try {
        const res = await fetch(
            `${API}/repos/${owner}/${repo}/commits/${encodeURIComponent(ref)}`,
            {
                headers,
                cache: "no-store"
            }
        );
        if (!res.ok) return null;
        const data = (await res.json()) as {
            sha?: string;
            commit?: { message?: string; author?: { name?: string } };
            author?: { login?: string; avatar_url?: string } | null;
        };
        if (!data.sha) return null;
        return {
            sha: data.sha,
            message: data.commit?.message ?? "",
            authorName: data.author?.login ?? data.commit?.author?.name ?? null,
            authorAvatarUrl: data.author?.avatar_url ?? null
        };
    } catch {
        return null;
    }
}

/** How far `head` has moved on from `base`, as GitHub's compare reports it. */
export interface CommitDistance {
    /** Commits on `head` that `base` does not have. */
    aheadBy: number;
    /** GitHub's page showing those commits. */
    htmlUrl: string | null;
}

/**
 * How many commits `head` (a branch or a SHA) is ahead of `base`, or null when
 * GitHub would not say - a SHA that no longer exists after a force-push, a
 * repository the token cannot reach, the rate limit.
 */
export async function compareCommits(
    owner: string,
    repo: string,
    base: string,
    head: string,
    token: string | null
): Promise<CommitDistance | null> {
    const headers = optionalAuthHeaders(token);
    try {
        const res = await fetch(
            `${API}/repos/${owner}/${repo}/compare/${encodeURIComponent(base)}...${encodeURIComponent(head)}?per_page=1`,
            { headers, cache: "no-store" }
        );
        if (!res.ok) return null;
        const data = (await res.json()) as { ahead_by?: number; html_url?: string };
        if (typeof data.ahead_by !== "number") return null;
        return { aheadBy: data.ahead_by, htmlUrl: data.html_url ?? null };
    } catch {
        return null;
    }
}

/**
 * The repository-relative paths that changed between two commits, for deciding which
 * services in a monorepo a push actually concerns.
 *
 * Returns an empty list on any failure, which the watch-path matcher reads as "could
 * not tell" and deploys anyway. That is the right way round: a compare call GitHub
 * would not answer must not quietly stop a service deploying, because a service that
 * stops deploying and says nothing is indistinguishable from a broken integration.
 *
 * GitHub caps the file list at 300 per page. Past that the answer is truncated rather
 * than paged: a push touching more than 300 files is one that concerns everything.
 */
export async function getChangedFiles(
    owner: string,
    repo: string,
    base: string,
    head: string,
    token: string | null
): Promise<string[]> {
    const headers = optionalAuthHeaders(token);
    try {
        const res = await fetch(
            `${API}/repos/${owner}/${repo}/compare/${encodeURIComponent(base)}...${encodeURIComponent(head)}`,
            { headers, cache: "no-store" }
        );
        if (!res.ok) return [];
        const data = (await res.json()) as {
            files?: Array<{ filename?: string; previous_filename?: string }>;
        };
        const files = data.files ?? [];
        if (files.length >= 300) return [];
        return files.flatMap((file) =>
            // A rename touches both sides: a service watching the path a file moved out
            // of has as much reason to rebuild as the one it moved into.
            [file.filename, file.previous_filename].filter(
                (path): path is string => typeof path === "string"
            )
        );
    } catch {
        return [];
    }
}

/** One open pull request, as much of it as a preview environment needs. */
export interface OpenPullRequest {
    readonly number: number;
    readonly title: string;
    readonly headBranch: string;
    readonly headSha: string;
    /** "owner/repo" the head branch lives in - another one for a fork, and null
     *  when GitHub no longer knows, as for a fork that was deleted. */
    readonly headRepo: string | null;
    /** When it was opened, as GitHub stamps it. */
    readonly openedAt: string | null;
    readonly authorName: string | null;
    readonly authorAvatarUrl: string | null;
}

/** Pages of a hundred read before giving up on a repository's open pull requests. */
const OPEN_PULL_PAGES = 10;

/**
 * The repository's open pull requests, newest first, or null when GitHub would
 * not say.
 *
 * Null is not the same answer as an empty list, and the difference matters to
 * the one caller: previews are removed for pull requests that are no longer
 * open, and a failed request read as "none are open" would remove every one.
 * The same goes for a list read only in part, so a repository with more than a
 * thousand open pull requests answers null rather than its first thousand.
 */
export async function listOpenPullRequests(
    owner: string,
    repo: string,
    token: string | null
): Promise<OpenPullRequest[] | null> {
    const pulls = new Map<number, OpenPullRequest>();
    try {
        for (let page = 1; page <= OPEN_PULL_PAGES; page += 1) {
            const res = await fetch(
                `${API}/repos/${owner}/${repo}/pulls?state=open&per_page=100&page=${page}`,
                {
                    headers: optionalAuthHeaders(token),
                    cache: "no-store"
                }
            );
            if (!res.ok) return null;
            const data = (await res.json()) as Array<{
                number?: number;
                title?: string;
                created_at?: string;
                head?: { ref?: string; sha?: string; repo?: { full_name?: string } | null };
                user?: { login?: string; avatar_url?: string } | null;
            }>;
            if (!Array.isArray(data)) return null;
            for (const pull of data) {
                if (typeof pull.number !== "number" || !pull.head?.ref || !pull.head.sha) continue;
                pulls.set(pull.number, {
                    number: pull.number,
                    title: pull.title ?? "",
                    headBranch: pull.head.ref,
                    headSha: pull.head.sha,
                    headRepo: pull.head.repo?.full_name || null,
                    openedAt: pull.created_at ?? null,
                    authorName: pull.user?.login ?? null,
                    authorAvatarUrl: pull.user?.avatar_url ?? null
                });
            }
            if (data.length < 100) return [...pulls.values()];
        }
        return null;
    } catch {
        return null;
    }
}

/**
 * Whether one pull request is still open, or null when GitHub would not say.
 * Asked before a preview is removed: a pull request missing from a list read
 * page by page may only have moved between two pages while it was read.
 */
export async function pullRequestIsOpen(
    owner: string,
    repo: string,
    number: number,
    token: string | null
): Promise<boolean | null> {
    try {
        const res = await fetch(`${API}/repos/${owner}/${repo}/pulls/${number}`, {
            headers: optionalAuthHeaders(token),
            cache: "no-store"
        });
        if (!res.ok) return null;
        const data = (await res.json()) as { state?: string };
        return data.state === "open" ? true : data.state === "closed" ? false : null;
    } catch {
        return null;
    }
}

// --- A branch's pull request ------------------------------------------------
//
// What an agent session ships through: the one pull request its branch has, or
// a new one. Every call answers null or a reason rather than throwing, so the
// session's page can say what GitHub did instead of a stack trace.

export type PullRequestState = "open" | "closed" | "merged";

export interface BranchPullRequest {
    readonly number: number;
    readonly url: string;
    readonly title: string;
    readonly state: PullRequestState;
    readonly draft: boolean;
}

interface RawPull {
    number?: number;
    html_url?: string;
    title?: string;
    state?: string;
    draft?: boolean;
    merged_at?: string | null;
    merged?: boolean;
}

function readPull(raw: RawPull): BranchPullRequest | null {
    if (typeof raw.number !== "number" || typeof raw.html_url !== "string") return null;
    const merged = Boolean(raw.merged_at) || raw.merged === true;
    return {
        number: raw.number,
        url: raw.html_url,
        title: raw.title ?? "",
        state: merged ? "merged" : raw.state === "open" ? "open" : "closed",
        draft: raw.draft === true
    };
}

function repoPath(owner: string, repo: string): string {
    return `${API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
}

/** The pull requests opened from `branch` in the repository itself, newest
 *  first, or null when GitHub would not say. */
export async function pullRequestsForBranch(
    owner: string,
    repo: string,
    branch: string,
    token: string | null
): Promise<BranchPullRequest[] | null> {
    try {
        const head = encodeURIComponent(`${owner}:${branch}`);
        const res = await fetch(
            `${repoPath(owner, repo)}/pulls?state=all&head=${head}&sort=created&direction=desc&per_page=10`,
            { headers: optionalAuthHeaders(token), cache: "no-store" }
        );
        if (!res.ok) return null;
        const data = (await res.json()) as RawPull[];
        if (!Array.isArray(data)) return null;
        return data.map(readPull).filter((pull): pull is BranchPullRequest => pull !== null);
    } catch {
        return null;
    }
}

/** One pull request as it stands now, or null when GitHub would not say. */
export async function readPullRequest(
    owner: string,
    repo: string,
    number: number,
    token: string | null
): Promise<BranchPullRequest | null> {
    try {
        const res = await fetch(`${repoPath(owner, repo)}/pulls/${number}`, {
            headers: optionalAuthHeaders(token),
            cache: "no-store"
        });
        if (!res.ok) return null;
        return readPull((await res.json()) as RawPull);
    } catch {
        return null;
    }
}

/** Most pages of a repository's branches read for a picker: 300 names. */
const BRANCH_PAGES = 3;

/**
 * A repository's branch names, as GitHub lists them, at most
 * `BRANCH_PAGES` pages of a hundred. Null when GitHub would not say.
 */
export async function listRepoBranches(
    owner: string,
    repo: string,
    token: string | null
): Promise<string[] | null> {
    const names: string[] = [];
    try {
        for (let page = 1; page <= BRANCH_PAGES; page += 1) {
            const res = await fetch(`${repoPath(owner, repo)}/branches?per_page=100&page=${page}`, {
                headers: optionalAuthHeaders(token),
                cache: "no-store"
            });
            if (!res.ok) return null;
            const data = (await res.json()) as Array<{ name?: unknown }>;
            if (!Array.isArray(data)) return null;
            for (const branch of data) {
                if (typeof branch.name === "string" && branch.name) names.push(branch.name);
            }
            if (data.length < 100) break;
        }
        return names;
    } catch {
        return null;
    }
}

/** Most pages of a repository's tags read: a thousand, highest names first. */
const TAG_PAGES = 10;

/** A repository's tags with the commit each points at, or null when GitHub would
 *  not say. */
export async function listRepoTags(
    owner: string,
    repo: string,
    token: string | null
): Promise<{ name: string; sha: string }[] | null> {
    const tags: { name: string; sha: string }[] = [];
    try {
        for (let page = 1; page <= TAG_PAGES; page += 1) {
            const res = await fetch(`${repoPath(owner, repo)}/tags?per_page=100&page=${page}`, {
                headers: optionalAuthHeaders(token),
                cache: "no-store"
            });
            if (!res.ok) return null;
            const data = (await res.json()) as Array<{
                name?: unknown;
                commit?: { sha?: unknown };
            }>;
            if (!Array.isArray(data)) return null;
            for (const tag of data) {
                if (typeof tag.name === "string" && typeof tag.commit?.sha === "string")
                    tags.push({ name: tag.name, sha: tag.commit.sha });
            }
            if (data.length < 100) break;
        }
        return tags;
    } catch {
        return null;
    }
}

/** An open issue as a picker lists it. */
export interface RepoIssue {
    readonly number: number;
    readonly title: string;
    readonly labels: readonly string[];
}

/** An issue with what somebody wrote in it, for a session started from it. */
export interface RepoIssueDetail extends RepoIssue {
    readonly body: string;
    readonly state: "open" | "closed";
}

const ISSUES_SHOWN = 30;

function issueOf(raw: unknown): RepoIssueDetail | null {
    const row = raw as {
        number?: unknown;
        title?: unknown;
        body?: unknown;
        state?: unknown;
        labels?: unknown;
        pull_request?: unknown;
    };
    // GitHub lists pull requests as issues too; a pull request is not one here.
    if (!row || row.pull_request || typeof row.number !== "number") return null;
    const labels = Array.isArray(row.labels)
        ? row.labels
              .map((label) =>
                  typeof label === "string" ? label : (label as { name?: unknown })?.name
              )
              .filter((name): name is string => typeof name === "string" && name.length > 0)
        : [];
    return {
        number: row.number,
        title: typeof row.title === "string" ? row.title : `#${row.number}`,
        labels,
        body: typeof row.body === "string" ? row.body : "",
        state: row.state === "closed" ? "closed" : "open"
    };
}

/**
 * A repository's open issues, most recently updated first, or those whose
 * title or text match `query` - searched by GitHub, never filtered from a page
 * here. A number (`42` or `#42`) is that issue. Null when GitHub would not say.
 */
export async function listOpenIssues(
    owner: string,
    repo: string,
    token: string | null,
    query: string
): Promise<RepoIssue[] | null> {
    const asked = query.trim();
    const number = /^#?(\d{1,9})$/.exec(asked)?.[1];
    if (number) {
        const issue = await readIssue(owner, repo, Number(number), token);
        return issue ? [issue] : [];
    }
    try {
        // Words only: a qualifier typed here (`repo:`, `org:`, `OR`) would widen
        // the search past this repository, to anything the token can read.
        const words = asked
            .slice(0, 200)
            .split(/\s+/)
            .filter((word) => word && !word.includes(":") && !/^(OR|AND|NOT)$/.test(word))
            .map((word) => word.replace(/["()]/g, ""))
            .filter(Boolean)
            .join(" ");
        if (asked && !words) return [];
        const url = words
            ? `${API}/search/issues?per_page=${ISSUES_SHOWN}&q=${encodeURIComponent(
                  `repo:${owner}/${repo} is:issue is:open ${words}`
              )}`
            : `${repoPath(owner, repo)}/issues?state=open&sort=updated&per_page=${ISSUES_SHOWN}`;
        const res = await fetch(url, { headers: optionalAuthHeaders(token), cache: "no-store" });
        if (!res.ok) return null;
        const data = (await res.json()) as unknown;
        const rows = words ? (data as { items?: unknown }).items : data;
        if (!Array.isArray(rows)) return null;
        return rows
            .map(issueOf)
            .filter((issue): issue is RepoIssueDetail => issue !== null)
            .map(({ number: n, title, labels }) => ({ number: n, title, labels }));
    } catch {
        return null;
    }
}

/** One issue, with its text, or null when it is not there, is a pull request,
 *  or GitHub would not say. */
export async function readIssue(
    owner: string,
    repo: string,
    number: number,
    token: string | null
): Promise<RepoIssueDetail | null> {
    try {
        const res = await fetch(`${repoPath(owner, repo)}/issues/${number}`, {
            headers: optionalAuthHeaders(token),
            cache: "no-store"
        });
        if (!res.ok) return null;
        return issueOf(await res.json());
    } catch {
        return null;
    }
}

/** The title and state of an issue or a pull request by its number, or null. */
export async function readIssueRef(
    owner: string,
    repo: string,
    number: number,
    token: string | null
): Promise<{ title: string; state: "open" | "closed" | "merged"; pull: boolean } | null> {
    try {
        const res = await fetch(`${repoPath(owner, repo)}/issues/${number}`, {
            headers: optionalAuthHeaders(token),
            cache: "no-store"
        });
        if (!res.ok) return null;
        const row = (await res.json()) as {
            title?: unknown;
            state?: unknown;
            pull_request?: { merged_at?: unknown };
        };
        if (typeof row.title !== "string") return null;
        const closed = row.state === "closed" ? "closed" : "open";
        return {
            title: row.title.slice(0, 300),
            state: row.pull_request?.merged_at ? "merged" : closed,
            pull: Boolean(row.pull_request)
        };
    } catch {
        return null;
    }
}

/** The branch a repository's pull requests go to by default, or null. */
export async function repoDefaultBranch(
    owner: string,
    repo: string,
    token: string | null
): Promise<string | null> {
    try {
        const res = await fetch(repoPath(owner, repo), {
            headers: optionalAuthHeaders(token),
            cache: "no-store"
        });
        if (!res.ok) return null;
        const data = (await res.json()) as { default_branch?: string };
        return typeof data.default_branch === "string" && data.default_branch
            ? data.default_branch
            : null;
    } catch {
        return null;
    }
}

export type CreatePullResult =
    | { ok: true; pull: BranchPullRequest }
    /** `exists`: the branch already has an open one. `noChanges`: nothing on it
     *  differs from the base. `missing`: the branch is not on GitHub. */
    | { ok: false; reason: "exists" | "noChanges" | "missing" | "refused" };

/** Why GitHub turned a new pull request down, from the 422 it answered with. */
export function createPullFailure(message: string): "exists" | "noChanges" | "missing" | "refused" {
    if (/already exists/i.test(message)) return "exists";
    if (/no commits between/i.test(message)) return "noChanges";
    if (/\bhead\b.*\binvalid\b|field.*head/i.test(message)) return "missing";
    return "refused";
}

export async function createPullRequest(
    owner: string,
    repo: string,
    input: { head: string; base: string; title: string; body: string; draft?: boolean },
    token: string
): Promise<CreatePullResult> {
    try {
        const res = await fetch(`${repoPath(owner, repo)}/pulls`, {
            method: "POST",
            headers: { ...apiHeaders(token), "Content-Type": "application/json" },
            body: JSON.stringify(input),
            cache: "no-store"
        });
        if (res.ok) {
            const pull = readPull((await res.json()) as RawPull);
            return pull ? { ok: true, pull } : { ok: false, reason: "refused" };
        }
        // GitHub explains a 422 in `message` and in `errors[]`, and the useful
        // sentence is sometimes only in the second.
        const text = await res.text().catch(() => "");
        return { ok: false, reason: res.status === 422 ? createPullFailure(text) : "refused" };
    } catch {
        return { ok: false, reason: "refused" };
    }
}

/** Where GitHub itself looks for a pull request template. */
const PULL_TEMPLATE_PATHS = [
    ".github/pull_request_template.md",
    ".github/PULL_REQUEST_TEMPLATE.md",
    "pull_request_template.md",
    "docs/pull_request_template.md"
];
/** The most of a template put into a description. */
const PULL_TEMPLATE_MAX = 20_000;

/** The repository's pull request template on a branch, or "" when it has none
 *  or GitHub would not say. */
export async function readPullTemplate(
    owner: string,
    repo: string,
    ref: string,
    token: string
): Promise<string> {
    for (const path of PULL_TEMPLATE_PATHS) {
        try {
            const res = await fetch(
                `${repoPath(owner, repo)}/contents/${path}?ref=${encodeURIComponent(ref)}`,
                {
                    headers: { ...apiHeaders(token), Accept: "application/vnd.github.raw+json" },
                    cache: "no-store",
                    signal: AbortSignal.timeout(10_000)
                }
            );
            if (res.ok) return (await res.text()).trim().slice(0, PULL_TEMPLATE_MAX);
            if (res.status !== 404) return "";
        } catch {
            return "";
        }
    }
    return "";
}

/** Post a comment on an issue or pull request. False when GitHub refused it or
 *  could not be reached; a comment is never worth failing the caller over. */
export async function commentOnIssue(
    owner: string,
    repo: string,
    number: number,
    body: string,
    token: string
): Promise<boolean> {
    try {
        const res = await fetch(`${repoPath(owner, repo)}/issues/${number}/comments`, {
            method: "POST",
            headers: { ...apiHeaders(token), "Content-Type": "application/json" },
            body: JSON.stringify({ body }),
            cache: "no-store"
        });
        return res.ok;
    } catch {
        return false;
    }
}

/** How one check on a pull request's head commit stands. */
export interface PullCheck {
    readonly name: string;
    /** queued | in_progress | completed, folded with a commit status's pending. */
    readonly status: "pending" | "completed";
    /** success | failure | neutral | cancelled | skipped | timed_out |
     *  action_required | stale, or null while it has not finished. */
    readonly conclusion: string | null;
    readonly url: string | null;
    /** What the check said about itself, for handing a failure to the agent. */
    readonly summary: string;
}

export interface PullChecks {
    readonly sha: string;
    readonly checks: readonly PullCheck[];
    /** GitHub's own word on whether it can be merged: clean, blocked, behind,
     *  dirty, unstable, draft, unknown. */
    readonly mergeableState: string;
}

const CHECK_SUMMARY_MAX = 4000;

/**
 * The checks and commit statuses on a pull request's head commit, or null when
 * GitHub would not say. Both, because Actions reports check runs and older CI
 * reports commit statuses, and a pull request shows the two in one list.
 *
 * GitHub REST: GET /repos/{o}/{r}/pulls/{n}, GET .../commits/{ref}/check-runs,
 * GET .../commits/{ref}/status (docs.github.com/en/rest/checks/runs,
 * docs.github.com/en/rest/commits/statuses).
 */
export async function pullRequestChecks(
    owner: string,
    repo: string,
    number: number,
    token: string | null
): Promise<PullChecks | null> {
    try {
        const headers = optionalAuthHeaders(token);
        const pullRes = await fetch(`${repoPath(owner, repo)}/pulls/${number}`, {
            headers,
            cache: "no-store"
        });
        if (!pullRes.ok) return null;
        const pull = (await pullRes.json()) as {
            head?: { sha?: string };
            mergeable_state?: string;
        };
        const sha = pull.head?.sha;
        if (typeof sha !== "string" || !sha) return null;
        const [runsRes, statusRes] = await Promise.all([
            fetch(`${repoPath(owner, repo)}/commits/${sha}/check-runs?per_page=100`, {
                headers,
                cache: "no-store"
            }),
            fetch(`${repoPath(owner, repo)}/commits/${sha}/status?per_page=100`, {
                headers,
                cache: "no-store"
            })
        ]);
        const checks: PullCheck[] = [];
        if (runsRes.ok) {
            const body = (await runsRes.json()) as {
                check_runs?: Array<{
                    name?: string;
                    status?: string;
                    conclusion?: string | null;
                    html_url?: string | null;
                    output?: {
                        title?: string | null;
                        summary?: string | null;
                        text?: string | null;
                    };
                }>;
            };
            for (const run of body.check_runs ?? []) {
                if (typeof run.name !== "string") continue;
                const said = [run.output?.title, run.output?.summary, run.output?.text]
                    .filter(
                        (part): part is string => typeof part === "string" && part.trim() !== ""
                    )
                    .join("\n\n");
                checks.push({
                    name: run.name,
                    status: run.status === "completed" ? "completed" : "pending",
                    conclusion: run.status === "completed" ? (run.conclusion ?? null) : null,
                    url: run.html_url ?? null,
                    summary: said.slice(0, CHECK_SUMMARY_MAX)
                });
            }
        }
        if (statusRes.ok) {
            const body = (await statusRes.json()) as {
                statuses?: Array<{
                    context?: string;
                    state?: string;
                    target_url?: string | null;
                    description?: string | null;
                }>;
            };
            for (const status of body.statuses ?? []) {
                if (typeof status.context !== "string") continue;
                const pending = status.state === "pending";
                checks.push({
                    name: status.context,
                    status: pending ? "pending" : "completed",
                    conclusion: pending ? null : status.state === "success" ? "success" : "failure",
                    url: status.target_url ?? null,
                    summary: (status.description ?? "").slice(0, CHECK_SUMMARY_MAX)
                });
            }
        }
        return { sha, checks, mergeableState: pull.mergeable_state ?? "unknown" };
    } catch {
        return null;
    }
}

export type MergeMethod = "merge" | "squash" | "rebase";

export type MergeResult =
    | { ok: true }
    /** `notAllowed`: 403, the token may not merge here. `notMergeable`: 405,
     *  branch protection or a failing requirement; `message` is GitHub's own
     *  sentence. `conflict`: 409, the head moved. */
    | { ok: false; reason: "notAllowed" | "notMergeable" | "conflict" | "failed"; message: string };

/** Merge a pull request. PUT /repos/{o}/{r}/pulls/{n}/merge
 *  (docs.github.com/en/rest/pulls/pulls#merge-a-pull-request). */
export async function mergePullRequest(
    owner: string,
    repo: string,
    number: number,
    input: { method: MergeMethod; sha?: string },
    token: string
): Promise<MergeResult> {
    try {
        const res = await fetch(`${repoPath(owner, repo)}/pulls/${number}/merge`, {
            method: "PUT",
            headers: { ...apiHeaders(token), "Content-Type": "application/json" },
            body: JSON.stringify({
                merge_method: input.method,
                ...(input.sha ? { sha: input.sha } : {})
            }),
            cache: "no-store"
        });
        if (res.ok) return { ok: true };
        const text = await res.text().catch(() => "");
        let message = "";
        try {
            const parsed = JSON.parse(text) as { message?: unknown };
            if (typeof parsed.message === "string") message = parsed.message.slice(0, 500);
        } catch {
            // Not JSON: no sentence to pass on.
        }
        const reason =
            res.status === 403 || res.status === 404
                ? "notAllowed"
                : res.status === 405
                  ? "notMergeable"
                  : res.status === 409
                    ? "conflict"
                    : "failed";
        return { ok: false, reason, message };
    } catch {
        return { ok: false, reason: "failed", message: "" };
    }
}

/** Whether GitHub took a branch update; "later" is worth asking again. */
export type BranchUpdate = "updated" | "refused" | "later";

/** Bring a pull request's branch up to date with its base, only while its head
 *  is still `sha`. PUT /repos/{o}/{r}/pulls/{n}/update-branch
 *  (docs.github.com/en/rest/pulls/pulls#update-a-pull-request-branch). */
export async function updatePullRequestBranch(
    owner: string,
    repo: string,
    number: number,
    sha: string,
    token: string
): Promise<BranchUpdate> {
    try {
        const res = await fetch(`${repoPath(owner, repo)}/pulls/${number}/update-branch`, {
            method: "PUT",
            headers: { ...apiHeaders(token), "Content-Type": "application/json" },
            body: JSON.stringify({ expected_head_sha: sha }),
            cache: "no-store"
        });
        if (res.ok) return "updated";
        const limited =
            res.headers.has("retry-after") || res.headers.get("x-ratelimit-remaining") === "0";
        if (limited || res.status === 429 || res.status >= 500) return "later";
        // A head that moved since it was read is decided on again, not refused.
        return /head sha|head ref/i.test(await res.text()) ? "later" : "refused";
    } catch {
        return "later";
    }
}

// --- Deployments -----------------------------------------------------------
//
// The deployment box GitHub renders on a commit and on a pull request, with a
// state and a "View deployment" link - the one Vercel and Railway fill in. It is
// two calls: GitHub mints a Deployment against a commit, and every state after
// that is posted against the id it minted.
//
// Both are best-effort throughout. A repository that refuses them is a repository
// whose deploys still work; announcing is something a deploy does, never
// something it depends on.

/** The states GitHub accepts for a deployment. `error` is the one a cancel lands
 *  on: there is no canceled state, and leaving it in progress is worse. */
export type DeploymentState =
    "queued" | "in_progress" | "success" | "failure" | "error" | "inactive";

/**
 * What GitHub did with an announcement.
 *
 * The status comes back with it because a refusal is the whole of what the
 * operator sees: a deploy that never appeared on the commit and no reason given
 * anywhere they can read. 403 is a token without the permission, 404 a repository
 * it cannot see at all, and they are two different things to go and do. Zero is
 * GitHub not answering, which is neither.
 */
export interface AnnounceResult {
    /** The deployment id, set only where GitHub minted one. */
    id: string | null;
    /** GitHub's status code, or 0 when the request never reached it. */
    status: number;
}

/** GitHub truncates a longer description; trimming here keeps what it shows ours. */
function shortDescription(text: string): string {
    const line =
        text
            .split("\n")
            .map((part) => part.trim())
            .find((part) => part.length > 0) ?? "";
    return line.length > 140 ? `${line.slice(0, 137)}...` : line;
}

/**
 * Mint a Deployment on a commit, and hand back the id its states are posted
 * against. No id when GitHub would not create one, with its answer beside it so
 * the deploy log can say which refusal this was.
 *
 * The two flags are not optional in practice, whatever the API defaults say.
 * Without `auto_merge: false` GitHub answers a ref behind its base branch by
 * merging into it - a deploy that silently writes to somebody's repository.
 * Without an empty `required_contexts` it refuses outright whenever a check on
 * that commit has not passed yet, which for a push-triggered deploy is nearly
 * always: the build starts long before CI has finished.
 */
export async function createDeployment(input: {
    owner: string;
    repo: string;
    /** The commit SHA. A branch name would deploy whatever is at its head later. */
    ref: string;
    environment: string;
    description: string;
    production: boolean;
    token: string;
}): Promise<AnnounceResult> {
    try {
        const res = await fetch(`${API}/repos/${input.owner}/${input.repo}/deployments`, {
            method: "POST",
            headers: { ...apiHeaders(input.token), "Content-Type": "application/json" },
            cache: "no-store",
            body: JSON.stringify({
                ref: input.ref,
                environment: input.environment,
                description: shortDescription(input.description),
                production_environment: input.production,
                auto_merge: false,
                required_contexts: []
            })
        });
        // 202 and 409 both come back with a message instead of a deployment: a merge
        // GitHub performed, or a conflict it refused over. Neither has an id, so
        // neither is something later states can be posted against.
        if (res.status !== 201) return { id: null, status: res.status };
        const data = (await res.json()) as { id?: number };
        return { id: typeof data.id === "number" ? String(data.id) : null, status: res.status };
    } catch {
        return { id: null, status: 0 };
    }
}

/**
 * Post a state against a deployment. 201 is the one status that took; the rest
 * are what the deploy's own log says instead of showing a state that never
 * reached the commit.
 *
 * `environment_url` is the "View deployment" link, so it is left off rather than
 * pointed at a name only this network resolves - a button that goes nowhere is
 * worse than no button. `log_url` is where GitHub sends whoever asks what
 * happened, which is this deployment's own log.
 */
export async function setDeploymentState(input: {
    owner: string;
    repo: string;
    deploymentId: string;
    state: DeploymentState;
    description: string;
    environmentUrl?: string | null;
    logUrl?: string | null;
    token: string;
}): Promise<AnnounceResult> {
    try {
        const res = await fetch(
            `${API}/repos/${input.owner}/${input.repo}/deployments/${encodeURIComponent(input.deploymentId)}/statuses`,
            {
                method: "POST",
                headers: { ...apiHeaders(input.token), "Content-Type": "application/json" },
                cache: "no-store",
                body: JSON.stringify({
                    state: input.state,
                    description: shortDescription(input.description),
                    // Retires whatever was serving this environment before, so the
                    // repository shows one active release rather than a pile of them.
                    auto_inactive: true,
                    ...(input.environmentUrl ? { environment_url: input.environmentUrl } : {}),
                    ...(input.logUrl ? { log_url: input.logUrl } : {})
                })
            }
        );
        return { id: null, status: res.status };
    } catch {
        return { id: null, status: 0 };
    }
}

/**
 * The line a commit shows in its list of checks, as a commit status.
 *
 * The same row a check run makes, with one difference that is the reason this
 * exists: GitHub sends a check run's Details to its own page for the run, and
 * only a commit status's Details goes straight to `target_url`. Vercel and
 * Railway write statuses, which is why theirs open Vercel and Railway.
 *
 * A status with nowhere to go is not worth writing - its Details would be
 * missing - so the target is required, and a caller without one writes the
 * check run instead. Idempotent by context: GitHub keeps the latest state per
 * context, so the three states of one deploy are one line that changes.
 *
 * Needs the App's Commit statuses permission, which Apps created before it was
 * asked for do not hold; that answers 403 and the caller falls back.
 */
export async function publishCommitStatus(input: {
    owner: string;
    repo: string;
    sha: string;
    /** What the row is called, the same name the check run uses. */
    context: string;
    state: "pending" | "success" | "failure" | "error";
    description: string;
    targetUrl: string;
    token: string;
}): Promise<AnnounceResult> {
    try {
        const res = await fetch(
            `${API}/repos/${input.owner}/${input.repo}/statuses/${encodeURIComponent(input.sha)}`,
            {
                method: "POST",
                headers: { ...apiHeaders(input.token), "Content-Type": "application/json" },
                cache: "no-store",
                body: JSON.stringify({
                    state: input.state,
                    context: input.context,
                    description: shortDescription(input.description),
                    target_url: input.targetUrl
                })
            }
        );
        return { id: null, status: res.status };
    } catch {
        return { id: null, status: 0 };
    }
}

/**
 * The line a commit shows in its list of checks.
 *
 * A deployment and a check are two different things on a commit, and Polaris
 * only ever wrote the first. That is why a deploy turned up under Deployments
 * and nowhere near "All checks have passed" - which is the row people actually
 * read, and the one Vercel and Railway occupy with a sentence and a Details
 * link.
 *
 * Only an App can write one. A user-to-server token is refused by this endpoint
 * outright, which is not a problem here: the announcing path already falls back
 * to the App installation, and this is asked with whatever minted the
 * deployment.
 *
 * Idempotent by name. The check is looked up on the commit first and updated if
 * it is there, so the three states of one deploy are one line that changes
 * rather than three lines stacked on the commit.
 */
export async function publishCheck(input: {
    owner: string;
    repo: string;
    sha: string;
    /** What the row is called. One per service, so a repository holding several
     *  gets a line each rather than one they take turns overwriting. */
    name: string;
    status: "queued" | "in_progress" | "completed";
    /** Only on a completed one, and required there. */
    conclusion?: "success" | "neutral" | "failure" | "cancelled";
    /** The sentence beside the name, which is the whole of what most people
     *  read: "Deployment has completed". */
    summary: string;
    /** The heading over a longer summary; without one the summary is cut to
     *  make it. */
    title?: string;
    /** Where Details goes. Left off rather than pointed at a name only this
     *  network resolves. */
    detailsUrl?: string | null;
    token: string;
    /** Update the one already on the commit, and write nothing when there is
     *  none - for closing a row an earlier state opened. */
    onlyExisting?: boolean;
    /** Open a new one instead of writing over one already completed. */
    freshWhenDone?: boolean;
}): Promise<AnnounceResult> {
    try {
        const base = `${API}/repos/${input.owner}/${input.repo}/check-runs`;
        const body: Record<string, unknown> = {
            name: input.name,
            head_sha: input.sha,
            status: input.status,
            ...(input.status === "completed"
                ? {
                      conclusion: input.conclusion ?? "success",
                      completed_at: new Date().toISOString()
                  }
                : { started_at: new Date().toISOString() }),
            ...(input.detailsUrl ? { details_url: input.detailsUrl } : {}),
            output: {
                title: input.title ?? shortDescription(input.summary),
                summary: input.summary
            }
        };

        // The one already on this commit, if there is one.
        const found = await fetch(
            `${API}/repos/${input.owner}/${input.repo}/commits/${encodeURIComponent(input.sha)}/check-runs?check_name=${encodeURIComponent(input.name)}&per_page=1`,
            { headers: apiHeaders(input.token), cache: "no-store" }
        ).catch(() => null);
        const listed =
            found?.ok === true
                ? ((await found.json()) as { check_runs?: { id?: number; status?: string }[] })
                      .check_runs?.[0]
                : undefined;
        const existing =
            input.freshWhenDone && listed?.status === "completed" ? undefined : listed?.id;
        if (input.onlyExisting && !existing) return { id: null, status: 204 };

        const res = await fetch(existing ? `${base}/${existing}` : base, {
            method: existing ? "PATCH" : "POST",
            headers: { ...apiHeaders(input.token), "Content-Type": "application/json" },
            cache: "no-store",
            body: JSON.stringify(body)
        });
        if (res.status !== 200 && res.status !== 201) return { id: null, status: res.status };
        const data = (await res.json()) as { id?: number };
        return { id: typeof data.id === "number" ? String(data.id) : null, status: res.status };
    } catch {
        return { id: null, status: 0 };
    }
}

/** The GitHub App's own id, which a branch rule names its check by; null on a
 *  token connection. */
export async function githubAppId(): Promise<number | null> {
    const secrets = await getAppSecrets();
    return Number(secrets?.appId) || null;
}

/** The GitHub App's webhook secret (app method only), used to verify push events. */
export async function getGithubWebhookSecret(): Promise<string | null> {
    const secrets = await getAppSecrets();
    return secrets?.webhookSecret ?? null;
}

/** Constant-time verification of a GitHub webhook signature ("sha256=<hex>"). */
export function verifyWebhookSignature(
    secret: string,
    payload: string,
    signature: string
): boolean {
    const expected = `sha256=${createHmac("sha256", secret).update(payload).digest("hex")}`;
    const a = Buffer.from(signature);
    const b = Buffer.from(expected);
    return a.length === b.length && timingSafeEqual(a, b);
}

// --- The App's webhook ---------------------------------------------------------

/** One recent delivery GitHub tried to make to the App's webhook. */
export interface WebhookDelivery {
    readonly at: string;
    readonly event: string;
    readonly statusCode: number;
    readonly ok: boolean;
}

/** How the App's webhook stands on GitHub's side. Never carries the secret. */
export interface AppWebhookStatus {
    /** The address GitHub posts to now, or null when none is set. */
    readonly url: string | null;
    /** Newest first. */
    readonly recent: readonly WebhookDelivery[];
}

/**
 * What GitHub holds for the App's webhook: its address and the last deliveries
 * with the answer each got. Read with the App's own JWT. Null when the App
 * method is not in use or GitHub cannot be asked, which the callers read as
 * "unknown" and never as a fault.
 */
export async function appWebhookStatus(): Promise<AppWebhookStatus | null> {
    const secrets = await getAppSecrets();
    if (!secrets) return null;
    const headers = apiHeaders(appJwt(secrets.appId, secrets.pem));
    try {
        const [config, deliveries] = await Promise.all([
            fetch(`${API}/app/hook/config`, { headers, cache: "no-store" }),
            fetch(`${API}/app/hook/deliveries?per_page=10`, { headers, cache: "no-store" })
        ]);
        if (!config.ok) return null;
        const body = (await config.json()) as { url?: unknown };
        const rows = deliveries.ok
            ? ((await deliveries.json()) as Array<{
                  delivered_at?: string;
                  event?: string;
                  status_code?: number;
              }>)
            : [];
        return {
            url: typeof body.url === "string" && body.url ? body.url : null,
            recent: rows.map((row) => ({
                at: row.delivered_at ?? "",
                event: row.event ?? "",
                statusCode: row.status_code ?? 0,
                ok: (row.status_code ?? 0) >= 200 && (row.status_code ?? 0) < 300
            }))
        };
    } catch {
        return null;
    }
}

/** Point the App's webhook at this instance. Keeps the secret and the content
 *  type as they are; only the address changes. */
export async function setAppWebhookUrl(url: string): Promise<boolean> {
    const secrets = await getAppSecrets();
    if (!secrets) return false;
    try {
        const res = await fetch(`${API}/app/hook/config`, {
            method: "PATCH",
            headers: {
                ...apiHeaders(appJwt(secrets.appId, secrets.pem)),
                "Content-Type": "application/json"
            },
            body: JSON.stringify({ url }),
            cache: "no-store"
        });
        return res.ok;
    } catch {
        return false;
    }
}

// --- The Actions queue ---------------------------------------------------------

const QUEUE_TTL_MS = 60_000;
const QUEUE_CACHE_MAX = 200;
const queueCache = new Map<string, { at: number; queued: number | null }>();

/**
 * How many workflow runs wait for a runner in a repository, or null when GitHub
 * cannot be asked. One request for a single row (only its total is read), kept
 * for a minute and bounded to a few hundred repositories, so a burst of events
 * costs one call, not one each.
 */
export async function queuedActionsRuns(
    repoFullName: string,
    now = Date.now()
): Promise<number | null> {
    const key = repoFullName.toLowerCase();
    const held = queueCache.get(key);
    if (held && now - held.at < QUEUE_TTL_MS) return held.queued;
    let queued: number | null = null;
    try {
        const token = await apiToken(repoFullName.split("/")[0]);
        if (token) {
            const res = await fetch(
                `${API}/repos/${repoFullName}/actions/runs?status=queued&per_page=1`,
                {
                    headers: apiHeaders(token),
                    cache: "no-store",
                    signal: AbortSignal.timeout(5000)
                }
            );
            if (res.ok) {
                const body = (await res.json()) as { total_count?: unknown };
                if (typeof body.total_count === "number") queued = body.total_count;
            }
        }
    } catch {
        queued = null;
    }
    if (queueCache.size >= QUEUE_CACHE_MAX)
        queueCache.delete(queueCache.keys().next().value as string);
    queueCache.set(key, { at: now, queued });
    return queued;
}
