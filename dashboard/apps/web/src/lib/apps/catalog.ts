/**
 * The Polaris app marketplace catalog: the fixed set of apps Polaris knows how
 * to install and run. This is code, not data - each entry (a manifest) describes
 * what the app is, how it is installed, what capabilities it provides, and how
 * its dashboard is rendered. A matching InstalledApp row records each install
 * (target, config, secret, status). New apps are added here.
 *
 * Mirrors the shape of lib/integrations/registry.ts. Installing a
 * `compose-template` app reuses Deploy (a compose stack on a chosen DeployTarget
 * with the same storage/volume picker), so this catalog never grows its own
 * runtime.
 */

import { ARK_MAPS, DEFAULT_ARK_MAP, MINECRAFT_SOFTWARE, OLLAMA_VERSION, gameOfServer } from "@polaris/core";
import { DNS_BLOCKER_KEYWORDS, GAME_SERVERS_BASE, INSTALLED_BASE, VPN_KEYWORDS } from "@/lib/apps";
import { NATIVE_APPS, isNativeApp } from "@/lib/apps/native-apps";
import {
    Bot,
    Bug,
    CalendarDays,
    ChartColumn,
    Gamepad2,
    Handshake,
    Joystick,
    Activity,
    Languages,
    ShieldCheck,
    Cloud,
    House,
    Mails,
    ScanFace,
    Video,
    RadioTower,
    ShieldBan,
    Wrench,
    Waypoints,
    UtensilsCrossed,
    type LucideIcon
} from "lucide-react";

export type AppCategory =
    "Messaging" | "Productivity" | "AI" | "Games" | "Game servers" | "Home" | "Tools";

/** What an installed app provides, driving derived nav and which adapted
 *  dashboard is mounted. An app may declare several. */
export type AppCapability =
    | "messaging-channel"
    | "ai-assistant"
    | "game-manager"
    | "game-server"
    | "camera-hub"
    | "matter-bridge"
    | "mqtt-broker"
    | "home-hub"
    | "mail-server"
    | "dns-blocker"
    | "vpn"
    | "tool";

/** How an app is provisioned. `compose-template` runs a compose stack via Deploy;
 *  `builtin` is served by the dashboard itself (no container); `integration`
 *  defers to the integrations catalog for credential-only providers. */
/** `deploy-template` is one of Deploy's one-click templates, listed in the
 *  marketplace and deployed by Deploy's own template flow into a project. */
export type AppInstallMethod = "compose-template" | "builtin" | "integration" | "deploy-template";

/** How an installed app's detail view is rendered. `builtin` mounts a
 *  manifest-keyed panel; `generic` reuses Deploy's logs/metrics/terminal/files
 *  panels; `iframe` embeds the app's own UI. */
export type AppDashboardKind = "builtin" | "generic" | "iframe";

/** One choice of a settings field rendered as a select. */
export interface TemplateEnvOption {
    value: string;
    label: string;
}

/**
 * A shape a settings value has to fit, named rather than spelled out at each
 * field so the wizard, the settings form and the save path judge it identically.
 *
 * `jvm-heap` exists because free text here is not free: the JVM accepts `8G` and
 * dies on `8GB`, and the death is a container restart loop with the reason buried
 * in a log nobody opens. A server sat down for ten days on exactly that.
 */
export type EnvValueFormat = "jvm-heap" | "seconds";

/** A single environment variable the install wizard collects or defaults. */
export interface TemplateEnvVar {
    key: string;
    label: string;
    help?: string;
    /** Default value; when `secret`, prefilled values are never echoed back. */
    default?: string;
    secret?: boolean;
    required?: boolean;
    /** When set, the value must be one of these and the form renders a select. */
    options?: TemplateEnvOption[];
    /** A shape the value has to fit beyond being text, for the fields where free
     *  text reaches a runtime that will reject it. */
    format?: EnvValueFormat;
    /** Minted at install time as a random secret (an app's own admin password),
     *  never shown and never asked for. Implies `secret`. */
    generated?: boolean;
    /**
     * Written in front of a generated value.
     *
     * For a credential whose format is not "a random string": LiveKit's keys are
     * a YAML map, so the variable it reads has to be `name: secret` rather than
     * the secret alone. The prefix is part of the manifest because it is part of
     * what that container accepts, and minting a value it refuses to start with
     * is a failure nobody can see from here.
     */
    generatedPrefix?: string;
    /** Editable from the installed app's settings after the install. */
    tunable?: boolean;
    /** Groups tunables under a heading in the settings form. */
    group?: string;
    /**
     * The default is written for a server that runs plugins, so it is seeded only
     * when the software chosen at install actually runs them.
     *
     * A Minecraft server's software is chosen in the same form as this value, and
     * a plugin has no build for a modded server - so seeding Paper's plugins onto
     * a NeoForge server put three entries on its list that could never install,
     * two of them reported on screen as projects Modrinth had never heard of.
     */
    pluginServersOnly?: boolean;
}

/** A volume the app needs. The install wizard offers the same choice as Deploy:
 *  a server-local volume or a NAS-backed mount. */
export interface TemplateVolume {
    /** Stable name within the stack, e.g. "data". */
    name: string;
    /** Where it mounts inside the container, e.g. "/data". */
    mountPath: string;
    /** Human label for the storage-picker step. */
    label: string;
}

/** A container port the app exposes, used to render the app's URL/route. */
export interface TemplatePort {
    container: number;
    /** http | tcp | udp - udp matters for game servers. */
    protocol: "http" | "tcp" | "udp";
    label?: string;
    /** The host port to publish on, when the app is reached by typing an address
     *  rather than through the proxy: a game server has to answer on the port its
     *  players' clients assume. Taken as a starting point - a second server on the
     *  same machine gets the next free one. */
    host?: number;
}

/** The compose-template install descriptor. Either a published `image` or a
 *  `build` context (relative to the repo) is required. Consumed by the install
 *  wizard and the app-install service that drives Deploy. */
export interface AppComposeTemplate {
    image?: string;
    /** Build context path relative to the repo root, for first-party apps. */
    build?: string;
    env?: TemplateEnvVar[];
    volumes?: TemplateVolume[];
    ports?: TemplatePort[];
    /** Handed the machine's NVIDIA cards when the server it lands on has any,
     *  and run on the CPU where it has none. */
    gpu?: boolean;
}

export interface AppManifest {
    /** Stable id; the InstalledApp row's catalog key and the marketplace slug. */
    id: string;
    name: string;
    category: AppCategory;
    icon: LucideIcon;
    /** One-line marketplace summary. */
    summary: string;
    /** A short paragraph shown on the install screen. */
    description: string;
    /** Vendor/docs link. */
    docsUrl?: string;
    /**
     * Other words the store search finds this app by: what people call the
     * thing it is when that is in neither its name nor its summary. Somebody
     * looking for a DNS blocker types "dns" or "pi-hole", not "Network filter".
     */
    keywords?: readonly string[];
    installMethod: AppInstallMethod;
    capabilities: AppCapability[];
    dashboard: AppDashboardKind;
    /** Required when installMethod is "compose-template". */
    template?: AppComposeTemplate;
    /** A license the operator has to accept before the app may run (Minecraft's
     *  EULA). Shown on the install button; installing is the acceptance. */
    consent?: { label: string; url: string };
    /** Only one instance per Polaris (e.g. the messaging hub); the wizard then
     *  installs or opens the existing one instead of allowing duplicates. */
    singleton?: boolean;
    /**
     * One install for the whole Polaris rather than one per person who installs
     * it. Only for a `singleton`.
     *
     * An app that turns a feature on - Places, Tools, the mail server - is on for
     * everybody the moment anybody installs it, because what it gates is read
     * instance-wide (see `install-presence`). So a second administrator is shown
     * the one that exists rather than offered a second copy of it.
     */
    instanceWide?: boolean;
    /**
     * The screen this app IS, for one whose install has nothing to manage.
     *
     * Most installs are a container, and their page is the right place to land:
     * it starts, stops, redeploys and removes the thing. An app that runs nothing
     * has none of that, and its install page is a row of buttons that do not
     * apply over a status that will always read "not running" - so opening it
     * lands here instead, and so does every link that names the install.
     */
    opensAt?: string;
    /**
     * Where an administrator changes how this app works for the whole Polaris,
     * for an app that has such settings. It is what the app's menu under
     * Management > Polaris apps offers as Settings, and where
     * /admin/apps/<id>/settings sends them - a native app's own page there, or
     * an installable app's settings screen among its own routes.
     */
    settingsAt?: string;
    /** Declared but not yet installable - shown locked in the marketplace. */
    comingSoon?: boolean;
    /**
     * Somebody else's software that Polaris only wraps and deploys, for an app
     * whose manifest names no image to read that off. It lists the app in the
     * user marketplace rather than with Polaris's own.
     */
    thirdParty?: boolean;
    /** The Deploy template an entry stands for, for `deploy-template`. */
    deployTemplate?: string;
    /** Where the app's own logo is served from, for an entry Polaris has the
     *  project's mark for (`AppMark` draws it instead of the icon). */
    logo?: string;
    /** Not offered in the marketplace: it is created from inside another app that
     *  owns it (a Minecraft server is created by the Game servers app). Still a
     *  real manifest - it is what the install is made from. */
    internal?: boolean;
    /**
     * The app that creates this one, by catalog id. Only for an `internal`
     * manifest, and it is what says which app that is.
     *
     * Without it every screen that lists installs has to decide for itself that
     * six Minecraft servers and a camera relay are not six-and-one apps somebody
     * installed - and each decides differently, or not at all. The category is
     * not that answer: an app genuinely offered under "Game servers" would be
     * swept up by it.
     */
    ownedBy?: string;
    /**
     * Superseded, and kept only so installs that already exist still resolve.
     *
     * An app that shipped, was installed by people, and has since been folded into
     * another one cannot simply be deleted from here: `findApp` would stop finding
     * it, and every screen that names an install would fall back to printing a
     * catalog id. So the manifest stays, is never offered again, and the install
     * is migrated to its successor the next time its owner opens the app.
     */
    legacy?: boolean;
    /**
     * The Polaris release an app from the published catalog needs, when this
     * dashboard is older: listed, not installable, with "needs Polaris X - Update".
     */
    needsPolaris?: string;
    /** Came from the published catalog (`runtime-catalog-schema.ts`), not this image. */
    runtime?: { readonly version: string };
}

