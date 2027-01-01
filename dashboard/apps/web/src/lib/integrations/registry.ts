/**
 * The integrations marketplace catalog: the fixed set of integrations Polaris
 * knows how to run. This is code, not data - each entry describes how it is
 * configured and what it does, and a matching Integration row records whether an
 * operator has enabled it. New integrations are added here.
 *
 * The exception is the long tail of model providers. There are more of those
 * than of everything else put together and they change every month, so they are
 * a table in `model-providers.ts` rather than sixty paragraphs here; the nine
 * most deployments actually reach for keep their own entries below.
 */

import { SEEDED_SPEECH_INTEGRATIONS } from "@/lib/integrations/speech-providers";
import type { FreeTier } from "@/lib/integrations/model-providers";

export type { FreeTier } from "@/lib/integrations/model-providers";

/**
 * What kind of job connecting this one is, which is how the screen is arranged.
 *
 * Grouped by what the operator came to do rather than by what the vendor sells:
 * somebody registering an OAuth application is doing the same work whether it is
 * Google's or Dropbox's, and nothing about that work resembles pointing a game
 * server at Steam.
 */
export type IntegrationCategory =
    "Security" | "OAuth apps" | "Networking" | "Games" | "Chat" | "Translation" | "Mobile" | "Models";

/** The order the screen shows them in, and the line under each heading. Security
 *  first because it is the one group that is about refusing things rather than
 *  reaching them. */
export const INTEGRATION_CATEGORIES: ReadonlyArray<{ name: IntegrationCategory; hint: string }> = [
    {
        name: "Security",
        // i18n-ignore the Integrations screen says it through lib/integrations/registry-words.ts
        hint: "What checks a file, an address or a visitor before Polaris trusts it."
    },
    {
        name: "OAuth apps",
        // i18n-ignore the Integrations screen says it through lib/integrations/registry-words.ts
        hint: "Applications you register with a provider so people here can link that account or sign in with it."
    },
    {
        name: "Networking",
        // i18n-ignore the Integrations screen says it through lib/integrations/registry-words.ts
        hint: "How a deployment is reached from outside: names, records and tunnels."
    },
    {
        name: "Games",
        // i18n-ignore the Integrations screen says it through lib/integrations/registry-words.ts
        hint: "The stores and accounts a game server needs to install, update and let people in."
    },
    // i18n-ignore the Integrations screen says it through lib/integrations/registry-words.ts
    { name: "Chat", hint: "What conversations and calls here can reach." },
    // i18n-ignore the Integrations screen says it through lib/integrations/registry-words.ts
    { name: "Translation", hint: "The services the Translate app can send text to." },
    // i18n-ignore the Integrations screen says it through lib/integrations/registry-words.ts
    { name: "Mobile", hint: "How phones get the Polaris app." }
];

/**
 * Something this deployment knows that a vendor's form is asking for.
 *
 * None of these can be guessed from the other side: the redirect URI is decided
 * by the address Polaris answers on, and the three public pages are the ones a
 * review desk will open. Naming them per step is what puts each value beside the
 * form that wants it, instead of in one list at the bottom that an operator has
 * to match up by eye.
 */
export type IntegrationSetupValue =
    | "appName"
    | "appDescription"
    | "redirectUri"
    | "homeUrl"
    | "privacyUrl"
    | "termsUrl"
    | "logoUrl"
    | "domain";

/**
 * A page on the vendor's own site that produces what the dialog is asking for.
 *
 * The point is to land the operator where the only thing left is to press the
 * vendor's own button, so the URL carries whatever that vendor lets it carry.
 * Most of them carry nothing, which is why the dialog still shows the values to
 * paste; Cloudflare pre-ticks its permissions and GitHub creates the whole app.
 */
export interface IntegrationSetupLink {
    /** What pressing it does, in the imperative. */
    label: string;
    url: string;
    /** One line, when the step needs a word about why it exists. */
    help?: string;
    /** What this step asks to be pasted in, shown beside it ready to copy. */
    values?: readonly IntegrationSetupValue[];
}

export interface IntegrationCatalogEntry {
    /** Stable slug; the Integration row's provider and the marketplace key. */
    slug: string;
    name: string;
    category: IntegrationCategory;
    /** One-line marketplace summary. */
    summary: string;
    /** A short paragraph shown on the configure screen. */
    description: string;
    /** Vendor docs, or null for a card that stands for several vendors. */
    docsUrl: string | null;
    /** Where the credential is actually created, in the order the steps happen.
     *  Empty for an integration whose dialog creates it (GitHub) or builds the
     *  link itself from what the operator picked (Cloudflare). */
    setupLinks?: readonly IntegrationSetupLink[];
    /** Whether this integration authenticates with an API key. */
    requiresApiKey: boolean;
    apiKeyLabel?: string;
    apiKeyHelp?: string;
    /** Models only: what a repository runs on when this is the provider picked.
     *  One sensible default each, so connecting a key is the whole setup - the
     *  field still accepts any specifier the runtime understands. */
    defaultModel?: { label: string; slug: string };
    /** Models only: whether a key can be had without paying for one, which is
     *  the first thing somebody choosing between sixty providers wants to know.
     *  Absent means the provider bills from the first token. */
    freeTier?: FreeTier;
}

/** What to do when a scan integration flags an uploaded file. */
export type ScanAction = "block" | "quarantine" | "notify";

export const SCAN_ACTIONS: ReadonlyArray<{ value: ScanAction; label: string; help: string }> = [
    {
        value: "block",
        // i18n-ignore the Integrations screen says it through lib/integrations/registry-words.ts
        label: "Block the upload",
        help: "Reject the file and remove it. The uploader is told it was rejected."
    },
    {
        value: "quarantine",
        // i18n-ignore the Integrations screen says it through lib/integrations/registry-words.ts
        label: "Quarantine the file",
        help: "Keep the file but move it out of the destination into a quarantine folder."
    },
    // i18n-ignore the Integrations screen says it through lib/integrations/registry-words.ts
    { value: "notify", label: "Keep and notify only", help: "Store the file and just alert you." }
];

/** VirusTotal's non-secret config, with the enforced defaults. */
export interface VirusTotalConfig {
    /** Scan files uploaded to drop points. On by default once enabled. */
    scanDropPoints: boolean;
    /** What to do when a file is flagged. Defaults to blocking the upload. */
    onDetection: ScanAction;
}

export const VIRUSTOTAL_DEFAULTS: VirusTotalConfig = { scanDropPoints: true, onDetection: "block" };

/** Read a stored VirusTotal config object, applying defaults for missing keys. */
export function readVirusTotalConfig(
    config: Record<string, unknown> | undefined
): VirusTotalConfig {
    const action = config?.onDetection;
    const onDetection: ScanAction =
        action === "quarantine" || action === "notify" || action === "block"
            ? action
            : VIRUSTOTAL_DEFAULTS.onDetection;
    return {
        scanDropPoints: config?.scanDropPoints !== false,
        onDetection
    };
}

