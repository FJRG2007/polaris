/**
 * Every network entry point of the dashboard and the apps, and how each one decides
 * who is asking. Read by the exposure test (`test/security/exposure-inventory.test.ts`)
 * and runnable by hand:
 *
 *   node scripts/exposure-inventory.mjs            summary and the unauthenticated list
 *   node scripts/exposure-inventory.mjs --json     the whole inventory
 *
 * The classifier reads source text, so it is a floor and not a proof: a route is
 * "none" when none of the markers below appears in it or in a helper it calls, and
 * every "none" must be listed in `exposure-allowlist.json` with a reason.
 */

import { fileURLToPath } from "node:url";
import { dirname, join, relative, sep } from "node:path";
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";

const here = fileURLToPath(new URL(".", import.meta.url));
export const WEB = join(here, "..");
export const APPS = join(WEB, "..");
const API = join(WEB, "src", "app", "api");

/** Marker families, tested in order; the first that matches names the route's gate. */
const CLASSES = [
    ["delegates", /appRouteHandler\(/],
    [
        "api-key",
        /deployRoute\(|storeRoute\(|readFlagRequest\(|exchangeCiIdentity\(|variableRoutes\(|importRoute\(|authenticateRun\(|authenticateDevice|deviceProof|verifyDeviceProof|requireApiKey|verifyAccessToken|authenticateRequest|authorizeRequest|bearerUser|requireBearer|resolveApiKey|requireMyInstantsScope|requireScope|requireMcp|apiKeyUser|authenticateClient/
    ],
    ["api-key-read", /authenticateApiKey/],
    [
        "webhook-signature",
        /verifyWebhookSignature|x-hub-signature|x-gitlab-token|x-signature|stripe-signature|constructEvent|webhookSecret|WebhookSecret|verifyGithubSignature|verifySignature/
    ],
    [
        "session",
        /apiUser\(|apiAdmin\(|apiPermission\(|requirePermission\(|resolveSession\(|polarAccessFor\(|extensionUser\(|requireExtension|readExtensionToken|bearerToken\(|withUser\(|pollRoute\(|actionRoute\(|\bcaller\(|requireGameServer|appsInstallAccess|host\.(session|auth|users)\b|requireApplicationAccess|requireOrgPermission|requireDeploymentAccess|guardedUser|requireSession|requireUser|requireAdmin|requireInstanceAdmin|apiSession|requireAuth|withSession|requireAccount|auth\.api|requireRole|requireAccess|assertAccess|requirePermission|requireCapability|assertCan|canAccess|requireInstanceOwner|requireMember|requireDriveAccess|requireVault|viewerOf|requireViewer|requireActor|actorOf|requireCaller|guard(?!Env\()[A-Z][A-Za-z]*\(/
    ],
    // A read of the caller counts only where the same source refuses a caller without one.
    [
        "session-read",
        /backgroundUser|getSession|getCurrentUser|currentUser|sessionUser|getUserFromRequest/
    ],
    [
        "signed-token",
        /timingSafeEqual|safeEqual|constantTimeEqual|verify[A-Z][A-Za-z]*(Token|Link|Ticket|Signature|Pass|Share|Sig)|hmac|createHmac|resolveShare|resolveLink|shareToken|linkToken|redeem|consume[A-Z]|findShareBy|byToken|ByToken|bySecret|BySecret|publicLink|resolvePublic|inviteToken|joinToken|ForToken|OfLink|FramePass/i
    ],
    ["signed-token", /\bticket[A-Z]|[a-z]Ticket\b|[a-z]Ticket[A-Z(]/],
    [
        "local-secret",
        /authorizeCron\(|POLARIS_[A-Z_]*(SECRET|TOKEN|KEY)|INTERNAL_(SECRET|TOKEN)|x-polaris-internal|internalAuth|requireInternal|isInternalRequest|isLocalRequest|InternalKey/
    ]
];

function walk(dir, accept, out = []) {
    if (!existsSync(dir)) return out;
    for (const name of readdirSync(dir)) {
        if (name === "node_modules" || name === "dist" || name === ".next") continue;
        const path = join(dir, name);
        const info = statSync(path);
        if (info.isDirectory()) walk(path, accept, out);
        else if (accept(name, path)) out.push(path);
    }
    return out;
}

/** The URL a file under `src/app` serves: groups in parentheses are not part of it. */
export function urlOf(base, file) {
    const parts = relative(base, file)
        .split(sep)
        .slice(0, -1)
        .filter((p) => !/^\(.*\)$/.test(p) && !p.startsWith("@"));
    return "/" + parts.join("/");
}

const read = (file) => readFileSync(file, "utf8");

/** A refusal in the same source: what turns a read of the caller into a gate. */
const REFUSES = /\b40[13]\b|unauthori[sz]ed|forbidden|redirect\(|notFound\(/i;

/**
 * The first marker that gates `text`. For a helper module `from` is the route that
 * imports it: a marker the helper defines counts only when the route uses that name,
 * and the route's own read of the caller counts only beside a refusal.
 */
function gateOf(text, classes, from) {
    for (const [name, re] of classes) {
        for (const hit of text.matchAll(new RegExp(re.source, `${re.flags}g`))) {
            const word = hit[0].replace(/\($/, "");
            const literal = word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
            const defined =
                from !== undefined &&
                new RegExp(`(^|\\s)(async\\s+)?(function|const)\\s+${literal}\\b`).test(text);
            if (defined && !from.includes(word)) continue;
            const read = name.endsWith("-read");
            const own = from === undefined || defined;
            if (read && own && !REFUSES.test(from ?? text)) continue;
            return { gate: read ? name.slice(0, -"-read".length) : name, via: hit[0] };
        }
    }
    return null;
}

/** The families a helper module is searched for: what a route can inherit from one. */
const INHERITED = CLASSES.filter(([name]) => name !== "signed-token" && name !== "local-secret");

/** The caller readers: a read alone gates nothing, see `REFUSES`. */
const READS = new RegExp(
    CLASSES.filter(([name]) => name.endsWith("-read"))
        .map(([, re]) => re.source)
        .join("|")
);

/**
 * Local imports a file pulls auth from: relative and `@/lib/...` modules, one level
 * deep. A type-only import is skipped, and so is one that brings in nothing but a
 * caller reader: the route's own source already decided whether that read gates.
 */
function importedSources(source, file) {
    const found = [];
    for (const match of source.matchAll(
        /(import|export)\s+(type\s+)?([^;"]*?)\s*from\s+"(\.{1,2}\/[^"]+|@\/lib\/[^"]+)"/g
    )) {
        const [, , typeOnly, clause, spec] = match;
        if (typeOnly) continue;
        const names = /^\{([^}]*)\}$/.test(clause)
            ? clause
                  .slice(1, -1)
                  .split(",")
                  .map((n) => n.trim().split(/\s+/)[0])
                  .filter(Boolean)
            : null;
        if (names && names.length > 0 && names.every((n) => n === "type" || READS.test(n)))
            continue;
        const [base, exts] = spec.startsWith("@/lib/")
            ? [join(WEB, "src", "lib", spec.slice(6)), [".ts", "/index.ts"]]
            : [join(dirname(file), spec), [".ts", "/index.ts", ".tsx"]];
        const path = exts.map((ext) => base + ext).find((candidate) => existsSync(candidate));
        if (path) found.push(path);
    }
    return found;
}

function methodsOf(source) {
    return [
        ...source.matchAll(
            /export\s+(?:async\s+)?(?:function|const)\s+(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\b/g
        )
    ].map((m) => m[1]);
}

/** The gate named by the route's own source, then by the helpers it imports. */
export function classify(file) {
    const source = read(file);
    // A signed-in wrapper told not to check is a public route on purpose.
    if (/signedIn:\s*false/.test(source)) return { gate: "none", via: "signedIn:false" };
    const own = gateOf(source, CLASSES);
    if (own) return own;
    // A route that runs a server action: the action checks the caller itself.
    if (/from\s+"[^"]*\/actions"/.test(source)) return { gate: "session", via: "action" };
    // A re-export or a thin route: look one level into what it imports.
    for (const dep of importedSources(source, file)) {
        const hit = gateOf(read(dep), INHERITED, source);
        if (hit) return { gate: hit.gate, via: `import:${hit.via}` };
    }
    return {
        gate: "none",
        via: "",
        limited: /rateLimit|rate-limit|publicLimit|throttle|attempt/i.test(source)
    };
}

/** A page outside the signed-in shell is public unless its own source demands a user:
 *  reading the session to tailor a public page is not a gate. */
function classifyPage(file) {
    const source = read(file);
    const hit =
        /requireUser|guardedUser|requirePermission|requireApplicationAccess|requireAdmin/.exec(
            source
        );
    if (hit) return { gate: "session", via: hit[0] };
    const token = /timingSafeEqual|POLARIS_SETUP_TOKEN|ticket|consume[A-Z]/.exec(source);
    return {
        gate: "none",
        via: token ? `token:${token[0]}` : "",
        limited: /rateLimit/.test(source)
    };
}

export function inventory() {
    const rows = [];
    const routeFiles = walk(API, (n) => /^route\.(ts|tsx|js)$/.test(n));
    for (const file of routeFiles) {
        const c = classify(file);
        rows.push({
            kind: "api",
            url: urlOf(join(WEB, "src", "app"), file),
            file: relative(join(WEB, "..", "..", ".."), file)
                .split(sep)
                .join("/"),
            methods: methodsOf(read(file)),
            ...c
        });
    }
    for (const app of readdirSync(APPS)) {
        const routes = join(APPS, app, "src", "routes");
        for (const file of walk(routes, (n) => /^route\.(ts|tsx|js)$/.test(n))) {
            const c = classify(file);
            rows.push({
                kind: "app-route",
                url: urlOf(routes, file),
                app,
                file: relative(join(WEB, "..", "..", ".."), file)
                    .split(sep)
                    .join("/"),
                methods: methodsOf(read(file)),
                ...c
            });
        }
    }
    // Pages outside the signed-in shell. Pages inside `(app)` sit behind its layout.
    const appDir = join(WEB, "src", "app");
    for (const file of walk(appDir, (n) => /^page\.(tsx|ts)$/.test(n))) {
        const rel = relative(appDir, file).split(sep);
        if (rel[0] === "api") continue;
        const group = /^\(.*\)$/.test(rel[0]) ? rel[0] : "root";
        rows.push({
            kind: "page",
            url: urlOf(appDir, file),
            file: relative(join(WEB, "..", "..", ".."), file)
                .split(sep)
                .join("/"),
            group,
            ...(group === "(app)"
                ? { gate: "session", via: "layout" }
                : group === "root" || group === "(public)"
                  ? classifyPage(file)
                  : classify(file))
        });
    }
    return rows.sort((a, b) => a.file.localeCompare(b.file));
}

export function allowlist() {
    return JSON.parse(readFileSync(join(WEB, "scripts", "exposure-allowlist.json"), "utf8"));
}

if (process.argv[1] && process.argv[1].endsWith("exposure-inventory.mjs")) {
    const rows = inventory();
    if (process.argv.includes("--json")) console.log(JSON.stringify(rows, null, 1));
    else {
        const tally = {};
        for (const r of rows)
            tally[`${r.kind}:${r.gate}`] = (tally[`${r.kind}:${r.gate}`] ?? 0) + 1;
        console.log(tally);
        for (const r of rows.filter((x) => x.gate === "none"))
            console.log(r.kind.padEnd(9), r.file);
    }
}