// i18n-ignore (marked per line below): manifest words are data; screens draw them through `app-words.ts` and the `catalog` namespace.
export const POLARIS_APP_CATALOG: readonly AppManifest[] = [
    {
        // Every small job somebody opens a website for, done here instead. It is
        // one app rather than a dozen because the jobs share their halves: the
        // thing that resizes an image is the thing that optimizes it, and both
        // are one upload away from the one that reads its metadata.
        //
        // Installing it runs nothing. The conversions use engines Polaris already
        // carries for Drive and Office, and the one job that needs something more
        // - video - brings its own worker the first time somebody uses it, on the
        // machine they pick, exactly as a camera does for Places. A Polaris where
        // nobody trims a video never downloads the thing that trims videos.
        id: "tools",
        name: "Tools",
        category: "Tools",
        icon: Wrench,
        opensAt: "/tools",
        summary: "Convert, resize, optimize, trim and translate - without leaving Polaris.",
        description:
            "The jobs people open a random website for, and hand somebody else's server their files to do: turning a PDF into a Word document, an image into another format, a spreadsheet into a CSV. Resize and optimize images, read what a file actually contains, trim and mute a video, shorten a link, translate a passage. The files stay on your own machine, and nothing is uploaded anywhere it was not already.", // i18n-ignore
        installMethod: "builtin",
        capabilities: ["tool"],
        dashboard: "builtin",
        singleton: true,
        instanceWide: true
    },
    {
        // Everybody's calendars, Polaris's own and the ones people link from
        // Google, Microsoft, iCloud or any CalDAV server. Installing it runs
        // nothing: it is the app's screens and its sync job, served by the
        // dashboard, and uninstalling leaves every calendar where it was for the
        // day it comes back.
        id: "calendar",
        name: "Calendar",
        category: "Productivity",
        icon: CalendarDays,
        opensAt: "/calendar",
        settingsAt: "/calendar/admin",
        summary: "Your calendars and the ones you link, with invitations and booking pages.",
        description:
            "Keep calendars in Polaris and see Google, Outlook, iCloud and any CalDAV calendar beside them, synced both ways. Day, week, month, year and agenda views, repeating events, reminders, invitations people answer from their inbox, finding a time that suits everybody, sharing with people and teams, public links, and booking pages for anybody outside Polaris.", // i18n-ignore
        installMethod: "builtin",
        capabilities: ["tool"],
        dashboard: "builtin",
        singleton: true,
        instanceWide: true
    },
    {
        // Companies, people and opportunities, for one person or for an
        // organization. Installing it runs nothing: it is the app's screens,
        // served by the dashboard, and uninstalling leaves every record where it
        // was for the day it comes back.
        id: "crm",
        name: "CRM",
        category: "Productivity",
        icon: Handshake,
        opensAt: "/crm",
        summary: "Companies, people and the deals you are working, in one pipeline.",
        description:
            "Keep the companies you work with, the people at them and every opportunity from first call to signed deal, in tables you edit in place, with totals under each column. A personal CRM for yourself, or a shared one for an organization with its own roles. Installing it runs nothing; uninstalling keeps every record for when it comes back.", // i18n-ignore
        installMethod: "builtin",
        capabilities: ["tool"],
        dashboard: "builtin",
        singleton: true,
        instanceWide: true
    },
    {
        // Games played in the browser, alone or together in a call. Installing
        // it runs nothing: a game's page is a bundle asset fetched only when
        // somebody opens it, and uninstalling leaves nothing behind.
        id: "arcade",
        name: "Games",
        category: "Games",
        icon: Joystick,
        opensAt: "/games",
        summary: "Games to play on your own, or together from a call.",
        description:
            "Open a game from the Games page, or start one in a call and everyone there can join and see each other play. Games run in the browser and nothing runs on your servers. Admins choose who may play and who may play in calls.", // i18n-ignore
        keywords: ["games", "play", "arcade", "activities"],
        installMethod: "builtin",
        capabilities: ["tool"],
        dashboard: "builtin",
        singleton: true,
        instanceWide: true
    },
    {
        // Public status pages. Installing it adds two scheduled jobs and the
        // screens; nothing is checked until somebody adds a check, and
        // uninstalling stops the checks and keeps every page and its history.
        id: "hospitality",
        name: "Hospitality",
        category: "Productivity",
        icon: UtensilsCrossed,
        opensAt: "/hospitality",
        summary: "Run a bar or restaurant on your own network.",
        description:
            "Keep the menu with prices, taxes and allergens, import it from a spreadsheet and change prices in bulk. Waiters take orders from a phone or tablet and the bar sees them at once, all on the venue's own network, with no internet needed. Uninstalling keeps the menu and every order.", // i18n-ignore
        installMethod: "builtin",
        capabilities: ["tool"],
        dashboard: "builtin",
        singleton: true,
        instanceWide: true
    },
    {
        // Public status pages. Installing it adds two scheduled jobs and the
        // screens; nothing is checked until somebody adds a check, and
        // uninstalling stops the checks and keeps every page and its history.
        id: "status-pages",
        name: "Status pages",
        category: "Productivity",
        icon: Activity,
        opensAt: "/status-pages",
        summary: "Public pages that show whether your services are up.",
        description:
            "Publish a page that shows whether your services are up, with 90 days of uptime from HTTP, TCP, DNS and latency checks Polaris runs itself. Post incidents as they unfold and schedule maintenance ahead. Point checks at your own deployed apps or any address. Uninstalling stops the checks and keeps every page.", // i18n-ignore
        installMethod: "builtin",
        capabilities: ["tool"],
        dashboard: "builtin",
        singleton: true,
        instanceWide: true
    },
    {
        // Visitors to the sites deployed here, and to Polaris itself, read from
        // the edge log and an optional script. Part of every Polaris until it
        // became something to install; installing runs nothing, and its data
        // stays when it is uninstalled (see `optional-app-carry`).
        id: "analytics",
        name: "Analytics",
        category: "Tools",
        icon: ChartColumn,
        opensAt: "/analytics",
        summary: "Who visits the sites you run here, without a cookie banner.",
        description:
            "Visitors, pages, referrers, countries, devices and events for every site deployed here and for Polaris itself, counted from the traffic that already reaches your edge and, if you want more, a small script. No cookies and nothing sent anywhere else. Compare periods, filter by anything, follow a visit page by page, build funnels and goals, and share a site with the people who need its numbers.", // i18n-ignore
        installMethod: "builtin",
        capabilities: ["tool"],
        dashboard: "builtin",
        singleton: true,
        instanceWide: true
    },
    {
        // Errors from the apps deployed here and from Polaris, sent by any
        // Sentry SDK. The same story as Analytics: installing runs nothing.
        id: "telemetry",
        name: "Telemetry",
        category: "Tools",
        icon: Bug,
        opensAt: "/telemetry",
        summary: "What broke in your apps and in Polaris, with the stack trace.",
        description:
            "Point any Sentry SDK at Polaris and every exception lands here, grouped into issues with the stack trace, the release, the runtime, the operating system and the browser it happened on. Resolve, ignore and share a project with the people who fix it. The errors stay on your own server.", // i18n-ignore
        installMethod: "builtin",
        capabilities: ["tool"],
        dashboard: "builtin",
        singleton: true,
        instanceWide: true
    },
    {
        // Text translation. Installing it runs nothing: the browser's own
        // translator, Polar's model and the owner's DeepL or Google keys do
        // the work, and uninstalling keeps nothing running.
        id: "translate",
        name: "Translate",
        category: "Productivity",
        icon: Languages,
        opensAt: "/translate",
        settingsAt: "/translate/settings",
        summary: "Translate text between languages, in the browser or with your own keys.",
        description:
            "Type or paste text and read it in another language as you write, with the language detected for you. Translation runs in the browser where it can, on Polar's model, or on DeepL and Google Cloud with your own keys, and the screen always says which one answered. Your recent translations are kept for you alone. Uninstalling keeps nothing running.", // i18n-ignore
        installMethod: "builtin",
        capabilities: ["tool"],
        dashboard: "builtin",
        singleton: true,
        instanceWide: true
    },
    {
        // Malware, file changes, host hardening and image vulnerabilities on
        // the servers Polaris runs. Part of Servers on every Polaris (see
        // `native-apps`): never offered, installed or uninstalled. Being here
        // runs nothing and downloads nothing: every scan is a one-off container
        // pulled the first time it is needed.
        id: "security-scans",
        name: "Security scans",
        category: "Tools",
        icon: ShieldCheck,
        opensAt: NATIVE_APPS["security-scans"],
        summary: "Malware, file changes, host hardening and image vulnerabilities on your servers.",
        description:
            "Scan app data for malware and quarantine what is found, record file fingerprints and see what changed since, audit each server's own settings and switch on its automatic security updates, and check every app's image for known vulnerabilities with a downloadable software inventory. Scans run one at a time per server, on demand or on a schedule, and nothing keeps running between them.", // i18n-ignore
        installMethod: "builtin",
        capabilities: ["tool"],
        dashboard: "builtin",
        singleton: true,
        instanceWide: true
    },
    {
        // Servers at the operator's cloud accounts. Part of Servers on every
        // Polaris (see `native-apps`). It runs nothing but an hourly read of
        // what the servers created here cost, which reads nothing until an
        // account is connected and a server made at it.
        id: "cloud-servers",
        name: "Cloud servers",
        category: "Tools",
        icon: Cloud,
        opensAt: NATIVE_APPS["cloud-servers"],
        summary: "Create servers at your cloud providers, ready in Polaris as they boot.",
        description:
            "Connect DigitalOcean, Hetzner Cloud, Vultr, Linode, AWS, Azure, Google Cloud or IONOS and create servers from here. Each one joins your Polaris servers on its first boot. Switch them on and off, restart, resize and destroy them, and see what each costs where the provider publishes its prices.", // i18n-ignore
        installMethod: "builtin",
        capabilities: ["tool"],
        dashboard: "builtin",
        singleton: true,
        instanceWide: true
    },
    {
        // Mail at the operator's own domains. Installing it runs nothing and
        // downloads nothing: it puts the Mail server screens here, and the
        // engine is pulled onto a machine only when somebody sets a server up
        // from inside it - so a Polaris that sends no mail of its own never
        // carries a mail server it did not ask for.
        id: "mail-server",
        name: "Mail server",
        category: "Messaging",
        icon: Mails,
        opensAt: "/mail-server",
        summary: "Mail at your own domains, with its DNS written and checked for you.",
        description:
            "Send and receive mail at your own domains. Polaris writes the SPF, DKIM and DMARC records, checks that they are published, and files the DMARC reports receivers send back. Create mailboxes, aliases and forwards from here. Installing downloads nothing: each mail server you set up runs as a container on the machine you choose, and publishes ports 25, 465, 587, 993 and 4190 there.", // i18n-ignore
        installMethod: "builtin",
        capabilities: ["mail-server"],
        dashboard: "builtin",
        singleton: true,
        instanceWide: true
    },
    {
        // A Pi-hole for the house. Installing it runs nothing: it puts the Ad
        // blocker screen here, and the DNS engine starts only when somebody
        // presses Turn on in it - a DNS server answers for every device on the
        // network, so it is never something an install or an update starts.
        id: "dns-blocker",
        name: "Network filter",
        category: "Tools",
        icon: ShieldBan,
        opensAt: "/network-filter",
        summary: "Blocks ads, trackers and malware for every device on your network.",
        keywords: DNS_BLOCKER_KEYWORDS,
        description:
            "A DNS server for your whole network that refuses to look up ad, tracker and malware domains, so phones, TVs and consoles are covered without installing anything on them. Pick blocklists by category, allow or block your own domains, choose an encrypted resolver, and name devices on your network. Installing downloads nothing: the blocker starts on this machine, on port 53, when you turn it on.", // i18n-ignore
        installMethod: "builtin",
        capabilities: ["dns-blocker"],
        dashboard: "builtin",
        singleton: true,
        instanceWide: true
    },
    {
        // The DNS engine behind the Network filter. Never offered on its own: the Ad
        // blocker installs it when somebody turns blocking on and removes it when
        // they turn it off. Its ports are pinned to 53 by that caller, because a
        // DNS server on any other port is one no router can be pointed at.
        id: "dns-blocker-engine",
        name: "Network filter DNS server",
        internal: true,
        ownedBy: "dns-blocker",
        category: "Tools",
        icon: ShieldBan,
        summary: "The DNS server that answers for your network and leaves out what is blocked.",
        description:
            "The resolver behind the Network filter. It answers every lookup on your network, refuses the domains your blocklists name and forwards the rest to the resolver you chose.", // i18n-ignore
        docsUrl: "https://0xerr0r.github.io/blocky/",
        installMethod: "compose-template",
        capabilities: ["dns-blocker"],
        dashboard: "generic",
        singleton: true,
        instanceWide: true,
        template: {
            // Published by CI (.github/workflows/dashboard-publish.yml, `dnsblock`
            // job) from dashboard/services/dns-blocker into the dashboard's own
            // public package: Blocky, with an entrypoint that writes the
            // configuration Polaris renders (BLOCKY_CONFIG_BASE64).
            image: "ghcr.io/fjrg2007/polaris-dashboard:latest-service-dns-blocker",
            build: "dashboard/services/dns-blocker",
            ports: [{ container: 53, protocol: "udp", host: 53, label: "DNS" }], // i18n-ignore
            // The query log and the lists Polaris writes, kept across redeploys.
            volumes: [{ name: "query-log", mountPath: "/logs", label: "Query log" }] // i18n-ignore
        }
    },
    {
        // Polaris's own VPN: people connect from the Polaris app or extension to
        // servers run here. Installing it runs nothing. The device network (a
        // Tailscale-compatible control server, `vpn-engine`) is an optional
        // integration switched on in its settings, and starts only when an
        // administrator presses Turn on there.
        id: "vpn",
        name: "VPN",
        category: "Tools",
        icon: Waypoints,
        opensAt: "/vpn",
        settingsAt: "/admin/apps/vpn/settings",
        summary: "A private VPN for your people, on your own servers.",
        keywords: VPN_KEYWORDS,
        description:
            "Connect from the Polaris app or browser extension and pick where your traffic comes out, on your own servers. No accounts with anybody else.", // i18n-ignore
        installMethod: "builtin",
        capabilities: ["vpn"],
        dashboard: "builtin",
        singleton: true,
        instanceWide: true
    },
    {
        // The control server behind the VPN (Headscale). Never offered on its own:
        // the VPN installs it on the first Turn on, Turn off stops it and keeps its
        // volume, and only Remove deletes it. Its port is never published on the
        // host's public side: the edge reaches it by the hostname Turn on takes, and
        // the dashboard by this machine's address and the port Deploy gives it.
        id: "vpn-engine",
        name: "VPN control server",
        internal: true,
        ownedBy: "vpn",
        category: "Tools",
        icon: Waypoints,
        summary: "The server your devices sign in to and find each other through.",
        description:
            "The control server behind the VPN. It signs devices in, hands out their addresses and keys, and tells each one which others it may reach. The traffic between devices does not pass through it.", // i18n-ignore
        docsUrl: "https://headscale.net/stable/",
        installMethod: "compose-template",
        capabilities: ["vpn"],
        dashboard: "generic",
        singleton: true,
        instanceWide: true,
        template: {
            // Published by CI (.github/workflows/dashboard-publish.yml, `vpn` job)
            // from dashboard/services/vpn: the pinned Headscale release, with an
            // entrypoint that writes the configuration Polaris renders
            // (HEADSCALE_CONFIG_BASE64).
            image: "ghcr.io/fjrg2007/polaris-dashboard:latest-service-vpn",
            build: "dashboard/services/vpn",
            ports: [{ container: 8080, protocol: "http", label: "Control server" }], // i18n-ignore
            // The database of users and devices, and the server's noise key: what
            // lets every device sign back in after Turn off and Turn on.
            volumes: [{ name: "data", mountPath: "/var/lib/headscale", label: "Devices" }] // i18n-ignore
        }
    },
    {
        // The model server behind Polar's server models: Ollama, one per server an
        // administrator turns it on for under Servers > that server. Never offered
        // on its own. Its port is published on a private address only - the
        // Docker gateway on this machine, loopback on another server, reached over
        // SSH - because Ollama answers anybody who can reach it.
        id: "polar-models-engine",
        name: "Polar model server",
        internal: true,
        category: "AI",
        icon: Bot,
        summary: "Runs open models on one of your servers for Polar.",
        description:
            "Ollama, run on a server of yours so Polar can answer with the models downloaded to it. Nothing leaves that server.", // i18n-ignore
        docsUrl: "https://github.com/ollama/ollama",
        installMethod: "compose-template",
        capabilities: ["ai-assistant"],
        dashboard: "generic",
        template: {
            // The same release the desktop installs (`toolchain/ollama.ts`).
            image: `ollama/ollama:${OLLAMA_VERSION}`,
            ports: [{ container: 11434, protocol: "http", label: "Models API" }], // i18n-ignore
            volumes: [{ name: "models", mountPath: "/root/.ollama", label: "Models" }], // i18n-ignore
            gpu: true
        }
    },
    {
        // One app for every game rather than one per game. Installing it turns the
        // Game servers page on and runs nothing; a game's own runtime arrives the
        // first time somebody creates a server of it, so a Polaris nobody plays ARK
        // on never downloads thirty gigabytes of it.
        id: "game-servers",
        name: "Game servers",
        category: "Game servers",
        icon: Gamepad2,
        opensAt: "/game-servers",
        // Drawn inside /admin/apps/game-servers/settings; the bundle names its
        // pages under `/apps/games` (see app/(app)/game-servers).
        settingsAt: "/apps/games/admin",
        summary: "Create and run Minecraft, ARK and FiveM servers on your own machines.",
        description:
            "Install it once and create as many servers as you want, of any game Polaris knows: Minecraft for PC, phones and consoles, ARK: Survival Evolved, or FiveM for GTA V. Each server gets an address on your domain, a console, player moderation, its own schedule, and the memory it needs for the players you expect. Nothing is downloaded until you create a server, and only for the game that server plays.", // i18n-ignore
        installMethod: "builtin",
        capabilities: ["game-manager"],
        dashboard: "builtin",
        singleton: true,
        consent: { label: "Minecraft EULA", url: "https://www.minecraft.net/eula" } // i18n-ignore
    },
    {
        // Superseded by `game-servers`, and kept so the installs people already
        // have still resolve to a name. Migrated on sight - see `game-install`.
        id: "minecraft-manager",
        name: "Minecraft",
        legacy: true,
        opensAt: "/game-servers",
        category: "Game servers",
        icon: Gamepad2,
        summary: "Create and run as many Minecraft servers as you want.",
        description:
            "The Minecraft server manager. Superseded by Game servers, which creates servers of every game Polaris knows from one page.", // i18n-ignore
        installMethod: "builtin",
        capabilities: ["game-manager"],
        dashboard: "builtin",
        singleton: true
    },
    {
        id: "minecraft",
        name: "Minecraft (Java)",
        internal: true,
        ownedBy: "game-servers",
        category: "Game servers",
        icon: Gamepad2,
        summary: "A Java server for PC players, closed and protected by default.",
        description:
            "Runs a Minecraft: Java Edition server on the machine you choose, with the world on a server-local volume or a NAS. It comes closed: Mojang authentication required, whitelist enforced, command blocks off, and an anticheat and a block-history plugin already installed. Manage it from the Game servers panel: console, players, mods and settings.", // i18n-ignore
        docsUrl: "https://docker-minecraft-server.readthedocs.io/",
        installMethod: "compose-template",
        capabilities: ["game-server"],
        dashboard: "builtin",
        consent: { label: "Minecraft EULA", url: "https://www.minecraft.net/eula" }, // i18n-ignore
        template: {
            // Not `latest`: the Java version is the tag, and the right one depends
            // on the release the server runs - Java 25 for Minecraft 26.x and
            // `LATEST`, Java 21 for the 1.21 line, whose Forge and NeoForge crash on
            // Java 25. This is the starting point; every deploy swaps it for the one
            // the server's VERSION needs (`lib/apps/minecraft/runtime.ts`).
            image: "itzg/minecraft-server:java21",
            env: [
                // Accepted by installing (the card says so); the image refuses to boot
                // without it, so it is not a field anyone can usefully get wrong.
                { key: "EULA", label: "Minecraft EULA", default: "TRUE", required: true }, // i18n-ignore
                // RCON is how the console, the player list and every moderation action
                // reach the server. The image enables it and randomizes the password
                // when unset - which a `docker exec rcon-cli` could then not use, so
                // the install mints one and passes it as the container's own.
                { key: "RCON_PASSWORD", label: "RCON password", generated: true }, // i18n-ignore
                {
                    key: "TYPE",
                    label: "Server software", // i18n-ignore
                    help: "Paper runs plugins and is faster than vanilla. Fabric, Forge and NeoForge run mods.",
                    default: "PAPER",
                    // The same list the create dialog offers, so a server can be
                    // moved to anything it could have been created as. Two lists
                    // meant a server running Purpur that this picker could not
                    // even select.
                    options: MINECRAFT_SOFTWARE.map((entry) => ({
                        value: entry.id,
                        label: entry.name
                    })),
                    tunable: true,
                    group: "Server"
                },
                {
                    key: "VERSION",
                    label: "Minecraft version", // i18n-ignore
                    help: "LATEST tracks the newest release. Pin one (1.21.4) to keep clients and mods matched.",
                    default: "LATEST",
                    tunable: true,
                    group: "Server"
                },
                {
                    // The server's own pause, not Polaris stopping anything. Since
                    // 1.21.2 a Java server stops ticking when the last player
                    // leaves and resumes the instant somebody connects, keeping
                    // its port open the whole time - so it costs nothing, needs
                    // nobody to press start, and is the thing people actually mean
                    // by "stop it when nobody is playing". It frees processor
                    // rather than memory; a server that must give its memory back
                    // is a schedule that stops the container.
                    key: "PAUSE_WHEN_EMPTY_SECONDS",
                    label: "Pause when nobody is playing", // i18n-ignore
                    help: "Seconds with nobody on before the server stops ticking. It keeps its address and comes back the moment somebody joins, so nobody has to start it again. Zero never pauses. Minecraft 1.21.2 and later.",
                    default: "60",
                    format: "seconds",
                    tunable: true,
                    group: "Server"
                },
                {
                    key: "MEMORY",
                    label: "Memory", // i18n-ignore
                    help: "JVM heap, with a unit: 2G or 2048M. Leave the machine at least a gigabyte for itself.",
                    default: "2G",
                    format: "jvm-heap",
                    tunable: true,
                    group: "Server"
                },
                {
                    key: "MOTD",
                    label: "Message of the day", // i18n-ignore
                    help: "The line under the server name in the multiplayer list.",
                    default: "A Minecraft server on Polaris",
                    tunable: true,
                    group: "World"
                },
                {
                    key: "DIFFICULTY",
                    label: "Difficulty", // i18n-ignore
                    default: "easy",
                    options: [
                        { value: "peaceful", label: "Peaceful" }, // i18n-ignore
                        { value: "easy", label: "Easy" }, // i18n-ignore
                        { value: "normal", label: "Normal" }, // i18n-ignore
                        { value: "hard", label: "Hard" } // i18n-ignore
                    ],
                    tunable: true,
                    group: "World"
                },
                {
                    key: "MODE",
                    label: "Game mode", // i18n-ignore
                    default: "survival",
                    options: [
                        { value: "survival", label: "Survival" }, // i18n-ignore
                        { value: "creative", label: "Creative" }, // i18n-ignore
                        { value: "adventure", label: "Adventure" }, // i18n-ignore
                        { value: "spectator", label: "Spectator" } // i18n-ignore
                    ],
                    tunable: true,
                    group: "World"
                },
                {
                    key: "PVP",
                    label: "Player versus player", // i18n-ignore
                    default: "true",
                    options: [
                        { value: "true", label: "Allowed" }, // i18n-ignore
                        { value: "false", label: "Blocked" } // i18n-ignore
                    ],
                    tunable: true,
                    group: "World"
                },
                {
                    key: "SEED",
                    label: "World seed", // i18n-ignore
                    help: "Blank generates a random world. Only applies before the world is created.",
                    tunable: true,
                    group: "World"
                },
                {
                    // The image installs what this lists when it boots, and removes
                    // what is taken off it - so the Mods screen edits this one value
                    // rather than pushing files into a running container.
                    //
                    // The default set is the protection a server exposed to the
                    // internet needs on day one and that nobody installs before the
                    // first griefing: block history to roll a raid back with, and the
                    // permission plugin it is administered through. The anti-cheat is
                    // Polaris's own, installed apart from this list (see
                    // `polaris-anticheat` in the Game servers app). Each carries "?" so
                    // a Minecraft release they have no build for yet warns instead of
                    // stopping the server from booting.
                    //
                    // Both are Bukkit plugins, so they are seeded only onto a server
                    // that runs plugins. A modded server got them too, and no build of
                    // either exists for one: they were drawn on the Mods screen as
                    // projects Modrinth had never heard of, or installed a jar that
                    // brought the server down.
                    key: "MODRINTH_PROJECTS",
                    label: "Mods and plugins", // i18n-ignore
                    help: "Modrinth projects to install, comma separated. Managed from the Mods tab.",
                    default: "coreprotect?,luckperms?",
                    pluginServersOnly: true,
                    tunable: true,
                    group: "Mods"
                },
                {
                    // SpigotMC is where most plugins actually are, and the image
                    // installs them by resource number. Managed from the Mods tab
                    // like the list above; a number here is a plugin fetched on
                    // every start, so a resource that is taken down is a plugin
                    // that stops appearing rather than one that breaks the boot.
                    key: "SPIGET_RESOURCES",
                    label: "SpigotMC plugins", // i18n-ignore
                    help: "SpigotMC resource numbers to install, comma separated. Managed from the Mods tab.",
                    default: "",
                    pluginServersOnly: true,
                    tunable: true,
                    group: "Mods"
                },
                {
                    key: "MODRINTH_DOWNLOAD_DEPENDENCIES",
                    label: "Dependencies", // i18n-ignore
                    help: "Whether a mod's own dependencies are installed with it.",
                    default: "required",
                    options: [
                        { value: "required", label: "Required only" }, // i18n-ignore
                        { value: "optional", label: "Required and optional" }, // i18n-ignore
                        { value: "none", label: "None" } // i18n-ignore
                    ],
                    tunable: true,
                    group: "Mods"
                },
                {
                    key: "RESOURCE_PACK",
                    label: "Resource pack", // i18n-ignore
                    help: "A direct link to the pack's zip. Players are offered it when they join.",
                    tunable: true,
                    group: "World"
                },
                {
                    key: "RESOURCE_PACK_SHA1",
                    label: "Resource pack checksum", // i18n-ignore
                    help: "The pack's SHA-1. Without it clients re-download the pack every time.",
                    tunable: true,
                    group: "World"
                },
                {
                    key: "RESOURCE_PACK_ENFORCE",
                    label: "Require the resource pack", // i18n-ignore
                    help: "On disconnects players who decline it.",
                    default: "false",
                    options: [
                        { value: "false", label: "Optional" }, // i18n-ignore
                        { value: "true", label: "Required" } // i18n-ignore
                    ],
                    tunable: true,
                    group: "World"
                },
                {
                    key: "MAX_PLAYERS",
                    label: "Player slots", // i18n-ignore
                    default: "20",
                    tunable: true,
                    group: "Players"
                },
                {
                    key: "VIEW_DISTANCE",
                    label: "View distance", // i18n-ignore
                    help: "Chunks sent to each player. Lower it if the server struggles.",
                    default: "10",
                    tunable: true,
                    group: "Players"
                },
                {
                    // Security rather than Players: it is the setting that decides
                    // whether a name proves anything at all, and an operator looking
                    // for how the server is closed should not find it filed beside
                    // the render distance.
                    key: "ONLINE_MODE",
                    label: "Mojang authentication", // i18n-ignore
                    help: "Off lets cracked clients in, and anyone can claim any username.",
                    default: "true",
                    options: [
                        { value: "true", label: "Required" }, // i18n-ignore
                        { value: "false", label: "Not required" } // i18n-ignore
                    ],
                    tunable: true,
                    group: "Security"
                },
                {
                    // A new server is reachable the moment it boots, and an open one
                    // is found by scanners within the hour. It starts closed: add
                    // yourself from the Players screen, or turn this off.
                    key: "ENABLE_WHITELIST",
                    label: "Whitelist", // i18n-ignore
                    help: "On means only players you add can join. Add yourself from Players.",
                    default: "true",
                    options: [
                        { value: "true", label: "Enforced" }, // i18n-ignore
                        { value: "false", label: "Anyone may join" } // i18n-ignore
                    ],
                    tunable: true,
                    group: "Players"
                },
                {
                    // The players the server boots already whitelisted, so it is
                    // never created with the whitelist on and nobody on it. Written
                    // by the create flow from the operator's own username; the image
                    // merges it into whatever whitelist.json already holds, so
                    // players added later survive a restart. Not tunable: the list
                    // is managed from Players and the firewall, not as raw text.
                    key: "WHITELIST",
                    label: "Whitelisted players" // i18n-ignore
                },
                {
                    // Same, for who administers it. A server whose creator is not an
                    // operator cannot be moderated from inside the game.
                    key: "OPS",
                    label: "Operators" // i18n-ignore
                },
                {
                    // Applies a whitelist change to whoever is already connected
                    // rather than only to the next person who joins.
                    key: "ENFORCE_WHITELIST",
                    label: "Apply the whitelist immediately", // i18n-ignore
                    default: "true",
                    options: [
                        { value: "true", label: "Yes" }, // i18n-ignore
                        { value: "false", label: "On next join" } // i18n-ignore
                    ],
                    tunable: true,
                    group: "Players"
                },
                {
                    // A command block is an in-game way to run server commands, and
                    // the usual route from "a griefer got in" to "the server is gone".
                    key: "ENABLE_COMMAND_BLOCK",
                    label: "Command blocks", // i18n-ignore
                    help: "Off keeps players from running server commands from inside the world.",
                    default: "false",
                    options: [
                        { value: "false", label: "Blocked" }, // i18n-ignore
                        { value: "true", label: "Allowed" } // i18n-ignore
                    ],
                    tunable: true,
                    group: "Security"
                },
                {
                    key: "ENFORCE_SECURE_PROFILE",
                    label: "Signed chat profiles", // i18n-ignore
                    help: "On rejects clients that cannot prove who they are.",
                    default: "true",
                    options: [
                        { value: "true", label: "Required" }, // i18n-ignore
                        { value: "false", label: "Not required" } // i18n-ignore
                    ],
                    tunable: true,
                    group: "Security"
                },
                {
                    key: "SPAWN_PROTECTION",
                    label: "Spawn protection", // i18n-ignore
                    help: "Blocks in this radius of spawn can only be changed by operators. 0 disables it.",
                    // Off: the owner is an operator on every Polaris server, and
                    // with an operator on the list the game's 16 locks everybody
                    // else out of building near spawn.
                    default: "0",
                    tunable: true,
                    group: "Security"
                },
                {
                    key: "ALLOW_FLIGHT",
                    label: "Allow flight", // i18n-ignore
                    help: "Off kicks anybody the game thinks is floating. Turn it on for modded servers: jetpacks, lag and mod blocks set it off.",
                    default: "false",
                    options: [
                        { value: "false", label: "Off" }, // i18n-ignore
                        { value: "true", label: "On" } // i18n-ignore
                    ],
                    tunable: true,
                    group: "Security"
                }
            ],
            volumes: [{ name: "data", mountPath: "/data", label: "World data" }], // i18n-ignore
            ports: [{ container: 25565, protocol: "tcp", host: 25565, label: "Server port" }] // i18n-ignore
        }
    },
    {
        id: "minecraft-bedrock",
        name: "Minecraft (Bedrock)",
        internal: true,
        ownedBy: "game-servers",
        category: "Game servers",
        icon: Gamepad2,
        summary: "A Bedrock server for phones, consoles and Windows.",
        description:
            "Runs a Minecraft: Bedrock Edition server, the one phones, consoles, tablets and the Windows app connect to. Managed from the same panel as a Java server: console, players, settings. Bedrock has no RCON, so commands are sent to the server's console and the player list is read from it.", // i18n-ignore
        docsUrl: "https://github.com/itzg/docker-minecraft-bedrock-server",
        installMethod: "compose-template",
        capabilities: ["game-server"],
        dashboard: "builtin",
        consent: { label: "Minecraft EULA", url: "https://www.minecraft.net/eula" }, // i18n-ignore
        template: {
            image: "itzg/minecraft-bedrock-server:latest",
            env: [
                { key: "EULA", label: "Minecraft EULA", default: "TRUE", required: true }, // i18n-ignore
                {
                    key: "VERSION",
                    label: "Bedrock version", // i18n-ignore
                    help: "LATEST tracks the newest release.",
                    default: "LATEST",
                    tunable: true,
                    group: "Server"
                },
                {
                    key: "SERVER_NAME",
                    label: "Server name", // i18n-ignore
                    help: "Shown in the friends and servers list.",
                    default: "A Minecraft server on Polaris",
                    tunable: true,
                    group: "World"
                },
                {
                    key: "DIFFICULTY",
                    label: "Difficulty", // i18n-ignore
                    default: "easy",
                    options: [
                        { value: "peaceful", label: "Peaceful" }, // i18n-ignore
                        { value: "easy", label: "Easy" }, // i18n-ignore
                        { value: "normal", label: "Normal" }, // i18n-ignore
                        { value: "hard", label: "Hard" } // i18n-ignore
                    ],
                    tunable: true,
                    group: "World"
                },
                {
                    key: "GAMEMODE",
                    label: "Game mode", // i18n-ignore
                    default: "survival",
                    options: [
                        { value: "survival", label: "Survival" }, // i18n-ignore
                        { value: "creative", label: "Creative" }, // i18n-ignore
                        { value: "adventure", label: "Adventure" } // i18n-ignore
                    ],
                    tunable: true,
                    group: "World"
                },
                {
                    key: "LEVEL_SEED",
                    label: "World seed", // i18n-ignore
                    help: "Blank generates a random world. Only applies before the world is created.",
                    tunable: true,
                    group: "World"
                },
                {
                    key: "MAX_PLAYERS",
                    label: "Player slots", // i18n-ignore
                    default: "10",
                    tunable: true,
                    group: "Players"
                },
                {
                    key: "VIEW_DISTANCE",
                    label: "View distance", // i18n-ignore
                    default: "10",
                    tunable: true,
                    group: "Players"
                },
                {
                    // Bedrock's whitelist. On by default for the same reason Java's
                    // is: a server nobody was let into cannot be griefed.
                    key: "ALLOW_LIST",
                    label: "Allow list", // i18n-ignore
                    help: "On means only players on the allow list can join.",
                    default: "true",
                    options: [
                        { value: "true", label: "Enforced" }, // i18n-ignore
                        { value: "false", label: "Anyone may join" } // i18n-ignore
                    ],
                    tunable: true,
                    group: "Players"
                },
                {
                    // Gamertags the server boots with as operators. Bedrock resolves
                    // each to an XUID at startup, which is also the only way Polaris
                    // can name a Bedrock player before they have ever connected.
                    key: "OPS",
                    label: "Operators" // i18n-ignore
                },
                {
                    key: "ONLINE_MODE",
                    label: "Xbox Live authentication", // i18n-ignore
                    help: "Off lets unauthenticated clients in, and anyone can claim any name.",
                    default: "true",
                    options: [
                        { value: "true", label: "Required" }, // i18n-ignore
                        { value: "false", label: "Not required" } // i18n-ignore
                    ],
                    tunable: true,
                    group: "Security"
                }
            ],
            volumes: [{ name: "data", mountPath: "/data", label: "World data" }], // i18n-ignore
            // Bedrock speaks UDP; published as TCP it answers nothing at all.
            ports: [{ container: 19132, protocol: "udp", host: 19132, label: "Server port" }] // i18n-ignore
        }
    },
    {
        // Superseded by `game-servers`, on the same terms as the Minecraft one.
        id: "ark-manager",
        name: "ARK: Survival Evolved",
        legacy: true,
        category: "Game servers",
        icon: Gamepad2,
        summary: "Create and run as many ARK servers as you want.",
        description:
            "The ARK: Survival Evolved server manager. Superseded by Game servers, which creates servers of every game Polaris knows from one page.", // i18n-ignore
        installMethod: "builtin",
        capabilities: ["game-manager"],
        dashboard: "builtin",
        singleton: true
    },
    {
        id: "ark",
        name: "ARK: Survival Evolved",
        internal: true,
        ownedBy: "game-servers",
        category: "Game servers",
        icon: Gamepad2,
        summary: "An ARK server for PC players, closed to everyone you have not added.",
        description:
            "Runs an ARK: Survival Evolved dedicated server on the machine you choose, with the world on a server-local volume or a NAS. It comes closed: a join password only you have, BattlEye on, an admin password Polaris mints and keeps, and only the players you add allowed in. Manage it from the Game servers panel: console, players, mods and settings.", // i18n-ignore
        docsUrl: "https://github.com/Hermsi1337/docker-ark-server",
        installMethod: "compose-template",
        capabilities: ["game-server"],
        dashboard: "builtin",
        template: {
            image: "hermsi/ark-server:latest",
            env: [
                {
                    // The in-game admin console and RCON share this one password,
                    // and the image ships a default that is printed in its README.
                    // Minted per server by the create flow and shown only to whoever
                    // can already read the server's secrets.
                    //
                    // Deliberately not `generated`: that mints 48 hex characters,
                    // which is right for a password nothing human ever types and
                    // wrong for this one - ARK refuses it at the `enablecheats`
                    // prompt as too long, so the server's own admin cannot get in.
                    // It is minted to the same shape as the join password instead.
                    key: "ADMIN_PASSWORD",
                    label: "Admin password", // i18n-ignore
                    help: "What you type after enablecheats in game. Change it from the server's Access screen.",
                    secret: true,
                    required: true
                },
                {
                    // The other half of the same problem: the image's own default
                    // join password is public. Always written by the create flow,
                    // required so an empty one is refused rather than dropped back
                    // onto the image's. Not tunable - a secret read back masked and
                    // saved again would overwrite the real one with a blank.
                    key: "SERVER_PASSWORD",
                    label: "Join password", // i18n-ignore
                    help: "Players type this when they connect. Change it from the server's Access screen.",
                    secret: true,
                    required: true
                },
                {
                    key: "SESSION_NAME",
                    label: "Server name", // i18n-ignore
                    help: "The name shown in the in-game server browser.",
                    default: "An ARK server on Polaris",
                    tunable: true,
                    group: "World"
                },
                {
                    key: "SERVER_MAP",
                    label: "Map", // i18n-ignore
                    help: "Changing it loads that map's own world. The old one is kept and comes back if you switch back.",
                    default: DEFAULT_ARK_MAP,
                    options: ARK_MAPS.map((map) => ({
                        value: map.value,
                        label:
                            map.requires === "base"
                                ? map.label
                                : `${map.label} (${map.requires === "paid" ? "needs the DLC" : "a separate free download"})`
                    })),
                    tunable: true,
                    group: "World"
                },
                {
                    key: "SERVER_MAP_MOD_ID",
                    label: "Modded map id", // i18n-ignore
                    help: "The Steam Workshop id of a custom map. Leave blank for the maps that ship with the game.",
                    tunable: true,
                    group: "Mods"
                },
                {
                    key: "GAME_MOD_IDS",
                    label: "Mods", // i18n-ignore
                    help: "Steam Workshop ids, comma separated. Installed on the next start.",
                    tunable: true,
                    group: "Mods"
                },
                {
                    key: "MAX_PLAYERS",
                    label: "Player slots", // i18n-ignore
                    default: "20",
                    tunable: true,
                    group: "Players"
                },
                {
                    // Epic clients as well as Steam ones. Off by default because it
                    // widens who can reach the server, and a server is easier to
                    // open later than it is to un-open.
                    key: "ENABLE_CROSSPLAY",
                    label: "Epic Games players", // i18n-ignore
                    help: "On lets Epic clients join as well as Steam ones.",
                    default: "false",
                    options: [
                        { value: "false", label: "Steam only" }, // i18n-ignore
                        { value: "true", label: "Steam and Epic" } // i18n-ignore
                    ],
                    tunable: true,
                    group: "Players"
                },
                {
                    key: "UPDATE_ON_START",
                    label: "Update before starting", // i18n-ignore
                    help: "Keeps the server and its mods current. Off starts faster and drifts behind the clients.",
                    default: "true",
                    options: [
                        { value: "true", label: "Yes" }, // i18n-ignore
                        { value: "false", label: "No" } // i18n-ignore
                    ],
                    tunable: true,
                    group: "Server"
                },
                {
                    key: "VALIDATE_ON_START",
                    label: "Verify the files", // i18n-ignore
                    help: "Has Steam repair a damaged install on each start. Noticeably slower.",
                    default: "false",
                    options: [
                        { value: "false", label: "No" }, // i18n-ignore
                        { value: "true", label: "Yes" } // i18n-ignore
                    ],
                    tunable: true,
                    group: "Server"
                },
                {
                    key: "PRE_UPDATE_BACKUP",
                    label: "Back up before updating", // i18n-ignore
                    default: "true",
                    options: [
                        { value: "true", label: "Yes" }, // i18n-ignore
                        { value: "false", label: "No" } // i18n-ignore
                    ],
                    tunable: true,
                    group: "Server"
                },
                {
                    key: "BACKUP_ON_STOP",
                    label: "Back up when stopping", // i18n-ignore
                    default: "true",
                    options: [
                        { value: "true", label: "Yes" }, // i18n-ignore
                        { value: "false", label: "No" } // i18n-ignore
                    ],
                    tunable: true,
                    group: "Server"
                },
                {
                    key: "WARN_ON_STOP",
                    label: "Warn players before stopping", // i18n-ignore
                    default: "true",
                    options: [
                        { value: "true", label: "Yes" }, // i18n-ignore
                        { value: "false", label: "No" } // i18n-ignore
                    ],
                    tunable: true,
                    group: "Server"
                },
                {
                    // BattlEye is the only anticheat an ARK server has. It stays on
                    // unless somebody deliberately turns it off, and the label says
                    // which way round that is.
                    key: "DISABLE_BATTLEYE",
                    label: "BattlEye anticheat", // i18n-ignore
                    help: "Off means clients are not checked at all.",
                    default: "false",
                    options: [
                        { value: "false", label: "On" }, // i18n-ignore
                        { value: "true", label: "Off" } // i18n-ignore
                    ],
                    tunable: true,
                    group: "Security"
                },
                {
                    // Carries `-exclusivejoin`, which is what makes the server let in
                    // only the players Polaris added. Deliberately not tunable: it is
                    // one string holding several flags, and a free-text edit that
                    // dropped that one word would reopen the server silently. The
                    // Security screen owns it.
                    key: "ARK_EXTRA_OPTS",
                    label: "Launch options" // i18n-ignore
                },
                // The ports the server binds inside its container. Set by the create
                // flow to the ones Polaris published for it, because ARK's raw socket
                // has to be exactly one above its game port on the player's side too -
                // so the two cannot be mapped independently. Not tunable: changing one
                // without republishing is a server nobody can reach.
                { key: "GAME_CLIENT_PORT", label: "Game port" }, // i18n-ignore
                { key: "UDP_SOCKET_PORT", label: "Raw socket port" }, // i18n-ignore
                { key: "SERVER_LIST_PORT", label: "Server list port" } // i18n-ignore
            ],
            volumes: [{ name: "data", mountPath: "/app", label: "Server files and world" }], // i18n-ignore
            // ARK speaks UDP on all three. RCON (27020/tcp) is deliberately absent:
            // commands are run inside the container, so nothing has to be exposed for
            // the console and the player list to work.
            ports: [
                { container: 7777, protocol: "udp", host: 7777, label: "Game port" }, // i18n-ignore
                { container: 7778, protocol: "udp", host: 7778, label: "Raw socket" }, // i18n-ignore
                { container: 27015, protocol: "udp", host: 27015, label: "Server list" } // i18n-ignore
            ]
        }
    },
    {
        // Early access, and the only server here Polaris cannot install for
        // somebody: the files are behind their own Hytale account, so what this
        // manifest provides is the runtime and the volume they land in. The
        // container says which file it is waiting for and starts the moment both
        // are there - see `services/hytale/entrypoint.sh`.
        id: "hytale",
        name: "Hytale",
        internal: true,
        ownedBy: "game-servers",
        category: "Game servers",
        icon: Gamepad2,
        summary: "A Hytale world of your own, run from the server files on your account.",
        description:
            "Runs a Hytale server on the machine you choose, with its worlds on a server-local volume or a NAS. The server files are yours rather than ours: Hytale hands them out through your own account, so put HytaleServer.jar and Assets.zip into the server's Files and it starts by itself. Players reach it over UDP, which is the only transport Hytale speaks.", // i18n-ignore
        docsUrl: "https://support.hytale.com/hc/en-us/articles/45326769420827-Hytale-Server-Manual",
        installMethod: "compose-template",
        capabilities: ["game-server"],
        dashboard: "builtin",
        template: {
            image: "ghcr.io/fjrg2007/polaris-hytale:latest",
            env: [
                {
                    // What the JVM may take. The server is the whole game rather
                    // than a plugin host, so the floor is higher than Minecraft's.
                    key: "HYTALE_MEMORY",
                    label: "Memory", // i18n-ignore
                    help: "How much memory the server may use, as 3G or 4096M.",
                    default: "3G"
                }
            ],
            volumes: [{ name: "data", mountPath: "/data", label: "Server files and worlds" }], // i18n-ignore
            // QUIC, so UDP and nothing else. A deployment that published TCP here
            // would be a server nobody can join, with nothing anywhere saying why.
            ports: [{ container: 5520, protocol: "udp", host: 5520, label: "Game port" }] // i18n-ignore
        }
    },
    {
        id: "fivem",
        name: "FiveM",
        internal: true,
        ownedBy: "game-servers",
        category: "Game servers",
        icon: Gamepad2,
        summary: "A GTA V server of your own, closed to everyone you have not added.",
        description:
            "Runs a FiveM server on the machine you choose, with its files on a server-local volume or a NAS. It comes closed: a console password Polaris mints and keeps, player addresses hidden, ScriptHook mods refused, and only the players you add allowed in. Manage it from the Game servers panel: console, players, resources and settings. It needs a free server key from keymaster.fivem.net.", // i18n-ignore
        docsUrl: "https://docs.fivem.net/docs/server-manual/setting-up-a-server/",
        installMethod: "compose-template",
        capabilities: ["game-server"],
        dashboard: "builtin",
        template: {
            image: "spritsail/fivem:latest",
            env: [
                {
                    // The one value Polaris cannot mint and the server will not
                    // start without. Free, tied to the machine's address, and
                    // issued at keymaster.fivem.net. Asked for on the create form
                    // and never shown again.
                    key: "LICENSE_KEY",
                    label: "Server key", // i18n-ignore
                    help: "The free key from keymaster.fivem.net. Change it from the server's Settings screen.",
                    secret: true,
                    required: true
                },
                {
                    // What opens the server's own console. The image writes it into
                    // the config it generates on the first start, which is the only
                    // moment anything can - so it is minted by the create flow and
                    // never left at the random one the image would invent, which is
                    // printed in the container's log.
                    //
                    // Deliberately not `generated`: that mints 48 hex characters and
                    // is never shown to anybody, and this one is a value an operator
                    // may want to hand to a tool of their own.
                    key: "RCON_PASSWORD",
                    label: "Console password", // i18n-ignore
                    help: "What opens the server console. Change it from the server's Access screen.",
                    secret: true,
                    required: true
                },
                {
                    // The image would otherwise force OneSync on the command line,
                    // where nothing can change it. It is set in the server's own
                    // config instead, so the rules screen shows what is actually
                    // running. Not tunable: the rules screen owns it.
                    key: "NO_ONESYNC",
                    label: "Leave OneSync to the server config", // i18n-ignore
                    default: "1"
                }
            ],
            volumes: [
                { name: "config", mountPath: "/config", label: "Server files and resources" } // i18n-ignore
            ],
            // One number, two transports: a FiveM client speaks both to the same
            // port and an address carries only the one. Published onto the port the
            // image binds inside, which its own config writes before Polaris can
            // reach the container at all.
            ports: [{ container: 30120, protocol: "tcp", host: 30120, label: "Server port" }] // i18n-ignore
        }
    },
    {
        // The house, installed once for the whole Polaris rather than per person:
        // there is one of it, and everybody who lives there is looking at the same
        // cameras. Installing runs nothing - the media relay arrives with the first
        // camera, and only on the machine that was picked for it.
        id: "home",
        name: "Places",
        category: "Home",
        icon: House,
        opensAt: "/places",
        summary: "Your places, and the cameras watching them, on your own machines.",
        description:
            "A house, an office, a workshop - each with its own cameras. Watch them live, keep what matters, and get told when something happens. Polaris pulls each camera once and shows it to everybody watching, so the camera never runs out of connections. Detection is yours to choose per camera - the camera's own alerts, movement, people, or faces - along with where it runs and how often, so a house full of cameras does not have to cost a machine.", // i18n-ignore
        installMethod: "builtin",
        capabilities: ["home-hub"],
        dashboard: "builtin",
        singleton: true,
        instanceWide: true
    },
    {
        // The relay every camera is watched through. Never offered on its own: it is
        // installed by Home the first time a camera is added, on the machine that
        // camera was told to use, and it is useless without one.
        id: "camera-hub",
        name: "Camera relay",
        internal: true,
        ownedBy: "home",
        category: "Home",
        icon: Video,
        summary: "Pulls each camera once and streams it to everybody watching.",
        description:
            "The media relay behind Home. It holds one connection per camera and re-serves it to every viewer without re-encoding, so a camera that allows a single stream can still be watched by several people at once, and the machine it runs on barely notices.", // i18n-ignore
        docsUrl: "https://github.com/AlexxIT/go2rtc",
        installMethod: "compose-template",
        capabilities: ["camera-hub"],
        dashboard: "generic",
        template: {
            // Published by CI (.github/workflows/dashboard-publish.yml, `relay`
            // job) from dashboard/services/camera-relay: go2rtc with credentials
            // on its API, which the stock image has no way to arrive with.
            image: "ghcr.io/fjrg2007/polaris-camera-relay:latest",
            build: "dashboard/services/camera-relay",
            env: [
                { key: "RELAY_USERNAME", label: "API account", default: "polaris" }, // i18n-ignore
                // Minted at install and never shown: nobody types it, Polaris is
                // the only thing that ever calls this API, and the relay refuses
                // to start without it rather than coming up open.
                { key: "RELAY_PASSWORD", label: "API password", generated: true } // i18n-ignore
            ],
            volumes: [{ name: "config", mountPath: "/config", label: "Relay configuration" }], // i18n-ignore
            ports: [{ container: 1984, protocol: "http", label: "Relay API" }] // i18n-ignore
        }
    },
    {
        // The Matter controller cameras are added to. Never offered on its own:
        // Places installs it the first time somebody adds a Matter camera, on the
        // machine that camera is reached from, beside that machine's relay.
        id: "matter-bridge",
        name: "Matter bridge",
        internal: true,
        ownedBy: "home",
        category: "Home",
        icon: Video,
        summary: "Adds Matter cameras and doorbells, and lets the relay watch them.",
        description:
            "A Matter controller for cameras. It joins a Matter camera or video doorbell with the code its own app shares, and hands its live video, its sound and its speaker to the camera relay, so it is watched, recorded and talked through like every other camera.", // i18n-ignore
        docsUrl: "https://github.com/matter-js/matterjs-server",
        installMethod: "compose-template",
        capabilities: ["matter-bridge"],
        dashboard: "generic",
        template: {
            // Published by CI (.github/workflows/dashboard-publish.yml, `matter`
            // job) from dashboard/services/matter-bridge.
            image: "ghcr.io/fjrg2007/polaris-matter-bridge:latest",
            build: "dashboard/services/matter-bridge",
            env: [
                { key: "BRIDGE_USERNAME", label: "API account", default: "polaris" }, // i18n-ignore
                // Minted at install and never shown, as the relay's is.
                { key: "BRIDGE_PASSWORD", label: "API password", generated: true } // i18n-ignore
            ],
            // The fabric itself: losing it is every Matter camera added again.
            volumes: [{ name: "data", mountPath: "/data", label: "Matter fabric" }], // i18n-ignore
            ports: [{ container: 5590, protocol: "http", label: "Bridge API" }] // i18n-ignore
        }
    },
    {
        // The broker the locks on this network publish to. Never offered on its
        // own: Places installs it when somebody links a Nuki account locally,
        // on this machine, and it is useless without a device pointed at it.
        // The host port is 1883 because that is the only port a Nuki lock will
        // dial - its app has no field for another.
        id: "mqtt-broker",
        name: "Local device broker",
        internal: true,
        ownedBy: "home",
        category: "Home",
        icon: RadioTower,
        summary: "Lets devices on this network report to Polaris the moment they change.",
        description:
            "A small message broker on this network. Devices such as Nuki Smart Locks publish every change to it as it happens, so Places hears them at once instead of asking their maker's servers.", // i18n-ignore
        docsUrl: "https://mosquitto.org/",
        installMethod: "compose-template",
        capabilities: ["mqtt-broker"],
        dashboard: "generic",
        template: {
            // Published by CI (.github/workflows/dashboard-publish.yml, `broker`
            // job) from dashboard/services/mqtt-broker: Mosquitto with one
            // account, which the stock image has no way to arrive with.
            image: "ghcr.io/fjrg2007/polaris-mqtt-broker:latest",
            build: "dashboard/services/mqtt-broker",
            env: [
                { key: "BROKER_USERNAME", label: "Device account", default: "polaris" }, // i18n-ignore
                // Minted at install. Shown on the account screen, because it is
                // what somebody types into the Nuki app.
                { key: "BROKER_PASSWORD", label: "Device password", generated: true } // i18n-ignore
            ],
            volumes: [{ name: "data", mountPath: "/mosquitto/data", label: "Broker data" }], // i18n-ignore
            ports: [{ container: 1883, protocol: "tcp", host: 1883, label: "MQTT" }] // i18n-ignore
        }
    },
    {
        // Who somebody is, rather than that somebody is there. Never offered on
        // its own: Home installs it from its own settings, on the machine the
        // owner picked, and it is useless without a camera pointed at it.
        id: "face-recognizer",
        name: "Face recognition",
        internal: true,
        ownedBy: "home",
        category: "Home",
        icon: ScanFace,
        summary: "Puts names to the faces you have taught it, on your own hardware.",
        description:
            "The recognizer behind Home's People screen. It finds faces in a frame and compares them with the ones you have taught it, on the machine you chose - photographs and the templates taken from them stay in this container and are never sent anywhere, including to Polaris.", // i18n-ignore
        installMethod: "compose-template",
        capabilities: ["tool"],
        dashboard: "generic",
        template: {
            // Published by CI (.github/workflows/dashboard-publish.yml, `face`
            // job) from dashboard/services/face: SCRFD and ArcFace, the small
            // variants, with the weights baked in so it works with no way out.
            image: "ghcr.io/fjrg2007/polaris-face:latest",
            build: "dashboard/services/face",
            env: [
                // Minted at install and never shown. Nobody types it, Polaris and
                // the vision workers are the only things that call this, and it
                // refuses to start without one rather than coming up open on
                // somebody's home network with a face database behind it.
                { key: "FACE_API_KEY", label: "API key", generated: true } // i18n-ignore
            ],
            volumes: [{ name: "data", mountPath: "/data", label: "Known faces" }], // i18n-ignore
            ports: [{ container: 8000, protocol: "http", label: "Recognition API" }] // i18n-ignore
        }
    },
    {
        // The machine that does the looking. Never offered on its own: Home puts
        // one on whichever server a camera's detection was pointed at, and it is
        // useless without a camera to watch.
        id: "vision-worker",
        name: "Vision worker",
        internal: true,
        ownedBy: "home",
        category: "Home",
        icon: ScanFace,
        summary: "Watches for movement, then looks properly at what it was.",
        description:
            "The part of Places that looks at pixels. It reads the small stream from the relay - never the camera - and while nothing is happening that is all it does. When something moves in a part of the image you care about, it looks properly: full frames through a detection model, following whatever it found for as long as it is there, so one arrival is one event with one good image of it. It sits idle the rest of the time, and it runs on the machine you chose rather than on the one Polaris is on.", // i18n-ignore
        installMethod: "compose-template",
        capabilities: ["tool"],
        dashboard: "generic",
        template: {
            image: "ghcr.io/fjrg2007/polaris-vision:latest",
            build: "dashboard/services/vision",
            env: [
                { key: "POLARIS_URL", label: "Where Polaris is", required: true }, // i18n-ignore
                // Minted at install. The worker presents it to ask what to watch
                // and to report what it saw; nobody types it.
                { key: "WORKER_KEY", label: "Worker key", generated: true } // i18n-ignore
            ]
        }
    },
    {
        id: "openclaw",
        name: "OpenClaw assistant",
        category: "AI",
        icon: Bot,
        summary: "An AI assistant that answers your messaging channels.",
        description:
            "Deploys an OpenClaw AI assistant that can auto-reply on any connected channel, with per-conversation handoff to a human agent.", // i18n-ignore
        installMethod: "compose-template",
        capabilities: ["ai-assistant"],
        dashboard: "builtin",
        comingSoon: true,
        thirdParty: true
    },
    {
        id: "hermes",
        name: "Hermes assistant",
        category: "AI",
        icon: Bot,
        summary: "A Hermes AI agent for your messaging channels.",
        description:
            "Deploys a Hermes AI agent that handles conversations on your channels autonomously, escalating to a human when needed.", // i18n-ignore
        installMethod: "compose-template",
        capabilities: ["ai-assistant"],
        dashboard: "builtin",
        comingSoon: true,
        thirdParty: true
    }
];

