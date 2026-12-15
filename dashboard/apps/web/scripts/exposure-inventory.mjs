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
    ["api-key", /deployRoute\(|variableRoutes\(|importRoute\(|authenticateRun\(|authenticateDevice|deviceProof|verifyDeviceProof|requireApiKey|authenticateApiKey|verifyAccessToken|authenticateRequest|authorizeRequest|bearerUser|requireBearer|resolveApiKey|api-key-auth|requireMyInstantsScope|requireScope|requireMcp|apiKeyUser/],
    ["webhook-signature", /verifyWebhookSignature|x-hub-signature|x-signature|stripe-signature|constructEvent|webhookSecret|WebhookSecret|verifyGithubSignature|verifySignature/],
    ["session", /apiUser\(|apiAdmin\(|apiPermission\(|requirePermission\(|resolveSession\(|polarAccessFor\(|extensionUser\(|requireExtension|readExtensionToken|bearerToken\(|withUser\(|pollRoute\(|actionRoute\(|backgroundUser|\bcaller\(|requireGameServer|appsInstallAccess|host\.(session|auth|users)\b|requireApplicationAccess|requireOrgPermission|requireDeploymentAccess|guardedUser|getSession|requireSession|requireUser|requireAdmin|requireInstanceAdmin|currentUser|sessionUser|getCurrentUser|getUserFromRequest|apiSession|requireAuth|withSession|requireAccount|auth\.api|requireRole|requireAccess|assertAccess|requirePermission|requireCapability|assertCan|canAccess|requireInstanceOwner|requireMember|requireDriveAccess|requireVault|viewerOf|requireViewer|requireActor|actorOf|requireCaller|guard[A-Z][A-Za-z]*\(/],
    ["signed-token", /timingSafeEqual|safeEqual|constantTimeEqual|verify[A-Z][A-Za-z]*(Token|Link|Ticket|Signature|Pass|Share|Sig)|hmac|createHmac|resolveShare|resolveLink|shareToken|linkToken|ticket|redeem|consume[A-Z]|findShareBy|byToken|ByToken|bySecret|BySecret|publicLink|resolvePublic|inviteToken|joinToken/i],
    ["local-secret", /authorizeCron\(|POLARIS_[A-Z_]*(SECRET|TOKEN|KEY)|INTERNAL_(SECRET|TOKEN)|x-polaris-internal|internalAuth|requireInternal|isInternalRequest|isLocalRequest/]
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
    const parts = relative(base, file).split(sep).slice(0, -1).filter((p) => !/^\(.*\)$/.test(p) && !p.startsWith("@"));
    return "/" + parts.join("/");
}

const read = (file) => readFileSync(file, "utf8");

/** Local imports a file pulls auth from: `@/lib/...` modules, one level deep. */
function importedSources(source, file) {
    const found = [];
    for (const match of source.matchAll(/from\s+"(\.{1,2}\/[^"]+)"/g)) {
        for (const ext of [".ts", "/index.ts", ".tsx"]) {
            const path = join(dirname(file), match[1] + ext);
            if (existsSync(path)) {
                found.push(path);
                break;
            }
        }
    }
    for (const match of source.matchAll(/from\s+"@\/lib\/([^"]+)"/g)) {
        for (const ext of [".ts", "/index.ts"]) {
            const path = join(WEB, "src", "lib", match[1] + ext);
            if (existsSync(path)) {
                found.push(path);
                break;
            }
        }
    }
    return found;
}

function methodsOf(source) {
    return [...source.matchAll(/export\s+(?:async\s+)?(?:function|const)\s+(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\b/g)].map((m) => m[1]);
}

/** The gate named by the route's own source, then by the helpers it imports. */
export function classify(file) {
    const source = read(file);
    // A signed-in wrapper told not to check is a public route on purpose.
    if (/signedIn:\s*false/.test(source)) return { gate: "none", via: "signedIn:false" };
    for (const [name, re] of CLASSES) {
        const hit = re.exec(source);
        if (hit) return { gate: name, via: hit[0] };
    }
    // A route that runs a server action: the action checks the caller itself.
    if (/from\s+"[^"]*\/actions"/.test(source)) return { gate: "session", via: "action" };
    // A re-export or a thin route: look one level into what it imports.
    for (const dep of importedSources(source, file)) {
        const text = read(dep);
        for (const [name, re] of CLASSES.slice(0, 4)) {
            const hit = re.exec(text);
            if (hit) return { gate: name, via: `import:${hit[0]}` };
        }
    }
    return { gate: "none", via: "", limited: /rateLimit|rate-limit|publicLimit|throttle|attempt/i.test(source) };
}

/** A page outside the signed-in shell is public unless its own source demands a user:
 *  reading the session to tailor a public page is not a gate. */
function classifyPage(file) {
    const source = read(file);
    const hit = /requireUser|guardedUser|requirePermission|requireApplicationAccess|requireAdmin/.exec(source);
    if (hit) return { gate: "session", via: hit[0] };
    const token = /timingSafeEqual|POLARIS_SETUP_TOKEN|ticket|consume[A-Z]/.exec(source);
    return { gate: "none", via: token ? `token:${token[0]}` : "", limited: /rateLimit/.test(source) };
}

export function inventory() {
    const rows = [];
    const routeFiles = walk(API, (n) => /^route\.(ts|tsx|js)$/.test(n));
    for (const file of routeFiles) {
        const c = classify(file);
        rows.push({ kind: "api", url: urlOf(join(WEB, "src", "app"), file), file: relative(join(WEB, "..", "..", ".."), file).split(sep).join("/"), methods: methodsOf(read(file)), ...c });
    }
    for (const app of readdirSync(APPS)) {
        const routes = join(APPS, app, "src", "routes");
        for (const file of walk(routes, (n) => /^route\.(ts|tsx|js)$/.test(n))) {
            const c = classify(file);
            rows.push({ kind: "app-route", url: urlOf(routes, file), app, file: relative(join(WEB, "..", "..", ".."), file).split(sep).join("/"), methods: methodsOf(read(file)), ...c });
        }
    }
    // Pages outside the signed-in shell. Pages inside `(app)` sit behind its layout.
    const appDir = join(WEB, "src", "app");
    for (const file of walk(appDir, (n) => /^page\.(tsx|ts)$/.test(n))) {
        const rel = relative(appDir, file).split(sep);
        if (rel[0] === "api") continue;
        const group = /^\(.*\)$/.test(rel[0]) ? rel[0] : "root";
        rows.push({ kind: "page", url: urlOf(appDir, file), file: relative(join(WEB, "..", "..", ".."), file).split(sep).join("/"), group, ...(group === "(app)" ? { gate: "session", via: "layout" } : group === "root" || group === "(public)" ? classifyPage(file) : classify(file)) });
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
        for (const r of rows) tally[`${r.kind}:${r.gate}`] = (tally[`${r.kind}:${r.gate}`] ?? 0) + 1;
        console.log(tally);
        for (const r of rows.filter((x) => x.gate === "none")) console.log(r.kind.padEnd(9), r.file);
    }
}