/** Dymo's non-secret config, with enforced defaults. */
export interface DymoConfig {
    /** Verify the visitor's IP on share-link and drop-point access. On by default. */
    verifyAccessIp: boolean;
    /** Dymo IP conditions that deny access (NegativeIPRules), e.g. FRAUD, PROXY, VPN. */
    deny: string[];
}

/** The IP rules an operator can toggle. Some are Dymo premium features. */
export const DYMO_IP_RULES: ReadonlyArray<{ value: string; label: string; premium?: boolean }> = [
    // i18n-ignore the Integrations screen says it through lib/integrations/registry-words.ts
    { value: "FRAUD", label: "Fraudulent / malicious" },
    // i18n-ignore the Integrations screen says it through lib/integrations/registry-words.ts
    { value: "PROXY", label: "Proxy" },
    // i18n-ignore the Integrations screen says it through lib/integrations/registry-words.ts
    { value: "VPN", label: "VPN" },
    // i18n-ignore the Integrations screen says it through lib/integrations/registry-words.ts
    { value: "TOR_NETWORK", label: "Tor exit node", premium: true },
    // i18n-ignore the Integrations screen says it through lib/integrations/registry-words.ts
    { value: "HIGH_RISK_SCORE", label: "High risk score", premium: true }
];

export const DYMO_DEFAULTS: DymoConfig = { verifyAccessIp: true, deny: ["FRAUD"] };

/** Read a stored Dymo config, keeping only known rules and applying defaults. */
export function readDymoConfig(config: Record<string, unknown> | undefined): DymoConfig {
    const valid = new Set(DYMO_IP_RULES.map((rule) => rule.value));
    const raw = Array.isArray(config?.deny) ? (config?.deny as unknown[]) : [];
    const deny = raw.filter(
        (value): value is string => typeof value === "string" && valid.has(value)
    );
    return {
        verifyAccessIp: config?.verifyAccessIp !== false,
        deny: deny.length > 0 ? deny : DYMO_DEFAULTS.deny
    };
}

/**
 * The gateway's non-secret settings.
 *
 * An OpenAI-compatible endpoint brings no catalog with it, so everything a
 * provider would normally publish has to be stated here: which model to ask for
 * and how much it can hold. The two limits are not optional - a run that does
 * not know them caps its answers at 32000 tokens and turns compaction off for
 * the whole run, which reads as the agent giving up halfway.
 */
export interface GatewayConfig {
    /** The endpoint's OpenAI-compatible base URL, e.g. https://host/v1. */
    baseUrl: string;
    /** The model id the endpoint serves. */
    model: string;
    /** Context window, in tokens. */
    context: number;
    /** Largest answer, in tokens. */
    maxOutput: number;
}

/** Read a stored gateway config. Missing numbers come back as 0, which is what
 *  the dialog and the save action both treat as "not set yet". */
export function readGatewayConfig(config: Record<string, unknown> | undefined): GatewayConfig {
    const text = (value: unknown): string => (typeof value === "string" ? value : "");
    const count = (value: unknown): number =>
        typeof value === "number" && value > 0 ? Math.floor(value) : 0;
    return {
        baseUrl: text(config?.baseUrl),
        model: text(config?.model),
        context: count(config?.context),
        maxOutput: count(config?.maxOutput)
    };
}