/** Whether an install of this catalog app is a game server. A catalog
 *  question, so the marketplace and the access checks can ask it whether or not
 *  Game servers is installed. */
export function isGameServerApp(catalogId: string): boolean {
    const manifest = findApp(catalogId);
    return manifest ? appHasCapability(manifest, "game-server") : false;
}

/** Where an install's own screens are, so a link never takes the redirect a
 *  game server's old address answers with. */
export function installedAppHref(
    install: { readonly id: string; readonly catalogId: string },
    tab = ""
): string {
    const base = gameOfServer(install.catalogId) ? GAME_SERVERS_BASE : INSTALLED_BASE;
    return tab ? `${base}/${install.id}/${tab}` : `${base}/${install.id}`;
}

/**
 * Kept on the process (and the window), not in this module: Next evaluates a
 * module once per bundle layer, and the server action that installs an app must
 * see the apps the page listing it registered.
 */
const runtime = ((globalThis as Record<symbol, unknown>)[Symbol.for("polaris.apps.runtime")] ??= {
    apps: [],
    all: null
}) as { apps: readonly AppManifest[]; all: readonly AppManifest[] | null };

/**
 * Apps from the published catalog, beside the ones this image carries. An id
 * this image already has stays the image's, so an app baked in keeps working
 * exactly as it did. Called on the server when the catalog is read and in the
 * browser by `RuntimeAppsRegistrar`.
 */
