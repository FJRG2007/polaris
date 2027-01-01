/**
 * Next.js configuration. Standalone output produces a self-contained server for
 * a small runtime image. The @polaris/* workspace packages ship as TypeScript
 * (ui) or are consumed as built dist; ui is transpiled here since it exports
 * source. Prisma is kept external so its engine binaries are not bundled.
 */

import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { PortableImportMetaUrl } from "./scripts/portable-import-meta.mjs";

const workspaceRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

/** @polaris/core's source, and an exact alias from each export to its file there
 *  (`./dist/x.js` -> `src/x.ts`), for the browser build (see `webpack`). */
const coreRoot = join(workspaceRoot, "packages", "core");
const coreSourceTest = new RegExp(`${join(coreRoot, "src").replace(/[\\/]/g, "[\\\\/]")}[\\\\/]`);
const coreSourceAliases = Object.fromEntries(
    Object.entries(
        JSON.parse(readFileSync(join(coreRoot, "package.json"), "utf8")).exports
    ).flatMap(([subpath, target]) => {
        const built = typeof target === "string" ? target : target?.import;
        const match = typeof built === "string" ? /^\.\/dist\/(.+)\.js$/.exec(built) : null;
        const source = match ? join(coreRoot, "src", `${match[1]}.ts`) : null;
        if (!source || !existsSync(source)) return [];
        return [[`@polaris/core${subpath.slice(1)}$`, source]];
    })
);

/** Every path except a published calendar's embed, a shared analytics link's
 *  embed and Polar's embed, in the matcher syntax Next uses for `headers()`. */
const FRAMEABLE_EXCEPT_EMBEDS = "/:path((?!cal/embed/|sa/embed/|sites/|polar/embed$).*)";

/**
 * The browser extension's own origin, as `lib/polar/embed-bridge.ts` spells it
 * (a test holds the two together): Chromium's 32-letter id or Firefox's
 * per-install UUID. Written out for the same reason as the players below.
 */
const EXTENSION_ORIGIN_PATTERN =
    "chrome-extension://[a-p]{32}|moz-extension://[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";

/**
 * The only sites a Polaris page may put in a frame: the chat's players
 * (`EMBED_FRAME_ORIGINS` in `src/lib/chat/embeds.ts`, which a test holds this
 * list to). Everything else Polaris frames is itself or a `srcdoc` document - a
 * mail body, a print preview - which `frame-src` does not govern. Written out
 * rather than imported because this file is read by Node before anything is
 * compiled.
 */
const PLAYER_ORIGINS = [
    "https://www.youtube-nocookie.com",
    "https://player.vimeo.com",
    "https://open.spotify.com",
    "https://www.tiktok.com",
    "https://www.instagram.com",
    "https://platform.twitter.com",
    "https://player.twitch.tv",
    "https://clips.twitch.tv",
    "https://w.soundcloud.com",
    "https://embed.reddit.com",
    "https://streamable.com",
    "https://www.dailymotion.com",
    "https://geo.dailymotion.com",
    "https://player.kick.com"
];

/**
 * The top-level paths whose address is itself the credential: a shared chat,
 * a Drive link, a drop point, a form, a published note, a vote, a lent door or UPS,
 * a "Continue on phone" code, a paid check's receipt (`/hospitality-link/r/<token>`)...
 * Their pages send no Referer at all, so following a link out of one never hands the token
 * to the site at the other end. `test/seo/never-indexed.test.ts` holds every
 * public route folder to this list.
 */
export const TOKEN_PATH_PREFIXES = [
    "c",
    "cal",
    "continue",
    "f",
    "forms",
    "hospitality-link",
    "k",
    "m",
    "play",
    "n",
    "od",
    "p",
    "r",
    "s",
    "sa",
    "t",
    "tr",
    "tv-show",
    "vs",
    "w"
];

/** The CLI protocol versions this server speaks, oldest-newest. Written out
 *  rather than imported for the same reason as the list above; a test holds
 *  it to the CLI's own `CLI_PROTOCOL`. */
export const CLI_PROTOCOL_RANGE = "1-1";