export const INTEGRATIONS: readonly IntegrationCatalogEntry[] = [
    {
        slug: "virustotal",
        name: "VirusTotal",
        category: "Security",
        summary: "Scan uploaded files against 70+ antivirus engines.",
        description:
            // i18n-ignore the Integrations screen says it through lib/integrations/registry-words.ts
            "Automatically scans files uploaded to your drop points with the VirusTotal Public API and alerts you when something is flagged. Choose whether a detection blocks, quarantines, or just notifies.",
        docsUrl: "https://docs.virustotal.com/reference/overview",
        setupLinks: [
            // i18n-ignore the Integrations screen says it through lib/integrations/registry-words.ts
            { label: "Get your API key", url: "https://www.virustotal.com/gui/my-apikey" }
        ],
        requiresApiKey: true,
        apiKeyLabel: "Public API key",
        apiKeyHelp:
            "Find it under your VirusTotal profile -> API key. The free Public API allows about 4 lookups per minute."
    },
    {
        slug: "dymo",
        name: "Dymo API",
        category: "Security",
        summary: "Verify a visitor's IP and block fraud, proxies and VPNs.",
        description:
            // i18n-ignore the Integrations screen says it through lib/integrations/registry-words.ts
            "When someone opens a share link or a drop point, Polaris checks their IP with the Dymo API and blocks access if it matches the conditions you choose (fraudulent, proxy, VPN, ...). Fails open on an API error so a hiccup never locks out your visitors.",
        docsUrl: "https://docs.tpeoficial.com/docs/dymo-api/private/ip-validation",
        // i18n-ignore the Integrations screen says it through lib/integrations/registry-words.ts
        setupLinks: [{ label: "Create an API key", url: "https://tpe.li/new-api-key" }],
        requiresApiKey: true,
        apiKeyLabel: "API key"
    },
    {
        slug: "criminalip",
        name: "Criminal IP",
        category: "Security",
        summary: "Block addresses already known for scanning or attacks.",
        description:
            // i18n-ignore the Integrations screen says it through lib/integrations/registry-words.ts
            "The firewall asks Criminal IP about addresses it sees in your traffic and blocks the ones that match the conditions you choose. Lookups happen in the background, never while a request is waiting, and the answer is cached - so a slow or unreachable provider can never slow down or open up your site.",
        docsUrl: "https://www.criminalip.io/developer/api/get-ip-summary",
        setupLinks: [
            // i18n-ignore the Integrations screen says it through lib/integrations/registry-words.ts
            { label: "Get your API key", url: "https://www.criminalip.io/mypage/information" }
        ],
        requiresApiKey: true,
        apiKeyLabel: "API key",
        apiKeyHelp: "It is on the My Information page, under API Key."
    },
    {
        slug: "github",
        name: "GitHub",
        category: "OAuth apps",
        summary: "Let people connect their GitHub, sign in with it, and deploy their repositories.",
        description:
            // i18n-ignore the Integrations screen says it through lib/integrations/registry-words.ts
            "Create a GitHub App in one click and Polaris can build private repositories, register self-hosted runners, and give everyone here a Connect button for their own GitHub account. Each person then sees their own repositories and nobody else's, and can sign in with the account they linked if you allow it.",
        docsUrl: "https://docs.github.com/apps/creating-github-apps",
        requiresApiKey: true,
        apiKeyLabel: "Personal Access Token",
        apiKeyHelp:
            "A fine-grained token on the repositories you want to deploy, with Contents: Read and Deployments: Read and write (or a classic token with the 'repo' scope)."
    },
    {
        slug: "google",
        name: "Google",
        category: "OAuth apps",
        summary:
            "Let people connect their Google account, sign in with it, and show their calendar.",
        description:
            // i18n-ignore the Integrations screen says it through lib/integrations/registry-words.ts
            "Connect a Google Cloud OAuth client and everyone here gets a Connect button for their own Google account. Their events then appear in the Tasks calendar, read-only, and they can sign in with the account they linked if you allow it. Polaris never holds a credential that reaches everybody's calendar - only the access each person granted.",
        docsUrl: "https://developers.google.com/identity/protocols/oauth2",
        setupLinks: [
            {
                // i18n-ignore the Integrations screen says it through lib/integrations/registry-words.ts
                label: "Fill in the consent screen",
                url: "https://console.cloud.google.com/auth/branding",
                help: "Google refuses to create a client until this exists. Audience: External, unless everybody here is in the same Workspace. Name the app exactly Polaris - verification compares it against the name on the home page - and give it these three URLs and the logo.",
                values: ["appName", "homeUrl", "privacyUrl", "termsUrl", "logoUrl"]
            },
            {
                // i18n-ignore the Integrations screen says it through lib/integrations/registry-words.ts
                label: "Add the authorized domain",
                url: "https://console.cloud.google.com/auth/branding",
                help: "Same page, under Authorized domains. Every URL above has to sit on it, and Google rejects an IP address outright - this needs a domain name.",
                values: ["domain"]
            },
            {
                // i18n-ignore the Integrations screen says it through lib/integrations/registry-words.ts
                label: "Prove you own the domain",
                url: "https://search.google.com/search-console",
                help: "Verification refuses a home page that is 'not registered to you'. Add the domain in Search Console, signed in as the account that owns this Cloud project, and complete the DNS check it gives you.",
                values: ["domain"]
            },
            {
                // i18n-ignore the Integrations screen says it through lib/integrations/registry-words.ts
                label: "Create an OAuth client",
                url: "https://console.cloud.google.com/auth/clients/create",
                help: "Application type: Web application. Google has no way to pre-fill the form, so paste this into Authorized redirect URIs.",
                values: ["redirectUri"]
            },
            {
                // i18n-ignore the Integrations screen says it through lib/integrations/registry-words.ts
                label: "Enable the Calendar API",
                url: "https://console.cloud.google.com/apis/library/calendar-json.googleapis.com",
                help: "On the same project. Without it the client authorizes fine and every calendar comes back empty."
            },
            {
                // i18n-ignore the Integrations screen says it through lib/integrations/registry-words.ts
                label: "Enable the Tasks API",
                url: "https://console.cloud.google.com/apis/library/tasks.googleapis.com",
                help: "Same project. It puts each person's Google Tasks on their calendar; without it the calendars still sync, with no tasks."
            },
            {
                // i18n-ignore the Integrations screen says it through lib/integrations/registry-words.ts
                label: "Publish the app",
                url: "https://console.cloud.google.com/auth/audience",
                help: "A new client is in Testing, where only the accounts listed as test users may authorize and everybody else is refused with access_denied. Publishing lifts that. Until you are ready to, add each person as a test user instead."
            },
            {
                // i18n-ignore the Integrations screen says it through lib/integrations/registry-words.ts
                label: "Submit it for verification",
                url: "https://console.cloud.google.com/auth/verification",
                help: "The last step, and the only one that removes the 'Google hasn't verified this app' warning. Reading a calendar is a sensitive scope, so Google wants the pages above, the domain proved, a reason for the scope, and a video of somebody connecting an account. Published but unverified works - everyone just has to click through the warning first."
            }
        ],
        requiresApiKey: true,
        apiKeyLabel: "Client secret",
        apiKeyHelp:
            "Shown once when the client is created, and downloadable from the client afterward."
    },
    {
        slug: "microsoft",
        name: "Microsoft",
        category: "OAuth apps",
        summary: "Let people connect their Microsoft account and keep backups in their OneDrive.",
        description:
            // i18n-ignore the Integrations screen says it through lib/integrations/registry-words.ts
            "Register an Entra application and everyone here gets a Connect button for their own Microsoft account. Their OneDrive can then be chosen as a backup destination, and Polaris only ever touches the folder it creates there. Polaris holds no credential that reaches anybody's files - only the access each person granted.",
        docsUrl: "https://learn.microsoft.com/entra/identity-platform/quickstart-register-app",
        setupLinks: [
            {
                // i18n-ignore the Integrations screen says it through lib/integrations/registry-words.ts
                label: "Register an application",
                url: "https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/CreateApplicationBlade",
                help: "Supported account types: any organizational directory and personal Microsoft accounts. Paste the redirect URI below into the Web platform."
            },
            {
                // i18n-ignore the Integrations screen says it through lib/integrations/registry-words.ts
                label: "Add the Files.ReadWrite permission",
                url: "https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade",
                help: "Delegated, on the same application. Without it the account links fine and every upload is refused."
            }
        ],
        requiresApiKey: true,
        apiKeyLabel: "Client secret",
        apiKeyHelp: "The secret's value, not its id. Shown once when it is created."
    },
    {
        slug: "dropbox",
        name: "Dropbox",
        category: "OAuth apps",
        summary: "Let people connect their Dropbox and keep backups in it.",
        description:
            // i18n-ignore the Integrations screen says it through lib/integrations/registry-words.ts
            "Create a Dropbox app and everyone here gets a Connect button for their own account. Their Dropbox can then be chosen as a backup destination. An app scoped to its own folder is the one to create: everything Polaris writes then lives in one folder, and nothing else in anybody's Dropbox is reachable from here.",
        docsUrl: "https://www.dropbox.com/developers/reference/getting-started",
        setupLinks: [
            {
                // i18n-ignore the Integrations screen says it through lib/integrations/registry-words.ts
                label: "Create an app",
                url: "https://www.dropbox.com/developers/apps/create",
                help: "Scoped access, app folder. Paste the redirect URI below into the app's OAuth 2 redirect URIs."
            },
            {
                // i18n-ignore the Integrations screen says it through lib/integrations/registry-words.ts
                label: "Grant the file scopes",
                url: "https://www.dropbox.com/developers/apps",
                help: "On the app's Permissions tab: account_info.read, files.metadata.read/write and files.content.read/write. Submit them before linking, or the token comes back without them."
            }
        ],
        requiresApiKey: true,
        apiKeyLabel: "App secret",
        apiKeyHelp: "Shown on the app's Settings tab, next to the app key."
    },
    {
        slug: "steam",
        name: "Steam",
        category: "Games",
        summary: "Let people link their Steam account, so game servers can recognize them.",
        description:
            // i18n-ignore the Integrations screen says it through lib/integrations/registry-words.ts
            "Steam needs nothing registered: it signs people in over OpenID, so the Connect button on everybody's account works the moment this is switched on. A Web API key is optional and buys one thing - the name and avatar beside a linked account, instead of a seventeen-digit number. An ARK server closed by Steam id can then be opened to somebody by their Polaris name.",
        docsUrl: "https://partner.steamgames.com/doc/features/auth",
        setupLinks: [
            {
                // i18n-ignore the Integrations screen says it through lib/integrations/registry-words.ts
                label: "Get a Web API key",
                url: "https://steamcommunity.com/dev/apikey",
                help: "Optional. Only used to read the display name and avatar of an account somebody has linked."
            }
        ],
        requiresApiKey: false,
        apiKeyLabel: "Web API key",
        apiKeyHelp: "Optional. Without it a linked account shows its Steam id rather than its name."
    },
    {
        slug: "epic",
        name: "Epic Games",
        category: "Games",
        summary: "Let people link their Epic account, so game servers can recognize them.",
        description:
            // i18n-ignore the Integrations screen says it through lib/integrations/registry-words.ts
            "Register a product in Epic's developer portal and everyone here gets a Connect button for their own Epic account. Polaris reads the account id and the display name, which is what a server needs to tell one player from another. Games bought on the Epic Store carry no Steam id at all, so for those players this is the only id there is. The longest setup on this screen: Epic wants an application, a verified domain and a brand review before it will let anybody outside your own organization authorize.",
        docsUrl: "https://dev.epicgames.com/docs/epic-account-services/getting-started",
        setupLinks: [
            {
                // i18n-ignore the Integrations screen says it through lib/integrations/registry-words.ts
                label: "Create a product",
                url: "https://dev.epicgames.com/portal",
                help: "Everything else hangs off a product, so it is the first thing to make. The organization it belongs to is created with your account."
            },
            {
                // i18n-ignore the Integrations screen says it through lib/integrations/registry-words.ts
                label: "Create a client, and register the redirect URI on it",
                url: "https://dev.epicgames.com/portal",
                help: "Product settings -> Clients -> New client. Policy type Custom with 'User required' checked, which is what a client that signs a person in needs; leave every feature disabled, since Polaris only reads who authorized. Paste this into its redirect URLs.",
                values: ["redirectUri"]
            },
            {
                // i18n-ignore the Integrations screen says it through lib/integrations/registry-words.ts
                label: "Create the application and link the client to it",
                url: "https://dev.epicgames.com/portal",
                help: "Product settings -> Epic Account Services. Brand settings take the name, the 128x128 logo and these URLs; Permissions needs only Basic Profile, which is always on; Linked clients has to name the client you just made, or the two never meet.",
                values: ["appName", "homeUrl", "privacyUrl", "logoUrl"]
            },
            {
                // i18n-ignore the Integrations screen says it through lib/integrations/registry-words.ts
                label: "Verify your domain",
                url: "https://dev.epicgames.com/docs/epic-online-services/accounts-and-social/eos-epic-account-services/brand-review/domain-verification",
                help: "Organization settings -> the domain, then the TXT record Epic gives you at your DNS host. Despite the name, the value is public once it is in DNS - it proves the domain is yours and nothing else. The site it points at has to be reachable without signing in and name your organization and product; the home page above does.",
                values: ["domain"]
            },
            {
                // i18n-ignore the Integrations screen says it through lib/integrations/registry-words.ts
                label: "Save the draft, then submit it for review",
                url: "https://dev.epicgames.com/docs/epic-account-services/brand-review/brand-review-process",
                help: "Until it passes, only accounts in your own organization can authorize - everybody else is turned away, and your own sees an unverified warning it can click through. That is enough to finish this setup and prove it works; the review is what opens it to everyone else."
            },
            {
                // i18n-ignore the Integrations screen says it through lib/integrations/registry-words.ts
                label: "Copy the client id and secret",
                url: "https://dev.epicgames.com/portal",
                help: "Product settings -> SDK download and credentials, which lists every client. The secret is shown when the client is created; if it was not kept, make a new client rather than guessing."
            }
        ],
        requiresApiKey: true,
        apiKeyLabel: "Client secret",
        apiKeyHelp: "Shown once when the client is created, next to its id."
    },
    {
        slug: "minecraft",
        name: "Minecraft",
        category: "Games",
        summary:
            "Let people link their Minecraft account, so a server can be opened to them by name.",
        description:
            // i18n-ignore the Integrations screen says it through lib/integrations/registry-words.ts
            "A separate Entra application from the Microsoft one: this asks only for Xbox sign-in, and Microsoft gates the Minecraft API behind an application it has approved. Once it is connected, linking an account hands Polaris the username as Mojang spells it - which is exactly what a server's player list is keyed by.",
        docsUrl: "https://learn.microsoft.com/entra/identity-platform/quickstart-register-app",
        setupLinks: [
            {
                // i18n-ignore the Integrations screen says it through lib/integrations/registry-words.ts
                label: "Register an application",
                url: "https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/CreateApplicationBlade",
                help: "Personal Microsoft accounts only. Paste the redirect URI below into the Web platform."
            },
            {
                // i18n-ignore the Integrations screen says it through lib/integrations/registry-words.ts
                label: "Apply for the Minecraft API",
                url: "https://help.minecraft.net/hc/en-us/articles/16254801392141",
                help: "Microsoft approves each application before it may read a Minecraft profile. Without it, linking gets as far as Xbox and stops."
            }
        ],
        requiresApiKey: true,
        apiKeyLabel: "Client secret",
        apiKeyHelp: "The secret's value, not its id. Shown once when it is created."
    },
    {
        slug: "discord",
        name: "Discord",
        category: "Chat",
        summary: "Let people link their Discord account, so game servers can recognize them.",
        description:
            // i18n-ignore the Integrations screen says it through lib/integrations/registry-words.ts
            "Register an application in Discord's developer portal and everyone here gets a Connect button for their own Discord account. Polaris reads the account id and the name they go by, which is what a FiveM server's door is keyed by, and records it against their Polaris account instead of leaving it to be read out over chat. It also reads their address and the servers they are in, which is what the consent screen will say. The shortest setup on this screen: an application, a redirect URI, and the secret. Signing in with a Discord account is a separate switch below, and it starts off.",
        docsUrl: "https://discord.com/developers/docs/topics/oauth2",
        setupLinks: [
            {
                // i18n-ignore the Integrations screen says it through lib/integrations/registry-words.ts
                label: "Create an application",
                url: "https://discord.com/developers/applications",
                help: "New Application, then a name. Nothing else on the first screen matters here - Polaris does not use a bot, and a bot connected as a channel is a different application from this one.",
                values: ["appName"]
            },
            {
                // i18n-ignore the Integrations screen says it through lib/integrations/registry-words.ts
                label: "Register the redirect URI on it",
                url: "https://discord.com/developers/applications",
                help: "The application -> OAuth2 -> Redirects. Discord matches this string exactly and accepts no wildcard, so paste it whole.",
                values: ["redirectUri"]
            },
            {
                // i18n-ignore the Integrations screen says it through lib/integrations/registry-words.ts
                label: "Copy the client id and secret",
                url: "https://discord.com/developers/applications",
                help: "Both on the OAuth2 tab. Reset Secret shows the value once; if it was not kept, reset it again rather than guessing."
            }
        ],
        requiresApiKey: true,
        apiKeyLabel: "Client secret",
        apiKeyHelp: "The OAuth2 tab's client secret, shown once when it is reset."
    },
    {
        slug: "spotify",
        name: "Spotify",
        category: "Chat",
        summary: "Let people show what they are listening to, and listen along with each other.",
        description:
            // i18n-ignore the Integrations screen says it through lib/integrations/registry-words.ts
            "Create an app in Spotify's developer dashboard and everyone here gets a Connect button for their own Spotify. Beside their name, people who share it then see the song they are playing, and can press Listen along to hear it on their own Spotify. Spotify only lets an app control playback for a Premium account, so Listen along says so to anybody without one; showing the song works for everybody. Spotify also requires a secure (https) address for this Polaris, and keeps an app in development mode unless it is approved: in that mode the app's owner needs Premium and only the accounts added under User Management - five at most - can link. Past that, Last.fm shows the song for everybody with no limit.",
        docsUrl: "https://developer.spotify.com/documentation/web-api/concepts/apps",
        setupLinks: [
            {
                // i18n-ignore the Integrations screen says it through lib/integrations/registry-words.ts
                label: "Create an app",
                url: "https://developer.spotify.com/dashboard/create",
                help: "Copy each value below into the field of the same name - the home page URL goes in Website - and check Web API where it asks which APIs the app uses.",
                values: ["appName", "appDescription", "homeUrl", "redirectUri"]
            },
            {
                // i18n-ignore the Integrations screen says it through lib/integrations/registry-words.ts
                label: "Add the people who will link",
                url: "https://developer.spotify.com/dashboard",
                help: "The app -> Settings -> User Management: each person's name and the address of their Spotify account. There is no way around this list for most deployments: Spotify only lifts it (extended quota) for registered businesses with at least 250,000 monthly users, applied for from the app's Quota extension Request tab. Anybody not on it is refused by Spotify rather than by Polaris."
            },
            {
                // i18n-ignore the Integrations screen says it through lib/integrations/registry-words.ts
                label: "Copy the client id and secret",
                url: "https://developer.spotify.com/dashboard",
                help: "The app -> Settings -> Basic Information. View client secret shows it."
            }
        ],
        requiresApiKey: true,
        apiKeyLabel: "Client secret",
        apiKeyHelp: "On the app's Basic Information page, under View client secret."
    },
    {
        slug: "lastfm",
        name: "Last.fm",
        category: "Chat",
        summary: "Show what people are listening to, for everybody, through Last.fm.",
        description:
            // i18n-ignore the Integrations screen says it through lib/integrations/registry-words.ts
            "Paste a Last.fm API key and anyone here can type their Last.fm username under Connected accounts. Beside their name, people who share it then see the song they are scrobbling - from Spotify or any other player connected to Last.fm. Unlike a Spotify app, it has no five-person limit and needs no Premium. Listen along opens the song in Spotify from the beginning rather than in step.",
        docsUrl: "https://www.last.fm/api/show/user.getRecentTracks",
        setupLinks: [
            {
                // i18n-ignore the Integrations screen says it through lib/integrations/registry-words.ts
                label: "Create an API account",
                url: "https://www.last.fm/api/account/create",
                help: "Any application name and description; the callback URL can stay empty. Last.fm shows the API key straight after."
            }
        ],
        requiresApiKey: true,
        apiKeyLabel: "API key",
        apiKeyHelp:
            "The API key Last.fm shows for the application. The shared secret is not needed."
    },
    {
        slug: "krisp",
        name: "Krisp",
        category: "Chat",
        summary: "Use a licensed noise filter in calls instead of the free one.",
        description:
            // i18n-ignore the Integrations screen says it through lib/integrations/registry-words.ts
            "Calls already remove background noise with two free models that run in the browser and cost nothing. This is for an operator who has licensed a better one - Krisp being the one people ask for, since it is what Discord runs. Krisp does not publish its browser SDK for anyone to install, so what goes here is your own build of it: the address it is served from and the token it authenticates with. Both reach the browser, because that is where a filter on a microphone runs, and only ever a browser sitting in a call.",
        docsUrl: "https://krisp.ai/developers/",
        setupLinks: [
            {
                // i18n-ignore the Integrations screen says it through lib/integrations/registry-words.ts
                label: "Get the SDK and a license",
                url: "https://krisp.ai/developers/",
                help: "Krisp licenses per seat and hands over a build to host yourself. Any filter published as a module with the same shape works here - it does not have to be theirs."
            }
        ],
        requiresApiKey: true,
        apiKeyLabel: "Token",
        apiKeyHelp: "Whatever the filter authenticates with. Leave blank if yours needs none."
    },
    {
        slug: "apple-signing",
        name: "iPhone app signing",
        category: "Mobile",
        summary: "Optional. Install the iPhone app from this Polaris, without the App Store.",
        description:
            // i18n-ignore the Integrations screen says it through lib/integrations/registry-words.ts
            "Optional. Sign the iPhone app with your own Apple Developer account so people install it from this Polaris without the App Store.",
        docsUrl: "https://developer.apple.com/programs/",
        requiresApiKey: true
    },
    {
        slug: "apple-push",
        name: "Apple push",
        category: "Chat",
        summary: "Ring iPhones like a phone call, with the app closed.",
        description:
            // i18n-ignore the Integrations screen says it through lib/integrations/registry-words.ts
            "Calls already ring on Android with the app closed, and on an iPhone while the app is open. With the app closed, iOS only wakes it for a push sent through Apple, which needs a key from a paid Apple Developer account. Paste it here and a call to anybody with the iPhone app rings it like a phone call: the system's own call screen, over the lock screen, with Answer and Decline.",
        docsUrl: "https://developer.apple.com/documentation/pushkit",
        setupLinks: [
            {
                // i18n-ignore the Integrations screen says it through lib/integrations/registry-words.ts
                label: "Create the key",
                url: "https://developer.apple.com/account/resources/authkeys/list",
                help: "Certificates, Identifiers & Profiles > Keys > +, with Apple Push Notifications service (APNs) checked. Note its Key ID and download the .p8 file."
            },
            {
                // i18n-ignore the Integrations screen says it through lib/integrations/registry-words.ts
                label: "Find your Team ID",
                url: "https://developer.apple.com/account",
                help: "Shown under Membership details in your Apple Developer account."
            }
        ],
        requiresApiKey: true,
        apiKeyLabel: "Key file (.p8)",
        apiKeyHelp: "The whole .p8 file as downloaded, first and last lines included. Apple lets you download it once."
    },
    {
        slug: "tenor",
        name: "Tenor",
        category: "Chat",
        summary: "Search GIFs and stickers from the chat composer.",
        description:
            // i18n-ignore the Integrations screen says it through lib/integrations/registry-words.ts
            "Adds a GIF and sticker search to the picker in Chat. Without it the picker still works - emoji, the images each person has kept, and anything sent by pasting its address - and only the search tab is missing. A chosen GIF is fetched once and stored here like any other attachment, so a conversation never asks Tenor for anything and nobody is told who read what.",
        docsUrl: "https://developers.google.com/tenor/guides/quickstart",
        setupLinks: [
            {
                // i18n-ignore the Integrations screen says it through lib/integrations/registry-words.ts
                label: "Create an API key",
                url: "https://console.cloud.google.com/apis/credentials",
                help: "Tenor is a Google API, so the key is an ordinary Google Cloud API key. Enable the Tenor API on the project first."
            }
        ],
        requiresApiKey: true,
        apiKeyLabel: "API key",
        apiKeyHelp: "A Google Cloud API key with the Tenor API enabled on its project."
    },
    {
        slug: "myinstants",
        name: "MyInstants",
        category: "Chat",
        summary: "A higher search allowance for the soundboard's MyInstants tab.",
        description:
            // i18n-ignore the Integrations screen says it through lib/integrations/registry-words.ts
            "The soundboard's MyInstants search works without a key, on an allowance of 100 searches a day for this server. A key raises it to 100 an hour. Searches go from this server, never from a browser, and a chosen sound is stored here like any upload.",
        docsUrl: "https://www.myinstants.com/api/v1/",
        setupLinks: [
            {
                // i18n-ignore the Integrations screen says it through lib/integrations/registry-words.ts
                label: "Ask for a key",
                url: "https://www.myinstants.com/api/v1/",
                help: "MyInstants hands out production keys on request; the API page says how to ask."
            }
        ],
        requiresApiKey: true,
        apiKeyLabel: "API key",
        apiKeyHelp: "The production key MyInstants sent you."
    },
    {
        slug: "giphy",
        name: "Giphy",
        category: "Chat",
        summary: "Search GIFs and stickers from the chat composer.",
        description:
            // i18n-ignore the Integrations screen says it through lib/integrations/registry-words.ts
            "The same search as Tenor, out of a Giphy account instead. Connect either one - the picker does not say which answered, and if both are connected Giphy does. A chosen GIF is fetched once and stored here like any other attachment, so a conversation never asks Giphy for anything and nobody is told who read what.",
        docsUrl: "https://developers.giphy.com/docs/api",
        setupLinks: [
            {
                // i18n-ignore the Integrations screen says it through lib/integrations/registry-words.ts
                label: "Create an API key",
                url: "https://developers.giphy.com/dashboard/",
                help: "An API key from a Giphy app. The free tier is rate-limited per day, which is ordinarily far more than a chat uses."
            }
        ],
        requiresApiKey: true,
        apiKeyLabel: "API key",
        apiKeyHelp: "The API key from your Giphy app, not the SDK key from a client-side example."
    },
    {
        // Configured by its own dialog (provider, key, test tile) and read by
        // lib/map-imagery.ts; the providers and their terms are in lib/map-layers.ts.
        slug: "satellite-imagery",
        name: "Satellite imagery",
        category: "Chat",
        summary: "Sharper satellite and hybrid maps for shared locations.",
        description:
            // i18n-ignore the Integrations screen says it through lib/integrations/registry-words.ts
            "Shared locations use free Sentinel-2 imagery, which turns soft at street level. With a MapTiler or Esri key the satellite and hybrid maps stay sharp much closer in. Tiles still come through Polaris, so the provider never sees who is looking or where, and the key never reaches a browser.",
        docsUrl: "https://docs.maptiler.com/cloud/api/tiles/",
        setupLinks: [
            {
                // i18n-ignore the Integrations screen says it through lib/integrations/registry-words.ts
                label: "Create a MapTiler key",
                url: "https://cloud.maptiler.com/account/keys/",
                help: "The free plan is enough for a small team, and asks for the MapTiler logo beside the map. Leave the key without allowed origins: tiles are requested by this server, not by a browser."
            },
            {
                // i18n-ignore the Integrations screen says it through lib/integrations/registry-words.ts
                label: "Or create an ArcGIS API key",
                url: "https://developers.arcgis.com/documentation/security-and-authentication/api-key-authentication/tutorials/create-an-api-key/",
                help: "An ArcGIS Location Platform account, and an API key with the basemaps privilege. The first 2 million tiles a month are free."
            }
        ],
        requiresApiKey: true,
        apiKeyLabel: "API key",
        apiKeyHelp: "Checked with a test tile before it is saved. Stored encrypted."
    },
    {
        slug: "cloudflare",
        name: "Cloudflare",
        category: "Networking",
        summary: "Create your DNS records and expose apps with no port-forwarding.",
        description:
            // i18n-ignore the Integrations screen says it through lib/integrations/registry-words.ts
            "Connect an API token and Polaris writes your zones' DNS records and gives each app its own tunnel, so nothing is typed into a DNS panel and no ports are opened. One token can do both, or connect DNS and tunnels separately. A connector token can also be pasted here to run a single server-wide tunnel instead.",
        docsUrl: "https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/",
        requiresApiKey: true,
        apiKeyLabel: "Tunnel token",
        apiKeyHelp:
            "The token shown when you create a tunnel (Zero Trust -> Networks -> Tunnels -> Install connector)."
    },
    {
        slug: "dns-accounts",
        name: "DNS",
        category: "Networking",
        summary: "Create DNS records at DigitalOcean, Hetzner, Porkbun, Route 53 or Vercel.",
        description:
            // i18n-ignore the Integrations screen says it through lib/integrations/registry-words.ts
            "Polaris writes the records of the domains in these accounts itself: addresses, certificates, mail and game servers.",
        docsUrl: null,
        requiresApiKey: true
    },
    {
        slug: "ngrok",
        name: "ngrok",
        category: "Networking",
        summary: "Expose deployed apps through an ngrok tunnel, no port-forwarding.",
        description:
            // i18n-ignore the Integrations screen says it through lib/integrations/registry-words.ts
            "Runs an ngrok agent from this server that forwards inbound traffic to Polaris. Good for quick public access; a reserved domain (ngrok paid) is recommended for a stable URL.",
        docsUrl: "https://ngrok.com/docs/agent/",
        setupLinks: [
            {
                // i18n-ignore the Integrations screen says it through lib/integrations/registry-words.ts
                label: "Get your authtoken",
                url: "https://dashboard.ngrok.com/get-started/your-authtoken"
            }
        ],
        requiresApiKey: true,
        apiKeyLabel: "Authtoken"
    },
    {
        slug: "tailscale",
        name: "Tailscale",
        category: "Networking",
        summary: "Sign Polaris in to your tailnet with an auth key instead of a link.",
        description:
            // i18n-ignore the Integrations screen says it through lib/integrations/registry-words.ts
            "Remote access through Tailscale signs in with a link you open. Save an auth key here and Polaris signs in with it instead, with nothing to open.",
        docsUrl: "https://tailscale.com/kb/1085/auth-keys",
        setupLinks: [
            {
                // i18n-ignore the Integrations screen says it through lib/integrations/registry-words.ts
                label: "Generate an auth key",
                url: "https://login.tailscale.com/admin/settings/keys"
            }
        ],
        requiresApiKey: true,
        apiKeyLabel: "Auth key",
        apiKeyHelp:
            // i18n-ignore the Integrations screen says it through lib/integrations/registry-words.ts
            "Starts with tskey-auth-. A reusable key keeps working if Polaris has to sign in again."
    },
    {
        slug: "duckdns",
        name: "DuckDNS",
        category: "Networking",
        summary: "Free dynamic DNS - keep a subdomain pointed at your changing IP.",
        description:
            // i18n-ignore the Integrations screen says it through lib/integrations/registry-words.ts
            "Points a free <name>.duckdns.org subdomain at this server's public IP and keeps it updated as your ISP address changes, so a home box stays reachable. DuckDNS also resolves *.<name>.duckdns.org, so it works as a wildcard base for app subdomains.",
        docsUrl: "https://www.duckdns.org/spec.jsp",
        // i18n-ignore the Integrations screen says it through lib/integrations/registry-words.ts
        setupLinks: [{ label: "Get your token", url: "https://www.duckdns.org/" }],
        requiresApiKey: true,
        apiKeyLabel: "Token",
        apiKeyHelp: "Shown at the top of the page once you sign in."
    },
    // Models. These are what the Agents app runs on: a key here is the operator's
    // own account with that provider, and Polaris adds nothing to the bill. A run
    // is handed every connected key rather than only the one its model needs, so
    // a model whose provider is not connected falls back instead of failing.
    {
        slug: "anthropic",
        name: "Anthropic",
        category: "Models",
        summary: "Run agents on Claude models.",
        description:
            // i18n-ignore an AI provider's catalog entry, said as it is (see model-providers)
            "Connects your Anthropic account so agents can run on Claude. Polaris hands the key to a run over an authenticated call and never writes a copy into your repositories, so rotating it here takes effect everywhere at once. Usage is billed by Anthropic directly.",
        docsUrl: "https://docs.claude.com/en/api/overview",
        setupLinks: [
            // i18n-ignore an AI provider's catalog entry, said as it is (see model-providers)
            { label: "Create an API key", url: "https://console.anthropic.com/settings/keys" }
        ],
        requiresApiKey: true,
        apiKeyLabel: "API key",
        apiKeyHelp: "Starts with sk-ant-. Needs no particular scope.",
        // i18n-ignore an AI provider's catalog entry, said as it is (see model-providers)
        defaultModel: { label: "Claude (Anthropic)", slug: "anthropic/claude-opus" }
    },
    {
        slug: "openai",
        name: "OpenAI",
        category: "Models",
        summary: "Run agents on GPT models.",
        description:
            // i18n-ignore an AI provider's catalog entry, said as it is (see model-providers)
            "Connects your OpenAI account so agents can run on GPT models. The key is held here and handed to a run over an authenticated call, never copied into your repositories. Usage is billed by OpenAI directly.",
        docsUrl: "https://platform.openai.com/docs/api-reference",
        // i18n-ignore an AI provider's catalog entry, said as it is (see model-providers)
        setupLinks: [{ label: "Create an API key", url: "https://platform.openai.com/api-keys" }],
        requiresApiKey: true,
        apiKeyLabel: "API key",
        apiKeyHelp: "A project key works. Give it access to the models you want agents to use.",
        // i18n-ignore an AI provider's catalog entry, said as it is (see model-providers)
        defaultModel: { label: "GPT (OpenAI)", slug: "openai/gpt-luna" }
    },
    {
        slug: "google-ai",
        name: "Google AI",
        category: "Models",
        summary: "Run agents on Gemini models.",
        description:
            // i18n-ignore an AI provider's catalog entry, said as it is (see model-providers)
            "Connects Google AI Studio so agents can run on Gemini. The key is held here and handed to a run over an authenticated call, never copied into your repositories. Usage is billed by Google directly.",
        docsUrl: "https://ai.google.dev/gemini-api/docs",
        // i18n-ignore an AI provider's catalog entry, said as it is (see model-providers)
        setupLinks: [{ label: "Create an API key", url: "https://aistudio.google.com/apikey" }],
        requiresApiKey: true,
        apiKeyLabel: "API key",
        apiKeyHelp: "From AI Studio, not a Google Cloud service account.",
        // i18n-ignore an AI provider's catalog entry, said as it is (see model-providers)
        defaultModel: { label: "Gemini (Google)", slug: "google/gemini-3.1-flash-lite" },
        freeTier: {
            kind: "free",
            note: "AI Studio keys carry a free tier, with per-model daily limits."
        }
    },
    {
        slug: "xai",
        name: "xAI",
        category: "Models",
        summary: "Run agents on Grok models.",
        description:
            // i18n-ignore an AI provider's catalog entry, said as it is (see model-providers)
            "Connects your xAI account so agents can run on Grok. The key is held here and handed to a run over an authenticated call, never copied into your repositories. Usage is billed by xAI directly.",
        docsUrl: "https://docs.x.ai/",
        // i18n-ignore an AI provider's catalog entry, said as it is (see model-providers)
        setupLinks: [{ label: "Create an API key", url: "https://console.x.ai/" }],
        requiresApiKey: true,
        apiKeyLabel: "API key",
        // i18n-ignore an AI provider's catalog entry, said as it is (see model-providers)
        defaultModel: { label: "Grok (xAI)", slug: "xai/grok" }
    },
    {
        slug: "deepseek",
        name: "DeepSeek",
        category: "Models",
        summary: "Run agents on DeepSeek models.",
        description:
            // i18n-ignore an AI provider's catalog entry, said as it is (see model-providers)
            "Connects your DeepSeek account so agents can run on its coding and reasoning models, which cost a fraction of the frontier ones. The key is held here and handed to a run over an authenticated call, never copied into your repositories.",
        docsUrl: "https://api-docs.deepseek.com/",
        // i18n-ignore an AI provider's catalog entry, said as it is (see model-providers)
        setupLinks: [{ label: "Create an API key", url: "https://platform.deepseek.com/api_keys" }],
        requiresApiKey: true,
        apiKeyLabel: "API key",
        // i18n-ignore an AI provider's catalog entry, said as it is (see model-providers)
        defaultModel: { label: "DeepSeek Pro", slug: "deepseek/deepseek-pro" },
        freeTier: { kind: "trial", note: "A block of tokens on signup, with no card." }
    },
    {
        slug: "moonshot",
        name: "Moonshot AI",
        category: "Models",
        summary: "Run agents on Kimi models.",
        description:
            // i18n-ignore an AI provider's catalog entry, said as it is (see model-providers)
            "Connects your Moonshot AI account so agents can run on Kimi. The key is held here and handed to a run over an authenticated call, never copied into your repositories. Usage is billed by Moonshot directly.",
        docsUrl: "https://platform.moonshot.ai/docs",
        setupLinks: [
            // i18n-ignore an AI provider's catalog entry, said as it is (see model-providers)
            { label: "Create an API key", url: "https://platform.moonshot.ai/console/api-keys" }
        ],
        requiresApiKey: true,
        apiKeyLabel: "API key",
        // i18n-ignore an AI provider's catalog entry, said as it is (see model-providers)
        defaultModel: { label: "Kimi K3 (Moonshot AI)", slug: "moonshotai/kimi-k3" }
    },
    {
        slug: "groq",
        name: "Groq",
        category: "Models",
        summary: "Open models, answered in a fraction of the time.",
        description:
            // i18n-ignore an AI provider's catalog entry, said as it is (see model-providers)
            "Connects your Groq account so agents can run on the open models it serves (GPT OSS, Qwen, Llama) at speeds no other provider matches. Good for the runs where waiting costs more than the tokens do. Usage is billed by Groq directly.",
        docsUrl: "https://console.groq.com/docs/overview",
        // i18n-ignore an AI provider's catalog entry, said as it is (see model-providers)
        setupLinks: [{ label: "Create an API key", url: "https://console.groq.com/keys" }],
        requiresApiKey: true,
        apiKeyLabel: "API key",
        // i18n-ignore an AI provider's catalog entry, said as it is (see model-providers)
        defaultModel: { label: "GPT OSS 120B (Groq)", slug: "groq/openai/gpt-oss-120b" },
        freeTier: {
            kind: "free",
            note: "A free tier with no card, capped per minute rather than metered."
        }
    },
    {
        slug: "cerebras",
        name: "Cerebras",
        category: "Models",
        summary: "Open models on wafer-scale hardware.",
        description:
            // i18n-ignore an AI provider's catalog entry, said as it is (see model-providers)
            "Connects your Cerebras account so agents can run on the open models it serves (GLM, GPT OSS, Gemma). Like Groq, it trades the frontier models for speed. Usage is billed by Cerebras directly.",
        docsUrl: "https://inference-docs.cerebras.ai/",
        // i18n-ignore an AI provider's catalog entry, said as it is (see model-providers)
        setupLinks: [{ label: "Create an API key", url: "https://cloud.cerebras.ai/platform/" }],
        requiresApiKey: true,
        apiKeyLabel: "API key",
        // i18n-ignore an AI provider's catalog entry, said as it is (see model-providers)
        defaultModel: { label: "GLM 4.7 (Cerebras)", slug: "cerebras/zai-glm-4.7" },
        freeTier: { kind: "free", note: "A daily token allowance with no card." }
    },
    {
        slug: "openrouter",
        name: "OpenRouter",
        category: "Models",
        summary: "One key for models from many providers.",
        description:
            // i18n-ignore an AI provider's catalog entry, said as it is (see model-providers)
            "Routes agent runs through OpenRouter, which serves models from several providers behind one credential. Useful when you want a model Polaris has no direct integration for, or one key instead of several. Usage is billed by OpenRouter directly.",
        docsUrl: "https://openrouter.ai/docs",
        // i18n-ignore an AI provider's catalog entry, said as it is (see model-providers)
        setupLinks: [{ label: "Create an API key", url: "https://openrouter.ai/settings/keys" }],
        requiresApiKey: true,
        apiKeyLabel: "API key",
        apiKeyHelp: "Starts with sk-or-. Set a spend limit on it if you want a ceiling.",
        // i18n-ignore an AI provider's catalog entry, said as it is (see model-providers)
        defaultModel: { label: "MiniMax M2.5 (OpenRouter)", slug: "openrouter/minimax-m2.5" },
        freeTier: {
            kind: "free",
            note: "The models suffixed :free cost nothing per token, within a request limit."
        }
    },
    {
        slug: "enigma",
        name: "Enigma",
        category: "Models",
        summary: "Run agents through an OpenAI-compatible gateway.",
        description:
            // i18n-ignore an AI provider's catalog entry, said as it is (see model-providers)
            "Points agent runs at an OpenAI-compatible endpoint instead of a provider key, so a run reuses whatever coding-agent subscription is already behind it rather than metering a second one. The endpoint has to be reachable from wherever runs happen: a loopback address works for runs on this box and not for runs on GitHub-hosted machines.",
        docsUrl: "https://github.com/FJRG2007/enigma",
        requiresApiKey: true,
        apiKeyLabel: "Token",
        apiKeyHelp:
            "Whatever the endpoint expects. Leave it blank if it accepts unauthenticated calls from this network.",
        // i18n-ignore an AI provider's catalog entry, said as it is (see model-providers)
        defaultModel: { label: "Your gateway's model", slug: "openai-compatible/byok" }
    },

    // Text translation for the Translate app, billed per character by the
    // provider. Every request goes through the paid-request gate
    // (`provider-pause.ts`), see `deepl.ts` and `google-translate.ts`.
    {
        slug: "deepl",
        name: "DeepL", // i18n-ignore a product's own name
        category: "Translation",
        // i18n-ignore the Integrations screen says it through lib/integrations/registry-words.ts
        summary: "Translate text with DeepL.",
        description:
            // i18n-ignore the Integrations screen says it through lib/integrations/registry-words.ts
            "Lets the Translate app send text to DeepL with your key. Free and Pro keys both work. The key stays on this server; usage is billed by DeepL.",
        docsUrl: "https://developers.deepl.com/docs/getting-started/intro",
        setupLinks: [
            // i18n-ignore the Integrations screen says it through lib/integrations/registry-words.ts
            { label: "Get your API key", url: "https://www.deepl.com/your-account/keys" }
        ],
        requiresApiKey: true,
        // i18n-ignore the Integrations screen says it through lib/integrations/registry-words.ts
        apiKeyLabel: "Authentication key",
        apiKeyHelp:
            // i18n-ignore the Integrations screen says it through lib/integrations/registry-words.ts
            "From your DeepL account -> API keys. A key ending in :fx is a Free key."
    },
    {
        slug: "google-translate",
        name: "Google Cloud Translation", // i18n-ignore a product's own name
        category: "Translation",
        // i18n-ignore the Integrations screen says it through lib/integrations/registry-words.ts
        summary: "Translate text with Google Cloud Translation.",
        description:
            // i18n-ignore the Integrations screen says it through lib/integrations/registry-words.ts
            "Lets the Translate app send text to Google Cloud Translation with your API key. The key stays on this server; usage is billed by Google Cloud.",
        docsUrl: "https://docs.cloud.google.com/translate/docs/basic/translating-text",
        setupLinks: [
            // i18n-ignore the Integrations screen says it through lib/integrations/registry-words.ts
            { label: "Create an API key", url: "https://console.cloud.google.com/apis/credentials" }
        ],
        requiresApiKey: true,
        // i18n-ignore the Integrations screen says it through lib/integrations/registry-words.ts
        apiKeyLabel: "API key",
        apiKeyHelp:
            // i18n-ignore the Integrations screen says it through lib/integrations/registry-words.ts
            "Enable the Cloud Translation API on the project, then restrict the key to it."
    },

    // The rest of the model providers are not here: they are rows in the stored
    // catalog (`provider-catalog.ts`), thousands of them, and this module ships
    // to the browser. Screens page through them on the server.

    // Keys that only turn speech into text, for Polar's dictation.
    ...SEEDED_SPEECH_INTEGRATIONS
];

/** Look up a catalog entry by slug. */
export function findIntegration(slug: string): IntegrationCatalogEntry | undefined {
    return INTEGRATIONS.find((entry) => entry.slug === slug);
}

/** The hand-written model providers. The rest of the catalog is stored, and
 *  read on the server (`provider-catalog-snapshot.ts`). */
export const MODEL_INTEGRATIONS = INTEGRATIONS.filter((entry) => entry.category === "Models");

/** What a hand-written model provider is called, for a client component. Any
 *  other provider's name is sent by the server with the row that needs it. */
export function modelProviderName(slug: string): string {
    return MODEL_INTEGRATIONS.find((entry) => entry.slug === slug)?.name ?? slug;
}

/** The rest of the marketplace. */
export const SERVICE_INTEGRATIONS = INTEGRATIONS.filter((entry) => entry.category !== "Models");