export function setRuntimeApps(apps: readonly AppManifest[]): void {
    const baked = new Set(POLARIS_APP_CATALOG.map((app) => app.id));
    runtime.apps = apps.filter((app) => !baked.has(app.id));
    runtime.all = runtime.apps.length ? [...POLARIS_APP_CATALOG, ...runtime.apps] : null;
}

/** The apps registered from the published catalog. */
export function catalogRuntimeApps(): readonly AppManifest[] {
    return runtime.apps;
}

function everyApp(): readonly AppManifest[] {
    return runtime.all ?? POLARIS_APP_CATALOG;
}

/** Every app manifest, offered or not. */
export function catalogApps(): readonly AppManifest[] {
    return everyApp();
}

/** Look up an app manifest by id. */
export function findApp(id: string): AppManifest | undefined {
    return everyApp().find((app) => app.id === id);
}

/** Whether an app is one the marketplace still offers at all. Everything else
 *  here - what it is called, how its dashboard is drawn - stays true of an app
 *  that is only offered from inside another one, or is no longer offered. */
export function isOffered(app: AppManifest): boolean {
    return !app.internal && !app.legacy && !isNativeApp(app.id);
}

/** Apps that are installable now (declared, not coming soon). */
export function installableApps(): readonly AppManifest[] {
    return everyApp().filter((app) => !app.comingSoon && isOffered(app));
}