/**
 * A name for this build, different on every build, for the browser code that
 * hands answers between tabs (`src/lib/tab-answers.ts`). A tab left open across
 * an update still runs the previous bundle, and an answer it read is shaped the
 * way that bundle expected; keying the channel on the build keeps it from
 * feeding a tab that expects the new shape.
 */
const BUILD_SHA = (process.env.POLARIS_BUILD_SHA ?? "").trim();
const BUILD_STAMP = BUILD_SHA
    ? createHash("sha256").update(BUILD_SHA).digest("hex").slice(0, 16)
    : Date.now().toString(36);

/** How many static generation workers `next build` may start (see `experimental`). */
const BUILD_CPUS = Number.parseInt(process.env.POLARIS_BUILD_CPUS ?? "", 10);

/** How long webpack keeps a compile cache entry no build has read (see `webpack`). */
const WEBPACK_CACHE_MAX_AGE_MS = 6 * 60 * 60 * 1000;

/** @type {import("next").NextConfig} */
const nextConfig = {
    // No `X-Powered-By: Next.js` on every response: it names the stack for nothing.
    poweredByHeader: false,
    output: "standalone",
    reactStrictMode: true,
    // A Code session's preview (`/api/agents/preview/...`) is somebody's web
    // server: `/3000/` and `/3000/docs/` must reach it as they were asked, or
    // its relative addresses resolve one level up and a server that redirects a
    // directory to its slash loops with Next taking the slash off again. Next's
    // own slash removal is done by the first redirect below instead, for every
    // other path.
    skipTrailingSlashRedirect: true,
    env: { NEXT_PUBLIC_POLARIS_BUILD_STAMP: BUILD_STAMP },
    // Next only compiles in a separate worker by default when there is no custom
    // `webpack` hook, and there is one below. Without the worker, the server, edge
    // and client compilations all pile up in the build's own heap, and a cold
    // build (any lockfile change empties .next/cache) died at CI's 6 GB cap. The
    // worker runs each compilation in a process of its own and frees it after;
    // the memory optimizations trade a little build time for a smaller peak.
    //
    // After the compile, "Collecting page data" and "Generating static pages" run
    // in `experimental.cpus` worker processes (cores - 1 by default: 3 on a CI
    // runner), each with Node's default heap. POLARIS_BUILD_CPUS caps them where a
    // CI job sets it; unset, Next picks as before. They are not the build's peak:
    // CI sampled them at about 1.3 GB each, against 14 GB for the server
    // compilation's worker while it held a compile cache (see the `webpack` hook
    // below, and BUG-0308).
    experimental: {
        serverActions: { bodySizeLimit: "32mb" },
        webpackBuildWorker: true,
        webpackMemoryOptimizations: true,
        ...((process.env.POLARIS_BUILD_PROBE ?? "").includes("nomin") ? { serverMinification: false } : {}),
        ...(BUILD_CPUS > 0 ? { cpus: BUILD_CPUS } : {})
    },
    // CI's checks job runs ESLint over these same sources beside the app build, so
    // linting again inside `next build` proved nothing new. Skipped only where that
    // job is known to run: dashboard-ci.yml sets the flag on its build, and
    // dashboard-publish.yml on the image it builds beside a call to that workflow,
    // whose result its tag waits on. Every other build still lints, an operator's
    // update and a local build included. The type check stays:
    // it also covers the route types Next generates under .next/types, which exist
    // only after a build, so the checks job's `tsc` never sees them.
    eslint: { ignoreDuringBuilds: process.env.POLARIS_BUILD_SKIP_LINT === "1" },
    // The same split for the type check, and for memory rather than time: Next
    // type-checks in a child that inherits the compiler's heap cap, so the pair
    // capped how much heap the compile could be given. dashboard-ci.yml sets this
    // only on a build it follows with `tsc` over the same tsconfig, which still
    // reads the route types under .next/types - nothing goes unchecked.
    typescript: { ignoreBuildErrors: process.env.POLARIS_BUILD_SKIP_TYPECHECK === "1" },
    transpilePackages: ["@polaris/ui", "@polaris/file-parse", "@polaris/app-host"],
    serverExternalPackages: [
        "@prisma/client",
        "@polaris/db",
        "@polaris/docker",
        "ssh2",
        "undici",
        "v9u-smb2",
        // The two that draw a file's thumbnail. Both carry a compiled binary for
        // the platform they run on, and a bundler cannot put one of those inside
        // a JavaScript chunk - it stops the build rather than trying.
        //
        // `pdfjs-dist` deliberately is NOT here even though the same code uses
        // it: the viewer reaches it from the browser through another package,
        // and externalising it breaks that import instead.
        "sharp",
        "@napi-rs/canvas",
        // Messaging channels: discord.js reaches optional native modules and
        // Baileys loads a WebAssembly module of its own, so both load from
        // node_modules at runtime.
        "discord.js",
        "@whiskeysockets/baileys",
        // One yjs per process. Bundled, every server chunk that reaches it carried
        // its own copy: yjs warns "already imported" and a Y.Doc made by one copy
        // fails `instanceof` in another. y-protocols and y-prosemirror stay
        // bundled and import this single copy.
        "yjs",
        // The Rust core's facades load their Node binding from the package's own
        // `native/` folder, found next to `dist/`. Bundled into a server chunk
        // that folder is no longer beside them, so the package stays in
        // node_modules, where the image puts the binding (docker/Dockerfile).
        "@polaris/core-rs",
        ...(/\bext\b/.test(process.env.POLARIS_BUILD_PROBE ?? "")
            ? ["imapflow", "ioredis", "livekit-server-sdk", "mailparser", "mysql2", "nodemailer", "yaml", "kysely", "node-forge", "libphonenumber-js", "axios", "js-beautify", "xlsx"]
            : [])
    ],
    // Trace from the monorepo root so the standalone server lands at the path the
    // Docker image expects (apps/web/.next/standalone/apps/web/server.js).
    outputFileTracingRoot: workspaceRoot,
    // The agent runtime bundle is served to runners as a file rather than imported,
    // so nothing in the graph references it and tracing would leave it out. A
    // missing bundle is a route that 404s and every dispatched run failing to
    // start, which is why it is named explicitly.
    outputFileTracingIncludes: {
        "/api/agents/runtime/bundle/**": ["../../packages/agent-runtime/dist/**"],
        // The native session engine, built by scripts/build-native-agent.mjs.
        "/api/agents/native/bundle/**": ["./native-agent/**"],
        // The command-line client and its install scripts, served by
        // `/cli/[file]` and imported by nothing - so named, or the image ships
        // without them and the install line downloads a 503.
        "/cli/**": ["../../packages/cli/dist/**", "../../packages/cli/scripts/**"],
        // The link-preview pictures read their faces from disk (the renderer
        // cannot take WOFF2, so these are WOFF copies nothing imports).
        "/api/og/**": ["./src/fonts/og/**"],
        // The Code step's engine is loaded by a worker thread from a path, so
        // nothing imports it and tracing would leave it out of the image.
        "/**": [
            "../../node_modules/quickjs-emscripten-core/**",
            "../../node_modules/@jitl/quickjs-ffi-types/**",
            "../../node_modules/@jitl/quickjs-singlefile-cjs-release-sync/**",
            // Likewise the OPAQUE module the clear-password check threads load
            // (lib/chat/e2ee/clear-password-pool.ts).
            "../../node_modules/@serenity-kit/opaque/**"
        ]
    },
    // Pages that moved; the old paths keep working for anything already linking to
    // them. Two rules, and the second is why the first exists:
    //
    // A path listed here is claimed before routing, so it must never name a screen
    // that exists - /overview redirected to Drive's own overview until the landing
    // screen was built on that path, and the redirect went on answering for it.
    //
    // None of them is permanent. A permanent redirect is a 308, which a browser
    // caches with no expiry and consults before it asks the server anything: the
    // rule above can be deleted, deployed and still be what a returning session
    // gets, because that session never re-requests the path to find out it changed.
    // These are private pages with no search engine to inform, so the only thing
    // permanence buys here is an unfixable mistake. The landing screen now answers
    // at /home for the same reason - a path nobody's browser has a stale answer for.
    redirects: async () => [
        // What Next did itself before `skipTrailingSlashRedirect`, everywhere but
        // a session's preview and the addresses error reports are sent to: an SDK
        // posts to one ending in a slash, and on a server it follows no redirect.
        {
            source: "/:path((?!api/agents/preview/|api/agents/shared/|api/telemetry/api/).+)/",
            destination: "/:path",
            permanent: false
        },
        { source: "/notifications", destination: "/account/notifications", permanent: false },
        // Signed webhooks moved into Automations; deploy hooks went to each
        // service's settings in Deploy.
        { source: "/account/webhooks", destination: "/automations/webhooks", permanent: false },
        { source: "/overview", destination: "/home", permanent: false },
        // The Drive overview was folded away; a saved link lands on the files.
        { source: "/drive/overview", destination: "/drive", permanent: false },
        // The encrypted files open as a location of the Drive explorer now.
        { source: "/drive/encrypted", destination: "/drive?c=encrypted%3Adrive", permanent: false },
        // The chat settings moved under Polaris apps > Chat > Settings. Kept for
        // good, temporary for the reason above.
        { source: "/admin/chat", destination: "/admin/apps/chat/settings", permanent: false },
        // Home's screens were at /house for one release. Temporary on purpose: a
        // permanent redirect is a 308 with no expiry, cached by every browser
        // that ever followed it, and this project has already lost one path that
        // way.
        { source: "/house", destination: "/places", permanent: false },
        // The UPS screens moved from Servers into Places, where the other
        // physical things are. Kept for good, and temporary for the reason
        // above: a cached 308 cannot be taken back if the address moves again.
        { source: "/apps/servers/ups", destination: "/places/ups", permanent: false },
        { source: "/apps/servers/ups/:path*", destination: "/places/ups/:path*", permanent: false },
        { source: "/house/:path*", destination: "/places/:path*", permanent: false },
        // Official apps live at the top level. Temporary, like every moved screen: a
        // browser keeps a permanent redirect and it could never be taken back.
        ...[
            ["/apps/router", "/router"],
            ["/apps/vpn", "/vpn"],
            ["/apps/mail-server", "/mail-server"],
            ["/apps/games", "/game-servers"],
            ["/apps/analytics", "/analytics"],
            ["/apps/firewall", "/firewall"],
            ["/apps/telemetry", "/telemetry"]
        ].flatMap(([source, destination]) => [
            { source, destination, permanent: false },
            {
                source: `${source}/:path*`,
                destination: `${destination}/:path*`,
                permanent: false
            }
        ]),
        // Management's screens were spread between /admin and the top level, so
        // the URL said nothing about which part of Polaris you were in. They are
        // all under /admin now, and Drive's two stray screens under /drive.
        { source: "/integrations", destination: "/admin/integrations", permanent: false },
        {
            source: "/integrations/:path*",
            destination: "/admin/integrations/:path*",
            permanent: false
        },
        // Polaris's own image scans moved under Management > Security; alerts
        // already in a bell link the old address with `?scan=`, which carries over.
        { source: "/admin/images", destination: "/admin/security/scans", permanent: false },
        { source: "/settings", destination: "/admin/settings", permanent: false },
        { source: "/settings/:path*", destination: "/admin/settings/:path*", permanent: false },
        { source: "/favorites", destination: "/drive/favorites", permanent: false },
        // Security scans and Cloud servers were marketplace apps at the top
        // level; they are sections of Servers now, on every Polaris.
        { source: "/security", destination: "/apps/servers/security", permanent: false },
        {
            source: "/security/:path*",
            destination: "/apps/servers/security/:path*",
            permanent: false
        },
        { source: "/cloud-servers", destination: "/apps/servers/cloud", permanent: false },
        {
            source: "/cloud-servers/:path*",
            destination: "/apps/servers/cloud/:path*",
            permanent: false
        },
        { source: "/trash", destination: "/drive/trash", permanent: false },
        // Screens that moved and used to forward from a page of their own.
        // A page in the signed-in group that only redirects is answered inside
        // that group's loading boundary, so on a first visit the redirect is
        // carried out mid-hydration - and that crashed the tab (see
        // src/app/page.tsx). Here it is a 307 before any page is drawn.
        //
        // Notes are their own app now; links to a note are written into other
        // notes, tasks and old chat messages, and the query is carried across,
        // so `?note=` still opens that note.
        { source: "/account/notes", destination: "/notes", permanent: false },
        // Reported messages are on the safety queue, beside reports about people.
        // The address is in bookmarks and in old alerts.
        { source: "/admin/reports", destination: "/admin/safety", permanent: false },
        // Model keys belong to the account, not to the Agents app. People
        // bookmark the screen they keep credentials on.
        { source: "/apps/agents/keys", destination: "/account/ai-keys", permanent: false },
        // Polar's tools and permissions moved into its settings page. A
        // connector sign-in that started before an update still comes back here
        // with `?connector=`; the query is carried across, so it lands on the
        // connectors with its answer. Anything else lands on the permissions.
        {
            source: "/account/polar-tools",
            has: [{ type: "query", key: "connector", value: "(?:signed_in|failed)" }],
            destination: "/polar/settings/connectors",
            permanent: false
        },
        {
            source: "/account/polar-tools",
            destination: "/polar/settings/permissions",
            permanent: false
        },
        // Linear and Jira are connected from Connected accounts, beside every
        // other account. The Tasks menu and bookmarks still name the old screen;
        // the hub shows the section only to whoever can manage tasks.
        {
            source: "/tasks/trackers",
            destination: "/account/connections?provider=task-trackers&return=%2Ftasks",
            permanent: false
        },
        // A project's firewall is the firewall screen scoped to that project. The
        // destination refuses an id that is not the caller's with a 404, so
        // forwarding blindly says nothing about whether the project exists.
        {
            source: "/apps/deploy/:projectId/firewall",
            destination: "/firewall?scope=project&id=:projectId",
            permanent: false
        }
    ],
    /**
     * The vault's Bitwarden-compatible surface.
     *
     * Official clients are given one server URL and derive the rest from it:
     * `<base>/api`, `<base>/identity`, `<base>/notifications`, `<base>/icons`,
     * `<base>/events`. Pointing them at `<origin>/vault` therefore means
     * answering on those five paths, and they cannot move - a client will not
     * be told otherwise.
     *
     * They are rewritten rather than served from `app/vault/api/...` because
     * `/vault` is also a page: a route group and a plain folder of the same name
     * at the same level is exactly the collision Next refuses to build. One
     * explicit list of prefixes keeps the page and the API from ever meeting.
     */
    /**
     * Clickjacking: no other site may show Polaris inside a frame.
     *
     * Sent by the app rather than by the edge in front of it, because more than one
     * edge serves Polaris (Traefik's file route for the public names, compose labels
     * for the local ones, Caddy in development) and only the app knows which of its
     * pages are meant to be framed. `'self'` keeps every frame Polaris draws of
     * itself working - and the ones it draws today are `srcdoc` documents (mail
     * bodies, print previews), which carry no headers of their own anyway.
     *
     * The exceptions are a published calendar's embed, `/cal/embed/<token>`, and a
     * shared analytics link's embed, `/sa/embed/<token>`, whose whole purpose is to
     * be framed by the operator's own website.
     *
     * The same policy says what Polaris itself may frame (`frame-src`): its own
     * pages and the chat's players, and nothing else - so a frame injected into a
     * page cannot load an arbitrary site inside Polaris. `polaris-plugin:` (and `polaris-addon:`, its name in desktop apps from before the rename) is a
     * device plugin's own view, which only the desktop app serves, from the
     * package installed on that computer (`clients/desktop/src/main/plugins/view.ts`).
     */
    headers: async () => [
        // Nothing Polaris serves belongs in a search engine: not a page, not a
        // shared link, not a file, not an API answer. A header rather than only a
        // robots.txt rule, because a URL robots.txt keeps a crawler away from can
        // still be indexed from links pointing at it, and a crawler that may not
        // fetch a page never reads its noindex
        // (developers.google.com/search/docs/crawling-indexing/block-indexing).
        // `X-Robots-Tag` reaches what a meta tag cannot: downloads, images, JSON.
        // The Referrer-Policy keeps a page's path (and any token in it) from
        // reaching another site; same-origin requests still get the full URL.
        // "/" on its own as well: `/:path*` does not match the bare root.
        ...["/", "/:path*"].map((source) => ({
            source,
            headers: [
                { key: "X-Robots-Tag", value: "noindex, nofollow, noarchive" },
                // A response is read as the type it declares: a file served here is
                // never taken for a script because of what it looks like.
                { key: "X-Content-Type-Options", value: "nosniff" },
                { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" }
            ]
        })),
        ...TOKEN_PATH_PREFIXES.map((prefix) => ({
            source: `/${prefix}/:path*`,
            headers: [{ key: "Referrer-Policy", value: "no-referrer" }]
        })),
        {
            source: FRAMEABLE_EXCEPT_EMBEDS,
            headers: [
                {
                    key: "Content-Security-Policy",
                    value: `frame-ancestors 'self'; frame-src 'self' ${PLAYER_ORIGINS.join(" ")} polaris-plugin: polaris-addon:`
                },
                { key: "X-Frame-Options", value: "SAMEORIGIN" }
            ]
        },
        // The heatmap viewer frames the site being measured, which is the one place
        // Polaris draws somebody else's page. Only this screen may; it is still never
        // framed by another site, and the frame gets a sandbox of its own.
        {
            source: "/analytics/heatmaps",
            headers: [
                {
                    key: "Content-Security-Policy",
                    value: `frame-ancestors 'self'; frame-src 'self' https: ${PLAYER_ORIGINS.join(" ")}`
                },
                { key: "X-Frame-Options", value: "SAMEORIGIN" }
            ]
        },
        // Polar for the browser extension's side panel. Framed by Polaris itself
        // and, when the address names one with `?ext=`, by that extension's own
        // origin - never by a website. No X-Frame-Options here: it has no way to
        // name an extension, and a browser that reads both would refuse the panel.
        {
            source: "/polar/embed",
            headers: [
                {
                    key: "Content-Security-Policy",
                    value: `frame-ancestors 'self'; frame-src 'self' ${PLAYER_ORIGINS.join(" ")}`
                }
            ]
        },
        {
            source: "/polar/embed",
            has: [{ type: "query", key: "ext", value: `(?<ext>${EXTENSION_ORIGIN_PATTERN})` }],
            headers: [
                {
                    key: "Content-Security-Policy",
                    value: `frame-ancestors 'self' :ext; frame-src 'self' ${PLAYER_ORIGINS.join(" ")}`
                }
            ]
        },
        // The consent screen an AI assistant sends somebody to: not even Polaris
        // frames it. An Allow button that can be drawn inside another page is a
        // button that can be clicked through one. Later in the list, so these
        // values replace the ones above for this path.
        {
            source: "/oauth/authorize",
            headers: [
                {
                    key: "Content-Security-Policy",
                    value: `frame-ancestors 'none'; frame-src 'self' ${PLAYER_ORIGINS.join(" ")}`
                },
                { key: "X-Frame-Options", value: "DENY" }
            ]
        },
        // The CLI protocol versions this Polaris answers, `<oldest>-<newest>`,
        // on everything the CLI calls. The CLI is installed from GitHub and
        // updated on its own schedule, so it compares its own version with this
        // on every call and says whether to run `plr update` or update Polaris
        // (`packages/cli/src/compat.ts`). Raise the newest only for a change an
        // older CLI would misread; raise the oldest only when the server stops
        // answering an old CLI the old way.
        ...["/api/cli/:path*", "/api/v1/:path*"].map((source) => ({
            source,
            headers: [{ key: "X-Polaris-Cli-Protocol", value: CLI_PROTOCOL_RANGE }]
        }))
    ],
    rewrites: async () => [
        { source: "/vault/api/:path*", destination: "/api/bw/api/:path*" },
        { source: "/vault/identity/:path*", destination: "/api/bw/identity/:path*" },
        { source: "/vault/icons/:path*", destination: "/api/bw/icons/:path*" },
        { source: "/vault/notifications/:path*", destination: "/api/bw/notifications/:path*" },
        { source: "/vault/events/:path*", destination: "/api/bw/events/:path*" }
    ],
    webpack: (config, { dev, isServer, webpack }) => {
        // @polaris/ui is transpiled from TypeScript source and, like the rest of
        // the repo, uses explicit .js import specifiers. Map them back to .ts/.tsx
        // so webpack resolves them the way tsc's bundler resolution does.
        config.resolve.extensionAlias = {
            ".js": [".ts", ".tsx", ".js"],
            ".jsx": [".tsx", ".jsx"]
        };
        // The canvas library the presentation viewer draws with can also run
        // outside a browser, and asks for Node's `canvas` package when it does.
        // Nothing here ever takes that path - the drawing happens in a tab - and
        // the package is a native build nobody should be compiling to serve a
        // .pptx. Resolved to nothing so the optional require stays optional.
        config.resolve.alias = { ...config.resolve.alias, canvas: false };
        // @polaris/core's built `dist/index.js` is one 1.5 MB module, and a
        // module cannot be split between pages: every tab downloaded all of it
        // (1 MB, 348 KB gzipped) before the sign-in screen could run, whatever
        // that page used. Browsers get the package's TypeScript source instead,
        // one module per file, which webpack drops page by page when unused -
        // the source is pure and imports nothing for its side effects. Every
        // subpath goes to its source too, so a page importing both `@polaris/core`
        // and `@polaris/core/launcher` still has one copy of each value.
        if (!isServer) {
            Object.assign(config.resolve.alias, coreSourceAliases);
            config.module.rules.push({ test: coreSourceTest, sideEffects: false });
        }
        // A bare `import.meta.url` would otherwise ship this machine's absolute
        // path to every browser (scripts/portable-import-meta.mjs), and the
        // postbuild check fails the build if any path still gets through.
        if (!isServer) config.plugins.push(new PortableImportMetaUrl(workspaceRoot, webpack));
        // mlkem (chat encryption) falls back to `import("node:crypto")` when the
        // global Web Crypto is missing. A tab always has it, but webpack cannot
        // read a `node:` URL for the browser and fails the whole build on it.
        if (!isServer) {
            const browserCrypto = join(
                dirname(fileURLToPath(import.meta.url)),
                "scripts",
                "browser-node-crypto.mjs"
            );
            config.plugins.push(
                new webpack.NormalModuleReplacementPlugin(/^node:crypto$/, (resource) => {
                    resource.request = browserCrypto;
                })
            );
        }
        // The production compile cache is carried from one CI build to the next
        // (dashboard-ci.yml), and webpack keeps an entry it has not used for 60
        // days by default. Minified chunks are stored by their content hash, so
        // every commit added entries no later build asks for. Each build marks what
        // it reads as used, so a short age still keeps everything the current tree
        // needs. Webpack drops at most one stale pack per build, though, so this
        // only slows the growth: the image build stopped carrying its copy once it
        // sat at 16 GB (dashboard-publish.yml).
        if (!dev && config.cache && typeof config.cache === "object") {
            config.cache.maxAge = WEBPACK_CACHE_MAX_AGE_MS;
        }
        // The image build (docker/Dockerfile) starts from an empty .next and never
        // keeps it, so a compile cache there is only written, never read. Holding
        // and serializing it is what pushed the compile past the memory of CI's
        // runner and the box that builds an update: Next keeps every cache entry in
        // memory for the whole production compile (`maxMemoryGenerations:
        // Infinity`) and writes them all at the end. Measured on one tree, 14.7 GB
        // with the cache and 8.3 GB without. CI's builds turn it off too
        // (BUG-0308). The compiled output is the same either way.
        if (!dev && process.env.POLARIS_BUILD_COMPILE_CACHE === "off") config.cache = false;
        const probe = (process.env.POLARIS_BUILD_PROBE ?? "").split(",");
        if (isServer && !dev) {
            if (probe.includes("noconcat")) config.optimization.concatenateModules = false;
            if (probe.includes("parallel")) config.parallelism = 30;
            config.plugins.push({
                apply(compiler) {
                    const at = (name) => {
                        global.gc?.();
                        const m = process.memoryUsage();
                        console.log(`[probe] ${compiler.name} ${name} heap ${Math.round(m.heapUsed / 1e6)} rss ${Math.round(m.rss / 1e6)}`);
                    };
                    compiler.hooks.thisCompilation.tap("probe", (c) => {
                        c.hooks.finishModules.tap("probe", (modules) => {
                            at("modules built");
                            const by = new Map();
                            let total = 0;
                            for (const m of modules) {
                                const size = m.size();
                                const id = m.nameForCondition?.() ?? m.identifier();
                                const pkg = /node_modules[\\/]((?:@[^\\/]+[\\/])?[^\\/]+)/.exec(id)?.[1] ?? id.replace(/.*dashboard[\\/]/, "").split(/[\\/]/).slice(0, 5).join("/");
                                const e = by.get(pkg) ?? { size: 0, count: 0 };
                                e.size += size; e.count += 1; total += size; by.set(pkg, e);
                            }
                            console.log(`[probe] ${compiler.name} modules ${[...modules].length} source MB ${(total / 1e6).toFixed(0)} entries ${c.entries.size}`);
                            for (const [k, v] of [...by].sort((x, y) => y[1].size - x[1].size).slice(0, 70)) console.log(`[probe]   ${(v.size / 1e6).toFixed(2)} MB ${v.count} ${k}`);
                        });
                        c.hooks.afterChunks.tap("probe", (chunks) => {
                            at(`chunks ${[...chunks].length} groups ${c.chunkGroups.length}`);
                            const held = new Map();
                            let links = 0;
                            const names = new Map();
                            const nameOf = (m) => {
                                let n = names.get(m);
                                if (n) return n;
                                const id = m.nameForCondition?.() ?? m.identifier();
                                n = /node_modules[\\/]((?:@[^\\/]+[\\/])?[^\\/]+)/.exec(id)?.[1] ?? id.replace(/.*dashboard[\\/]/, "").split(/[\\/]/).slice(0, 5).join("/");
                                names.set(m, n);
                                return n;
                            };
                            const sizes = [];
                            for (const chunk of chunks) {
                                let n = 0;
                                for (const m of c.chunkGraph.getChunkModulesIterable(chunk)) {
                                    n += 1;
                                    const k = nameOf(m);
                                    held.set(k, (held.get(k) ?? 0) + 1);
                                }
                                links += n;
                                sizes.push([n, chunk.name ?? String(chunk.debugId)]);
                            }
                            sizes.sort((x, y) => y[0] - x[0]);
                            console.log(`[probe] ${compiler.name} links ${links} median ${sizes[sizes.length >> 1][0]} top ${sizes.slice(0, 12).map(([n, k]) => `${n} ${k}`).join(" | ")}`);
                            for (const at of [0.05, 0.1, 0.2, 0.3, 0.4]) console.log(`[probe]   at ${at}: ${sizes[Math.floor(sizes.length * at)].join(" ")}`);
                            for (const [k, v] of [...held].sort((x, y) => y[1] - x[1]).slice(0, 90)) console.log(`[probe]   links ${v} ${k}`);
                        });
                        c.hooks.afterOptimizeTree.tap("probe", (chunks) => at(`optimized, chunks ${[...chunks].length}`));
                        c.hooks.afterCodeGeneration.tap("probe", () => at(`code generated, results ${c.codeGenerationResults?.map?.size}`));
                        c.hooks.processAssets.tap({ name: "probe", stage: -2000 }, (assets) => at(`assets ${Object.keys(assets).length}`));
                        c.hooks.afterProcessAssets.tap("probe", () => at("assets processed"));
                    });
                }
            });
        }
        return config;
    }
};

export default nextConfig;