/** Whether an app provides a given capability. */
export function appHasCapability(app: AppManifest, capability: AppCapability): boolean {
    return app.capabilities.includes(capability);
}

/** Whether an app can be installed today: a compose template with a runnable
 *  image (build-only apps need their image published first) and not coming soon.
 *  Pure and client-safe, so the marketplace UI and the install service agree. */
export function isInstallable(app: AppManifest): boolean {
    if (app.comingSoon || app.legacy || app.needsPolaris) return false;
    // Part of every Polaris: there is nothing to install.
    if (isNativeApp(app.id)) return false;
    // A builtin app has nothing to run: installing it records that this Polaris
    // has it, and the app itself is the dashboard.
    if (app.installMethod === "builtin") return true;
    if (app.installMethod === "deploy-template") return Boolean(app.deployTemplate);
    return app.installMethod === "compose-template" && Boolean(app.template?.image);
}

/** The env vars an operator fills in: everything the manifest declares except the
 *  ones the install mints itself and the ones installing already answers. */
export function promptedEnvVars(app: AppManifest): readonly TemplateEnvVar[] {
    return (app.template?.env ?? []).filter(
        (field) => !field.generated && !isConsentField(app, field)
    );
}

/** The env vars an installed app exposes as settings, in manifest order. */
export function tunableEnvVars(app: AppManifest): readonly TemplateEnvVar[] {
    return (app.template?.env ?? []).filter((field) => field.tunable);
}

/** What people actually type for a heap: `8G`, `8GB`, `8 gb`, `2048M`. A unit is
 *  required - a bare number means bytes to the JVM, which is nobody's intent and
 *  not a thing to guess at. */
const JVM_HEAP = /^(\d{1,6})\s*(g|gb|m|mb|k|kb)$/i;

/**
 * The value as it will be stored, which is the only one worth validating.
 *
 * Normalizing first is the point: `8GB` is a reasonable thing to type and an
 * invalid heap, so it is corrected into `8G` rather than refused. Anything that
 * cannot be read as a heap at all is left exactly as typed, for the check below
 * to reject - a normalizer that patches a value into validity is a check that
 * cannot fail.
 */
export function normalizeEnvValue(field: TemplateEnvVar, value: string): string {
    const trimmed = value.trim();
    if (field.format !== "jvm-heap") return trimmed;
    const heap = JVM_HEAP.exec(trimmed);
    if (!heap) return trimmed;
    return `${heap[1]}${heap[2]![0]!.toUpperCase()}`;
}

/** What to say when a value does not fit the field's format. Lives here so the
 *  refusal names the shape the same way wherever the value was typed. */
export function envFormatHint(field: TemplateEnvVar): string {
    if (field.format === "jvm-heap") return "give a size with a unit, like 2G or 2048M";
    if (field.format === "seconds") return "give a whole number of seconds";
    return "that is not a value this setting accepts";
}

/** Whether a value is one the manifest allows for this field. A field with
 *  options accepts only those, one with a format has to fit it, and everything
 *  else is bounded free text. Judge the normalized value - see above. */
export function isAllowedEnvValue(field: TemplateEnvVar, value: string): boolean {
    if (field.required && value.trim().length === 0) return false;
    if (field.options) return field.options.some((option) => option.value === value);
    if (field.format === "jvm-heap") return /^\d{1,6}[GMK]$/.test(value);
    if (field.format === "seconds") return /^\d{1,7}$/.test(value);
    return value.length <= 4096;
}

/** The consent checkbox stands in for this field, so the form never asks for it. */
function isConsentField(app: AppManifest, field: TemplateEnvVar): boolean {
    return Boolean(app.consent) && field.key === "EULA";
}

const CATEGORY_ORDER: readonly AppCategory[] = [
    "Productivity",
    "Home",
    "Game servers",
    "Games",
    "AI",
    "Tools",
    "Messaging"
];

/** Marketplace grouping, in a stable display order. */
export function appsByCategory(): ReadonlyArray<{ category: AppCategory; apps: AppManifest[] }> {
    return CATEGORY_ORDER.map((category) => ({
        category,
        apps: everyApp().filter((app) => app.category === category && isOffered(app))
    })).filter((group) => group.apps.length > 0);
}
