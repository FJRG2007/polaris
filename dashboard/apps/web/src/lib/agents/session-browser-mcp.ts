/**
 * The worker browser's server inside a container session: a stdio MCP server
 * the agent drives (navigate, click, type, read, screenshot), and beside it a
 * small HTTP listener the dashboard dials for the live view and the person's
 * input. Node's standard library only - CDP over Node's own `WebSocket` - so it
 * needs nothing installed beyond the browser. Written to the session's state
 * folder at boot (`asFile()` in session-runtime, decoded by the boot script)
 * and registered beside Polaris's own server in `mcpConfig()`.
 *
 * Chromium is not in the session image (`node:24`). It is installed the first
 * time the agent reaches for the browser, never at boot: a session that never
 * browses never pays for it. The install is Debian's `chromium` package
 * through the passwordless sudo the session account already has, with apt's
 * download cache pointed into the session home (`~/.cache/polaris-browser`),
 * which is the one folder that outlives a container - so the second session
 * reinstalls from the packages it already has instead of fetching them again.
 * Only where Polaris owns the machine (`POLARIS_BROWSER_INSTALL=1`); on a
 * machine somebody else owns it uses a Chromium that is already there, or says
 * there is none.
 *
 * Chromium runs with `--no-sandbox`: its own sandbox needs kernel features a
 * container's seccomp profile withholds, and the container is the boundary.
 *
 * The listener answers only `Authorization: Bearer <POLARIS_BROWSER_KEY>`, a
 * key the dashboard derives from the session's id (session-browser-link.ts):
 * the container's private network reaches it, and nothing on it can watch or
 * steer the browser without that key.
 *
 * Protocol and limits: `session-browser-protocol.ts`, from Agent
 * Orchestrator's `browserstream` (Apache-2.0).
 */

import * as protocol from "./session-browser-protocol";

/** MCP's revision this server speaks when the client names none it knows. */
const PROTOCOL_VERSION = "2025-06-18";

export function browserMcpScript(): string {
    return `import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { createInterface } from "node:readline";
import { randomUUID, timingSafeEqual } from "node:crypto";
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { constants, createReadStream, statSync } from "node:fs";
import { basename, delimiter, join, resolve as resolvePath } from "node:path";
import { homedir, tmpdir } from "node:os";

const KEY = process.env.POLARIS_BROWSER_KEY || "";
const PORT = Number(process.env.POLARIS_BROWSER_PORT) || ${protocol.BROWSER_STREAM_PORT};
const MAY_INSTALL = process.env.POLARIS_BROWSER_INSTALL === "1";
const TOOLS = ${JSON.stringify(protocol.BROWSER_TOOLS)};
const VIEWPORT = ${JSON.stringify(protocol.BROWSER_VIEWPORT)};
const METHODS = new Set(${JSON.stringify(protocol.CDP_METHODS)});
const NOTICE = ${JSON.stringify(protocol.UNTRUSTED_NOTICE)};
const READ_MAX = ${protocol.READ_MAX_CHARS};
const FRAME_MAX = ${protocol.MAX_FRAME_BYTES};
const HEADER = ${protocol.FRAME_HEADER_BYTES};
const KNOWN = ["2024-11-05", "2025-03-26", "2025-06-18"];
const BINARIES = ["chromium", "chromium-browser", "google-chrome", "google-chrome-stable"];

// ---------------------------------------------------------------- state
const TABS_MAX = ${protocol.TABS_MAX};
const LOG_MAX = ${protocol.LOG_MAX};
const state = { status: "idle", url: "", title: "", agentDriving: false,
    revision: ${protocol.BROWSER_REVISION}, tabs: [], dialog: null, chooser: null, select: null, cursor: null, downloads: [] };
let driving = 0;
let browser = null; // the page in front: { id, socket, call, on, url, title }
let engine = null; // { child, port, control }
const pages = new Map();
const attaching = new Map();
const logs = { console: [], network: [] };
const requests = new Map();
const downloadDir = join(tmpdir(), "polaris-browser-downloads");
let dialogTimer = null;
let dialogPage = null;
let chooserNode = 0;
let phone = false;
let scheme = "";
let nextDialog = null; // how the agent said the next dialog is answered
let starting = null;
let sequence = 0;
let lastFrame = null;
const viewers = new Set();

function packet(body) {
    const out = Buffer.alloc(4 + body.length);
    out.writeUInt32BE(body.length, 0);
    body.copy(out, 4);
    return out;
}
function statePacket() {
    const json = Buffer.from(JSON.stringify(state), "utf8");
    return packet(Buffer.concat([Buffer.from([${protocol.FRAME_VERSION}, ${protocol.KIND_STATE}]), json]));
}
function framePacket(jpeg, width, height) {
    const head = Buffer.alloc(HEADER);
    head[0] = ${protocol.FRAME_VERSION};
    head[1] = ${protocol.KIND_JPEG};
    head.writeBigUInt64BE(BigInt(++sequence), 2);
    head.writeBigUInt64BE(BigInt(Date.now()), 10);
    head.writeUInt16BE(width, 18);
    head.writeUInt16BE(height, 20);
    return packet(Buffer.concat([head, jpeg]));
}
function publishState(patch) {
    Object.assign(state, patch, { agentDriving: driving > 0,
        tabs: [...pages.values()].slice(0, TABS_MAX).map((p) => ({ id: p.id, title: p.title.slice(0, 200), url: p.url, active: p === browser })) });
    const out = statePacket();
    for (const viewer of viewers) viewer.res.write(out);
}
// Latest value first: a viewer still draining its last frame gets the newest
// one when it drains, never a queue of old ones.
function publishFrame(out) {
    lastFrame = out;
    for (const viewer of viewers) {
        if (viewer.busy) { viewer.pending = true; continue; }
        viewer.busy = !viewer.res.write(out);
    }
}

// ---------------------------------------------------------------- chromium
async function executable(path) {
    try { await access(path, constants.X_OK); return true; } catch { return false; }
}
async function findChromium() {
    const dirs = (process.env.PATH || "").split(delimiter).filter(Boolean);
    for (const name of BINARIES) for (const dir of dirs) {
        const path = join(dir, name);
        if (await executable(path)) return path;
    }
    return null;
}
function run(command, args) {
    return new Promise((resolve) => {
        const child = spawn(command, args, { stdio: ["ignore", "ignore", "pipe"], windowsHide: true });
        let errors = "";
        child.stderr.on("data", (chunk) => { errors = (errors + chunk).slice(-2000); });
        child.on("error", () => resolve({ ok: false, errors: "could not start " + command }));
        child.on("close", (code) => resolve({ ok: code === 0, errors }));
    });
}
async function installChromium() {
    if (!MAY_INSTALL) throw new Error("This machine has no Chromium, and Polaris does not install software on a machine it does not own.");
    publishState({ status: "installing" });
    const cache = join(homedir(), ".cache", "polaris-browser", "apt");
    await mkdir(join(cache, "partial"), { recursive: true }).catch(() => {});
    const apt = ["-n", "env", "DEBIAN_FRONTEND=noninteractive", "apt-get"];
    const update = await run("sudo", [...apt, "update", "-qq"]);
    if (!update.ok) throw new Error("The package lists could not be fetched to install Chromium.");
    const install = await run("sudo", [...apt, "install", "-y", "-qq", "--no-install-recommends",
        "-o", "Dir::Cache::Archives=" + cache, "chromium", "fonts-liberation"]);
    if (!install.ok) throw new Error("Chromium could not be installed in this session.");
    const found = await findChromium();
    if (!found) throw new Error("Chromium was installed but cannot be found.");
    return found;
}
function cdp(url, closed) {
    return new Promise((resolve, reject) => {
        const socket = new WebSocket(url);
        let next = 0;
        const waiting = new Map();
        const listeners = new Map();
        socket.addEventListener("open", () => resolve({
            socket,
            call(method, params = {}) {
                const id = ++next;
                socket.send(JSON.stringify({ id, method, params }));
                return new Promise((ok, fail) => {
                    const timer = setTimeout(() => { waiting.delete(id); fail(new Error(method + " timed out")); }, 30000);
                    waiting.set(id, { ok, fail, timer });
                });
            },
            on(method, handler) { listeners.set(method, handler); }
        }));
        socket.addEventListener("error", () => reject(new Error("The browser could not be reached.")));
        socket.addEventListener("close", () => {
            for (const { fail, timer } of waiting.values()) { clearTimeout(timer); fail(new Error("The browser closed.")); }
            waiting.clear();
            if (closed) closed();
        });
        socket.addEventListener("message", (event) => {
            let message;
            try { message = JSON.parse(String(event.data)); } catch { return; }
            if (message.id && waiting.has(message.id)) {
                const { ok, fail, timer } = waiting.get(message.id);
                clearTimeout(timer);
                waiting.delete(message.id);
                return message.error ? fail(new Error(message.error.message || "CDP error")) : ok(message.result || {});
            }
            const handler = message.method && listeners.get(message.method);
            if (handler) handler(message.params || {});
        });
    });
}
function keep(list, entry) {
    list.push(entry);
    if (list.length > LOG_MAX) list.splice(0, list.length - LOG_MAX);
}
// A site that wants a name and password before it shows anything, or whose
// certificate this browser does not trust. Neither holds the page: it is
// already showing the refusal, and is opened again with what the person says.
const refusalOf = (dialog) => Boolean(dialog) && (dialog.type === "signin" || dialog.type === "certificate");
function siteOf(url) {
    try { return new URL(url); } catch { return null; }
}
function noteRefusal(link, type, url) {
    const site = siteOf(url);
    link.refused = site && (site.protocol === "https:" || site.protocol === "http:") ? { type, site } : null;
}
function showRefusal(link) {
    const refused = link.refused;
    link.refused = null;
    if (!refused) {
        if (dialogPage === link && refusalOf(state.dialog)) { dialogPage = null; publishState({ dialog: null }); }
        return;
    }
    link.asked = refused;
    dialogPage = link;
    publishState({ dialog: { type: refused.type, message: refused.site.host.slice(0, 2000), prompt: "" } });
}
// The name and password go to that one origin, and are forgotten once the page
// is in: Chromium keeps them for the rest of its own session.
async function signIn(link, site, username, password) {
    link.login = { origin: site.origin, username, password, tried: false };
    await link.call("Fetch.enable", { handleAuthRequests: true, patterns: [{ urlPattern: site.origin + "/*" }] });
    await link.call("Page.navigate", { url: site.href });
}
function forgetLogin(link) {
    if (!link.login) return;
    link.login = null;
    link.call("Fetch.disable").catch(() => {});
}
function onAuth(link, params) {
    const login = link.login;
    const asks = params.authChallenge || {};
    const gives = login && !login.tried && asks.source !== "Proxy" && asks.origin === login.origin;
    if (gives) login.tried = true;
    link.call("Fetch.continueWithAuth", { requestId: params.requestId, authChallengeResponse: gives
        ? { response: "ProvideCredentials", username: login.username, password: login.password }
        : { response: "CancelAuth" } }).catch(() => {});
}
// Only the host the person went ahead to; any other bad certificate is refused.
async function trust(link, site) {
    (link.trusted ||= new Set()).add(site.host);
    await link.call("Security.enable");
    await link.call("Security.setOverrideCertificateErrors", { override: true });
    await link.call("Page.navigate", { url: site.href });
}
function onCertificate(link, params) {
    const site = siteOf(params.requestURL);
    const action = site && link.trusted && link.trusted.has(site.host) ? "continue" : "cancel";
    link.call("Security.handleCertificateError", { eventId: params.eventId, action }).catch(() => {});
    // Refused here, the page stays where it was: the question is put at once.
    if (action === "continue" || ![...requests.values()].some((entry) => entry.top === params.requestURL)) return;
    noteRefusal(link, "certificate", params.requestURL);
    showRefusal(link);
}
function closeDialog(accept, text, user) {
    clearTimeout(dialogTimer);
    const page = state.dialog && dialogPage;
    const refused = refusalOf(state.dialog) ? state.dialog.type : "";
    dialogPage = null;
    publishState({ dialog: null });
    if (refused) {
        if (!accept || !page || !page.asked) return null;
        const site = page.asked.site;
        return refused === "signin" ? signIn(page, site, user || "", text || "") : trust(page, site);
    }
    return page ? page.call("Page.handleJavaScriptDialog", { accept, promptText: text || "" }).catch(() => {}) : null;
}
// A dialog stops the page until it is answered: somebody watching has twenty
// seconds, nobody watching none, and only an alert or leaving is agreed to.
function onDialog(link, params) {
    const type = String(params.type || "alert");
    dialogPage = link;
    publishState({ dialog: { type, message: String(params.message || "").slice(0, 2000), prompt: String(params.defaultPrompt || "").slice(0, 2000) } });
    keep(logs.console, { level: "dialog", text: (type + ": " + params.message).slice(0, 600), at: Date.now() });
    clearTimeout(dialogTimer);
    if (nextDialog) {
        const { accept, text } = nextDialog;
        nextDialog = null;
        return void closeDialog(accept, text);
    }
    dialogTimer = setTimeout(() => closeDialog(type === "alert" || type === "beforeunload"), viewers.size ? 20000 : 500);
}
async function wire(link, id) {
    await link.call("Page.enable");
    await link.call("Runtime.enable");
    await link.call("Emulation.setDeviceMetricsOverride", { width: VIEWPORT.width, height: VIEWPORT.height, deviceScaleFactor: 1, mobile: false });
    link.on("Page.screencastFrame", (params) => {
        link.call("Page.screencastFrameAck", { sessionId: params.sessionId }).catch(() => {});
        if (link !== browser) return;
        const jpeg = Buffer.from(String(params.data || ""), "base64");
        if (!jpeg.length || jpeg.length > FRAME_MAX) return;
        const meta = params.metadata || {};
        publishFrame(framePacket(jpeg, Math.round(meta.deviceWidth || VIEWPORT.width), Math.round(meta.deviceHeight || VIEWPORT.height)));
    });
    link.on("Page.frameNavigated", (params) => {
        if (!params.frame || params.frame.parentId) return;
        link.url = String(params.frame.url || "").slice(0, 4096);
        publishState(link === browser ? { url: link.url, chooser: null, select: null } : {});
        showRefusal(link);
    });
    link.on("Page.loadEventFired", () => { forgetLogin(link); refreshTitle(link).catch(() => {}); });
    link.on("Fetch.requestPaused", (params) => { link.call("Fetch.continueRequest", { requestId: params.requestId }).catch(() => {}); });
    link.on("Fetch.authRequired", (params) => onAuth(link, params));
    link.on("Security.certificateError", (params) => onCertificate(link, params));
    link.on("Page.javascriptDialogOpening", (params) => onDialog(link, params));
    link.on("Page.javascriptDialogClosed", () => { clearTimeout(dialogTimer); publishState({ dialog: null }); });
    link.on("Page.fileChooserOpened", (params) => {
        if (link !== browser) return;
        chooserNode = params.backendNodeId || 0;
        if (chooserNode) publishState({ chooser: { multiple: params.mode === "selectMultiple" } });
    });
    link.on("Runtime.consoleAPICalled", (params) => {
        const text = (params.args || []).map((a) => String(a.value !== undefined ? a.value : a.description || a.type)).join(" ");
        keep(logs.console, { level: String(params.type || "log").slice(0, 20), text: text.slice(0, 600), at: Date.now() });
    });
    link.on("Runtime.exceptionThrown", (params) => {
        const detail = params.exceptionDetails || {};
        const text = (detail.exception && detail.exception.description) || detail.text || "error";
        keep(logs.console, { level: "error", text: String(text).slice(0, 600), at: Date.now() });
    });
    link.on("Network.requestWillBeSent", (params) => {
        const entry = { method: String(params.request.method).slice(0, 20), url: String(params.request.url).slice(0, 600), status: 0, failed: "", at: Date.now() };
        // Never listed: it is only for telling the page itself from what it loads.
        Object.defineProperty(entry, "top", { value: params.type === "Document" && params.frameId === id ? String(params.request.url) : "" });
        requests.set(params.requestId, entry);
        if (requests.size > LOG_MAX) requests.delete(requests.keys().next().value);
        keep(logs.network, entry);
    });
    link.on("Network.responseReceived", (params) => {
        const entry = requests.get(params.requestId);
        if (entry) entry.status = Number(params.response && params.response.status) || 0;
        if (params.type !== "Document" || params.frameId !== id) return;
        const headers = (params.response && params.response.headers) || {};
        const wants = Object.keys(headers).find((name) => name.toLowerCase() === "www-authenticate");
        if (params.response.status === 401 && wants && /basic|digest|ntlm/i.test(String(headers[wants]))) noteRefusal(link, "signin", params.response.url);
        else link.refused = null;
    });
    link.on("Network.loadingFailed", (params) => {
        const entry = requests.get(params.requestId);
        if (entry) entry.failed = String(params.errorText || "failed").slice(0, 200);
        if (entry && entry.top && /^net::ERR_CERT_/.test(entry.failed)) noteRefusal(link, "certificate", entry.top);
    });
    await link.call("Network.enable").catch(() => {});
    await link.call("Page.setInterceptFileChooserDialog", { enabled: true }).catch(() => {});
    if (phone) await identify(link);
    if (scheme) await color(link);
}
function attach(id) {
    if (pages.has(id)) return Promise.resolve(pages.get(id));
    if (!attaching.has(id)) {
        attaching.set(id, (async () => {
            const link = await cdp("ws://127.0.0.1:" + engine.port + "/devtools/page/" + id, () => dropPage(id));
            Object.assign(link, { id, url: "", title: "" });
            await wire(link, id);
            // Already on its way when this was listening: asked once.
            const info = ((await engine.control.call("Target.getTargetInfo", { targetId: id }).catch(() => ({}))).targetInfo) || {};
            link.url ||= String(info.url || "").slice(0, 4096);
            link.title ||= String(info.title || "").slice(0, 512);
            pages.set(id, link);
            return link;
        })().finally(() => attaching.delete(id)));
    }
    return attaching.get(id);
}
// A page left behind stops working after ten minutes, so its timers and its
// animations cost the machine nothing; it goes on as it was when it is shown.
const REST_AFTER = 600000;
function rest(link) {
    clearTimeout(link.restTimer);
    link.restTimer = setTimeout(() => {
        if (link === browser || pages.get(link.id) !== link) return;
        link.resting = true;
        link.call("Page.setWebLifecycleState", { state: "frozen" }).catch(() => {});
    }, REST_AFTER);
}
async function wake(link) {
    clearTimeout(link.restTimer);
    if (!link.resting) return;
    link.resting = false;
    await link.call("Page.setWebLifecycleState", { state: "active" }).catch(() => {});
}
async function showPage(link) {
    if (browser === link) return;
    await stopCast();
    if (browser) rest(browser);
    browser = link;
    await wake(link);
    chooserNode = 0;
    await link.call("Page.bringToFront").catch(() => {});
    publishState({ url: link.url, title: link.title, chooser: null, select: null });
    if (viewers.size > 0) await startCast();
}
function dropPage(id) {
    const link = pages.get(id);
    pages.delete(id);
    if (link) clearTimeout(link.restTimer);
    if (link && link === dialogPage) { clearTimeout(dialogTimer); dialogPage = null; state.dialog = null; }
    if (!link || link !== browser) return publishState({});
    browser = null;
    const next = [...pages.values()].pop();
    if (next) showPage(next).catch(() => {});
    else publishState({ status: "idle", url: "", title: "", dialog: null, chooser: null, select: null });
}
async function openPage(url) {
    if (pages.size >= TABS_MAX) throw new Error("Too many pages are open. Close one first.");
    const made = await engine.control.call("Target.createTarget", { url: url || "about:blank" });
    const link = await attach(made.targetId);
    await showPage(link);
    return link;
}
async function tab(action, id) {
    if (action === "new") return openPage();
    const link = pages.get(id);
    if (!link) return null;
    if (action === "select") return showPage(link);
    if (pages.size === 1) await openPage();
    await engine.control.call("Target.closeTarget", { targetId: id });
    dropPage(id);
    return null;
}
// The browser's own name, minus "Headless", or as Chrome on a phone says it.
async function identify(link) {
    const version = await engine.control.call("Browser.getVersion").catch(() => null);
    if (!version) return;
    let userAgent = String(version.userAgent).replace("Headless", "");
    if (phone) userAgent = userAgent.replace(/\\([^)]*\\)/, "(Linux; Android 10; K)").replace(" Safari/", " Mobile Safari/");
    await link.call("Emulation.setUserAgentOverride", { userAgent }).catch(() => {});
}
function color(link) {
    return link.call("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: scheme }] }).catch(() => {});
}
function listDownload(entry) {
    const all = [...state.downloads, entry];
    for (const old of all.slice(0, -10)) rm(join(downloadDir, old.id), { force: true }).catch(() => {});
    publishState({ downloads: all.slice(-10) });
}
// The whole page, as tall as it is up to what Chromium paints in one piece.
async function wholePage(format) {
    const metrics = await browser.call("Page.getLayoutMetrics");
    const size = metrics.cssContentSize || metrics.contentSize;
    const clip = { x: 0, y: 0, width: Math.min(4096, Math.max(VIEWPORT.width, Math.ceil(size.width))), height: Math.min(16384, Math.max(VIEWPORT.height, Math.ceil(size.height))), scale: 1 };
    const shot = await browser.call("Page.captureScreenshot", { format, ...(format === "jpeg" ? { quality: 60 } : {}), captureBeyondViewport: true, clip });
    return String(shot.data || "");
}
async function keepPage(what) {
    const pdf = what === "pdf";
    const data = Buffer.from(pdf ? String((await browser.call("Page.printToPDF", { printBackground: true })).data || "") : await wholePage("png"), "base64");
    const id = randomUUID();
    await mkdir(downloadDir, { recursive: true });
    await writeFile(join(downloadDir, id), data);
    const name = (state.title || "page").replace(/[^\\p{L}\\p{N} ._-]+/gu, "-").slice(0, 80) + (pdf ? ".pdf" : ".png");
    listDownload({ id, name, received: data.length, total: data.length, status: "completed" });
    return { id };
}
// Runs in the page: what is selected, in a field or in the text. Never a password.
const SELECTED = "(() => { const el = document.activeElement;" +
    " if (el && el.type !== 'password' && typeof el.selectionStart === 'number' && el.selectionEnd > el.selectionStart) return { text: el.value.slice(el.selectionStart, el.selectionEnd).slice(0, 20000) };" +
    " return { text: String(getSelection() || '').slice(0, 20000) }; })()";
async function watchDownloads(control) {
    await mkdir(downloadDir, { recursive: true });
    control.on("Browser.downloadWillBegin", (params) => {
        listDownload({ id: String(params.guid), name: basename(String(params.suggestedFilename || "download")).slice(0, 300), received: 0, total: 0, status: "inProgress" });
    });
    control.on("Browser.downloadProgress", (params) => {
        const entry = state.downloads.find((d) => d.id === params.guid);
        if (!entry) return;
        const done = params.state !== "inProgress";
        const moved = done || params.receivedBytes - entry.received > (params.totalBytes || 10485760) / 20;
        entry.received = params.receivedBytes || 0;
        entry.total = params.totalBytes || 0;
        entry.status = params.state;
        if (moved) publishState({});
    });
    await control.call("Browser.setDownloadBehavior", { behavior: "allowAndName", downloadPath: downloadDir, eventsEnabled: true });
}
async function launch() {
    const path = (await findChromium()) || (await installChromium());
    const profile = join(tmpdir(), "polaris-browser-profile");
    await rm(profile, { recursive: true, force: true }).catch(() => {});
    await mkdir(profile, { recursive: true });
    const child = spawn(path, ["--headless", "--no-sandbox", "--disable-dev-shm-usage", "--no-first-run",
        "--no-default-browser-check", "--remote-debugging-address=127.0.0.1", "--remote-debugging-port=0",
        "--user-data-dir=" + profile, "--window-size=" + VIEWPORT.width + "," + VIEWPORT.height, "about:blank"],
        { stdio: "ignore", windowsHide: true });
    child.on("exit", () => {
        engine = null;
        browser = null;
        pages.clear();
        publishState({ status: "idle", dialog: null, chooser: null, select: null });
    });
    let port = 0;
    for (let i = 0; i < 100 && !port; i++) {
        await new Promise((r) => setTimeout(r, 100));
        const text = await readFile(join(profile, "DevToolsActivePort"), "utf8").catch(() => "");
        port = Number(text.split("\\n")[0]) || 0;
    }
    if (!port) { child.kill("SIGKILL"); throw new Error("The browser did not start."); }
    const base = "http://127.0.0.1:" + port;
    const targets = await (await fetch(base + "/json/list")).json();
    const page = targets.find((t) => t.type === "page");
    if (!page) { child.kill("SIGKILL"); throw new Error("The browser has no page open."); }
    const version = await (await fetch(base + "/json/version")).json();
    const control = await cdp(version.webSocketDebuggerUrl);
    engine = { child, port, control };
    browser = await attach(page.id);
    // A popup (a sign-in window, a link to a new tab) comes to the front.
    control.on("Target.targetCreated", (params) => {
        const info = params.targetInfo || {};
        if (info.type !== "page" || pages.has(info.targetId) || attaching.has(info.targetId)) return;
        if (pages.size >= TABS_MAX) return void control.call("Target.closeTarget", { targetId: info.targetId }).catch(() => {});
        attach(info.targetId).then((link) => (info.openerId ? showPage(link) : publishState({}))).catch(() => {});
    });
    control.on("Target.targetInfoChanged", (params) => {
        const info = params.targetInfo || {};
        const link = pages.get(info.targetId);
        if (!link) return;
        link.title = String(info.title || "").slice(0, 512);
        link.url = String(info.url || "").slice(0, 4096);
        publishState(link === browser ? { url: link.url, title: link.title } : {});
    });
    await control.call("Target.setDiscoverTargets", { discover: true }).catch(() => {});
    await watchDownloads(control).catch(() => {});
    publishState({ status: "ready" });
    if (viewers.size > 0) await startCast();
    return browser;
}
async function ensureBrowser() {
    if (browser) return browser;
    if (engine && !starting) return openPage();
    if (!starting) starting = launch().catch((error) => { publishState({ status: "failed" }); throw error; }).finally(() => { starting = null; });
    return starting;
}
async function refreshTitle(link = browser) {
    if (!link) return;
    const answer = await link.call("Runtime.evaluate", { expression: "document.title", returnByValue: true });
    link.title = String((answer.result && answer.result.value) || "").slice(0, 512);
    publishState(link === browser ? { title: link.title } : {});
}
async function startCast() {
    if (!browser) return;
    await browser.call("Page.startScreencast", { format: "jpeg", quality: 60, maxWidth: VIEWPORT.width, maxHeight: VIEWPORT.height, everyNthFrame: 1 }).catch(() => {});
}
async function stopCast() {
    if (browser) await browser.call("Page.stopScreencast").catch(() => {});
}
async function evaluate(expression) {
    const answer = await browser.call("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    const thrown = answer.exceptionDetails;
    if (thrown) throw new Error("The page refused: " + String((thrown.exception && thrown.exception.description) || thrown.text || "script error").split("\\n")[0].slice(0, 300));
    return answer.result ? answer.result.value : undefined;
}
async function history(delta) {
    const answer = await browser.call("Page.getNavigationHistory");
    const entry = (answer.entries || [])[(answer.currentIndex || 0) + delta];
    if (entry) await browser.call("Page.navigateToHistoryEntry", { entryId: entry.id });
}
function browsable(raw) {
    const text = String(raw || "").trim();
    if (!text || text.length > 4096) return null;
    try {
        const url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(text) ? text : "https://" + text);
        return url.protocol === "http:" || url.protocol === "https:" ? url.toString() : null;
    } catch { return null; }
}
async function settle() { await new Promise((r) => setTimeout(r, 400)); }
async function clickAt(x, y) {
    publishState({ cursor: { x, y } });
    for (const type of ["mouseMoved", "mousePressed", "mouseReleased"])
        await browser.call("Input.dispatchMouseEvent", { type, x, y, button: type === "mouseMoved" ? "none" : "left", clickCount: 1 });
}
const KEYS = { Enter: 13, Tab: 9, Escape: 27, Backspace: 8, Delete: 46, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Home: 36, End: 35, PageUp: 33, PageDown: 34 };
async function press(key) {
    const printable = [...key].length === 1;
    if (!printable && !(key in KEYS)) throw new Error("Unknown key: " + key);
    const text = key === "Enter" ? "\\r" : printable ? key : undefined;
    const code = KEYS[key];
    await browser.call("Input.dispatchKeyEvent", { type: text ? "keyDown" : "rawKeyDown", key, ...(code ? { windowsVirtualKeyCode: code } : {}), ...(text ? { text } : {}) });
    await browser.call("Input.dispatchKeyEvent", { type: "keyUp", key, ...(code ? { windowsVirtualKeyCode: code } : {}) });
}
function centerOf(selector) {
    return "(() => { const el = document.querySelector(" + JSON.stringify(selector) + "); if (!el) return null;" +
        " el.scrollIntoView({ block: 'center', inline: 'center' }); const r = el.getBoundingClientRect();" +
        " return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()";
}

// Runs in the page: chooses an option by its value, its exact text, or text holding it.
function pickOption(selector, option) {
    return "(() => { const el = document.querySelector(" + JSON.stringify(selector) + "); const want = " + JSON.stringify(option) + ";" +
        " if (!el || el.tagName !== 'SELECT') return { problem: 'No <select> matches.' };" +
        " const all = [...el.options]; const text = (o) => (o.label || o.text).trim();" +
        " const found = all.find((o) => o.value === want) || all.find((o) => text(o) === want.trim()) || all.find((o) => text(o).toLowerCase().includes(want.trim().toLowerCase()));" +
        " if (!found || found.disabled) return { problem: 'No such option. There are: ' + all.slice(0, 50).map(text).join(', ') };" +
        " if (!el.multiple) el.selectedIndex = found.index; else found.selected = true;" +
        " el.dispatchEvent(new Event('input', { bubbles: true, composed: true })); el.dispatchEvent(new Event('change', { bubbles: true }));" +
        " return { chosen: text(found) }; })()";
}
async function waitFor({ text, selector, seconds }) {
    const until = Date.now() + Math.min(25, Math.max(0.1, seconds || 10)) * 1000;
    if (!text && !selector) { await new Promise((r) => setTimeout(r, until - Date.now())); return true; }
    const there = "(() => " + (selector ? "Boolean(document.querySelector(" + JSON.stringify(selector) + "))" : "true") + " && " +
        (text ? "(document.body ? document.body.innerText : '').includes(" + JSON.stringify(text) + ")" : "true") + ")()";
    while (Date.now() < until) {
        // A page on its way to another answers nothing for a moment.
        if (await evaluate(there).catch(() => false)) return true;
        await new Promise((r) => setTimeout(r, 250));
    }
    return false;
}

// ---------------------------------------------------------------- tools
function check(name, args) {
    const spec = TOOLS.find((t) => t.name === name);
    if (!spec) return "Unknown tool: " + name;
    if (!args || typeof args !== "object" || Array.isArray(args)) return "Arguments must be an object.";
    for (const key of Object.keys(args)) if (!(key in spec.inputSchema.properties)) return "Unknown argument: " + key;
    for (const key of spec.inputSchema.required) if (args[key] === undefined) return "Missing argument: " + key;
    for (const [key, value] of Object.entries(args)) {
        if (value !== undefined && typeof value !== spec.inputSchema.properties[key].type) return key + " must be a " + spec.inputSchema.properties[key].type + ".";
        if (typeof value === "number" && !Number.isFinite(value)) return key + " must be a finite number.";
        if (typeof value === "string" && value.length > 16384) return key + " is too long.";
    }
    return null;
}
async function callTool(name, args) {
    const refusal = check(name, args);
    if (refusal) return { text: refusal, error: true };
    driving++;
    publishState({});
    try {
        await ensureBrowser();
        switch (name) {
            case "browser_navigate": {
                const url = browsable(args.url);
                if (!url) return { text: "Only http and https addresses can be opened.", error: true };
                const answer = await browser.call("Page.navigate", { url });
                if (answer.errorText) return { text: "The page did not open: " + answer.errorText, error: true };
                await settle();
                await refreshTitle().catch(() => {});
                return { text: "Opened " + state.url + (state.title ? " (" + state.title + ")" : "") };
            }
            case "browser_click": {
                let point = null;
                if (args.selector) point = await evaluate(centerOf(args.selector));
                else if (typeof args.x === "number" && typeof args.y === "number") point = { x: args.x, y: args.y };
                if (!point) return { text: args.selector ? "No element matches " + args.selector : "Give a selector, or both x and y.", error: true };
                await clickAt(Math.round(point.x), Math.round(point.y));
                await settle();
                return { text: "Clicked at " + Math.round(point.x) + "," + Math.round(point.y) + "." };
            }
            case "browser_type": {
                if (args.selector) {
                    const point = await evaluate(centerOf(args.selector));
                    if (!point) return { text: "No element matches " + args.selector, error: true };
                    await clickAt(Math.round(point.x), Math.round(point.y));
                }
                await browser.call("Input.insertText", { text: args.text });
                if (args.submit) await press("Enter");
                await settle();
                return { text: "Typed " + [...args.text].length + " characters" + (args.submit ? " and pressed Enter." : ".") };
            }
            case "browser_hover": {
                const point = await evaluate(centerOf(args.selector));
                if (!point) return { text: "No element matches " + args.selector, error: true };
                publishState({ cursor: point });
                await browser.call("Input.dispatchMouseEvent", { type: "mouseMoved", x: Math.round(point.x), y: Math.round(point.y), button: "none" });
                await settle();
                return { text: "The pointer is over " + args.selector + "." };
            }
            case "browser_select": {
                const outcome = await evaluate(pickOption(args.selector, args.option));
                await settle();
                return outcome.problem ? { text: NOTICE + "\\n\\n" + outcome.problem, error: true } : { text: "Chose " + JSON.stringify(outcome.chosen) + "." };
            }
            case "browser_upload": {
                const file = resolvePath(args.path);
                try { if (!statSync(file).isFile()) throw new Error(); } catch { return { text: "There is no file at " + file, error: true }; }
                const node = await browser.call("Runtime.evaluate", { expression: "document.querySelector(" + JSON.stringify(args.selector) + ")" });
                if (!node.result || !node.result.objectId) return { text: "No element matches " + args.selector, error: true };
                await browser.call("DOM.setFileInputFiles", { files: [file], objectId: node.result.objectId });
                await settle();
                return { text: "Put " + basename(file) + " in " + args.selector + "." };
            }
            case "browser_wait":
                return (await waitFor(args)) ? { text: args.text || args.selector ? "It is there." : "Waited." } : { text: "It did not appear in time.", error: true };
            case "browser_dialog":
                nextDialog = { accept: args.accept, text: args.text || "" };
                return { text: "The next dialog is answered with " + (args.accept ? "OK." : "Cancel.") };
            case "browser_tabs": {
                if (!["list", "new", "select", "close"].includes(args.action)) return { text: "action is list, new, select or close.", error: true };
                if (args.action === "new") {
                    const url = args.url ? browsable(args.url) : "";
                    if (url === null) return { text: "Only http and https addresses can be opened.", error: true };
                    await openPage(url);
                    await settle();
                } else if (args.action !== "list") {
                    if (!pages.has(args.id)) return { text: "No tab has that id.", error: true };
                    await tab(args.action, args.id);
                }
                const open = [...pages.values()].map((p) => (p === browser ? "* " : "- ") + p.id + " " + p.url + " " + JSON.stringify(p.title));
                return { text: NOTICE + "\\n\\n" + open.join("\\n") };
            }
            case "browser_evaluate": {
                const value = await evaluate(args.expression);
                return { text: NOTICE + "\\n\\n" + (value === undefined ? "undefined" : JSON.stringify(value)).slice(0, READ_MAX) };
            }
            case "browser_press":
                await press(args.key);
                await settle();
                return { text: "Pressed " + args.key + "." };
            case "browser_scroll":
                await browser.call("Input.dispatchMouseEvent", { type: "mouseWheel", x: VIEWPORT.width / 2, y: VIEWPORT.height / 2, deltaX: 0, deltaY: Math.max(-10000, Math.min(10000, args.deltaY)) });
                await settle();
                return { text: "Scrolled." };
            case "browser_back":
                await history(-1);
                await settle();
                return { text: "Went back to " + state.url };
            case "browser_console":
            case "browser_network": {
                const lines = name === "browser_console"
                    ? logs.console.map((e) => e.level + ": " + e.text)
                    : logs.network.map((e) => e.method + " " + (e.failed || e.status || "pending") + " " + e.url);
                return { text: NOTICE + "\\n\\n" + (lines.join("\\n").slice(-READ_MAX) || "Nothing yet.") };
            }
            case "browser_screenshot": {
                if (args.full) return { image: await wholePage("jpeg") };
                const shot = await browser.call("Page.captureScreenshot", { format: "jpeg", quality: 70 });
                return { image: String(shot.data || "") };
            }
            case "browser_read": {
                const expression = "(() => { const root = " + (args.selector ? "document.querySelector(" + JSON.stringify(args.selector) + ")" : "document.body") + ";" +
                    " if (!root) return null; const links = [...root.querySelectorAll('a[href]')].slice(0, 100)" +
                    ".map((a) => ({ text: (a.innerText || '').trim().slice(0, 200), href: a.href }));" +
                    " return { url: location.href, title: document.title, text: (root.innerText || '').slice(0, " + READ_MAX + "), links }; })()";
                const page = await evaluate(expression);
                if (!page) return { text: "No element matches " + args.selector, error: true };
                const links = page.links.map((l) => "- " + (l.text || "(no text)") + " -> " + l.href).join("\\n");
                return { text: NOTICE + "\\n\\n<page url=" + JSON.stringify(page.url) + " title=" + JSON.stringify(page.title) + ">\\n" + page.text + (links ? "\\n\\nLinks:\\n" + links : "") + "\\n</page>" };
            }
        }
        return { text: "Unknown tool: " + name, error: true };
    } catch (error) {
        return { text: String((error && error.message) || error), error: true };
    } finally {
        driving--;
        publishState({});
    }
}

// ---------------------------------------------------------------- MCP (stdio)
function send(message) {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\\n");
}
async function handle(request) {
    const { id, method, params } = request;
    if (method === "initialize") {
        const asked = params && params.protocolVersion;
        return send({ id, result: {
            protocolVersion: KNOWN.includes(asked) ? asked : ${JSON.stringify(PROTOCOL_VERSION)},
            capabilities: { tools: {} },
            serverInfo: { name: ${JSON.stringify(protocol.BROWSER_SERVER_NAME)}, version: "1.0.0" }
        } });
    }
    if (method === "ping") return send({ id, result: {} });
    if (method === "tools/list") return send({ id, result: { tools: TOOLS } });
    if (method === "tools/call") {
        const outcome = await callTool(params && params.name, (params && params.arguments) || {});
        const content = outcome.image ? [{ type: "image", data: outcome.image, mimeType: "image/jpeg" }] : [{ type: "text", text: outcome.text }];
        return send({ id, result: { content, isError: Boolean(outcome.error) } });
    }
    if (id !== undefined) send({ id, error: { code: -32601, message: "Method not found" } });
}
createInterface({ input: process.stdin }).on("line", (line) => {
    if (!line.trim()) return;
    let request;
    try { request = JSON.parse(line); } catch { return send({ id: null, error: { code: -32700, message: "Parse error" } }); }
    handle(request).catch(() => { if (request.id !== undefined) send({ id: request.id, error: { code: -32603, message: "Internal error" } }); });
});
// The agent's client ending is the end of this server, and of its browser.
process.stdin.on("close", () => {
    if (engine) engine.child.kill("SIGKILL");
    process.exit(0);
});

// ---------------------------------------------------------------- stream (HTTP)
function authorized(req) {
    if (!KEY) return false;
    const given = Buffer.from(String(req.headers.authorization || ""), "utf8");
    const expected = Buffer.from("Bearer " + KEY, "utf8");
    return given.length === expected.length && timingSafeEqual(given, expected);
}
function answer(res, status, body) {
    res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify(body));
}
// Runs in the page: where a point of the screen is, so it can be named to the agent.
function describePoint(x, y) {
    return "(() => { let el = document.elementFromPoint(" + Number(x) + "," + Number(y) + "); if (!el) return null;" +
        " const tag = el.tagName.toLowerCase(); const r = el.getBoundingClientRect(); const path = [];" +
        " for (let n = el; n && n.nodeType === 1 && path.length < 5; n = n.parentElement) {" +
        " if (n.id) { path.unshift('#' + CSS.escape(n.id)); break; }" +
        " const same = n.parentElement ? [...n.parentElement.children].filter((c) => c.tagName === n.tagName) : [n];" +
        " path.unshift(n.tagName.toLowerCase() + (same.length > 1 ? ':nth-of-type(' + (same.indexOf(n) + 1) + ')' : '')); }" +
        " return { tag, selector: path.join(' > '), html: el.outerHTML.slice(0, 3000), url: location.href.slice(0, 4096)," +
        " box: { x: r.left, y: r.top, width: r.width, height: r.height }, source: null }; })()";
}
function findInPage(text, back) {
    return "(() => { const q = " + JSON.stringify(String(text)) + ".slice(0, 200);" +
        " const h = (document.body ? document.body.innerText : '').toLowerCase(); let count = 0;" +
        " for (let at = h.indexOf(q.toLowerCase()); q && at !== -1 && count < 1000; at = h.indexOf(q.toLowerCase(), at + q.length)) count++;" +
        " return { count, found: Boolean(q) && window.find(q, false, " + Boolean(back) + ", true) }; })()";
}
// Runs in the page: the <select> at a point of it, or the focused one. Its list
// is a window of its own the screencast never paints, so the person is given the
// choices instead. Looks through open shadow roots and frames of the same
// origin; another origin's frame cannot be read and keeps the browser's own.
function selectThere(x, y) {
    return "(() => { let el = null, left = 0, top = 0; const at = " + (x === null ? "null" : "[" + Number(x) + "," + Number(y) + "]") + ";" +
        " if (at) { let px = at[0], py = at[1]; el = document.elementFromPoint(px, py);" +
        " for (let i = 0; el && i < 20; i++) {" +
        " if (el.shadowRoot) { const inner = el.shadowRoot.elementFromPoint(px, py); if (inner && inner !== el) { el = inner; continue; } }" +
        " if (el.tagName === 'IFRAME' && el.contentDocument) { const r = el.getBoundingClientRect(); const dx = r.left + el.clientLeft, dy = r.top + el.clientTop;" +
        " px -= dx; py -= dy; left += dx; top += dy; el = el.contentDocument.elementFromPoint(px, py); continue; }" +
        " break; } if (el && el.closest) el = el.closest('select'); }" +
        " else { el = document.activeElement; for (let i = 0; el && i < 20; i++) {" +
        " if (el.shadowRoot && el.shadowRoot.activeElement) { el = el.shadowRoot.activeElement; continue; }" +
        " if (el.tagName === 'IFRAME' && el.contentDocument) { const r = el.getBoundingClientRect(); left += r.left + el.clientLeft; top += r.top + el.clientTop; el = el.contentDocument.activeElement; continue; }" +
        " break; } }" +
        " if (!el || el.tagName !== 'SELECT' || el.disabled || el.multiple || el.size > 1) return null;" +
        " el.focus(); window.__polarisSelect = el; const r = el.getBoundingClientRect();" +
        " const cut = (v) => String(v || '').trim().slice(0, ${protocol.CHOICE_TEXT_MAX});" +
        " const options = [...el.options].filter((o) => !o.hidden).slice(0, ${protocol.CHOICES_MAX}).map((o) => {" +
        " const g = o.parentElement && o.parentElement.tagName === 'OPTGROUP' ? o.parentElement : null;" +
        " return { index: o.index, label: cut(o.label || o.text), group: g ? cut(g.label) : '', disabled: Boolean(o.disabled || (g && g.disabled)) }; });" +
        " return { options, selected: el.selectedIndex, box: { x: r.left + left, y: r.top + top, width: r.width, height: r.height } }; })()";
}
function chooseThere(index) {
    return "(() => { const el = window.__polarisSelect; window.__polarisSelect = null; const i = " + Number(index) + ";" +
        " if (!el || !el.isConnected || i < 0 || !el.options[i] || el.options[i].disabled || i === el.selectedIndex) return false;" +
        " el.selectedIndex = i; el.dispatchEvent(new Event('input', { bubbles: true, composed: true }));" +
        " el.dispatchEvent(new Event('change', { bubbles: true })); return true; })()";
}
// A press that opened a list here has its release kept from the page as well.
let heldPointer = false;
// Whether this input opened a list here instead of going to the page.
async function opensList(method, params) {
    const mouse = method === "Input.dispatchMouseEvent";
    if (mouse && params.type === "mouseReleased" && heldPointer) { heldPointer = false; return true; }
    const press = mouse && params.type === "mousePressed" && params.button === "left";
    const key = method === "Input.dispatchKeyEvent" && params.type !== "keyUp" &&
        (params.key === "Enter" || params.key === " " || params.key === "F4" || (params.key === "ArrowDown" && (params.modifiers & 1)));
    // Scrolling moves the field from under its list.
    if (mouse && params.type === "mouseWheel" && state.select) publishState({ select: null });
    if (!press && !key) return false;
    // A page that refuses scripts keeps the input as it was.
    const found = await evaluate(press ? selectThere(params.x, params.y) : selectThere(null, null)).catch(() => null);
    if (press) heldPointer = Boolean(found);
    if (found) publishState({ select: found });
    else if (press && state.select) publishState({ select: null });
    return Boolean(found);
}
async function relay(commands) {
    let result = null;
    for (const command of commands) {
        const params = command.params;
        if (await opensList(command.method, params)) continue;
        if (command.method === "Polaris.choose") {
            publishState({ select: null });
            await evaluate(chooseThere(params.index));
        }
        else if (command.method === "Polaris.history") await history(params.delta < 0 ? -1 : 1);
        else if (command.method === "Polaris.tab") await tab(params.action, params.id);
        else if (command.method === "Polaris.dialog") await closeDialog(Boolean(params.accept), String(params.text || ""), String(params.user || ""));
        else if (command.method === "Polaris.find") result = await evaluate(findInPage(params.text, params.back));
        else if (command.method === "Polaris.pick") result = await evaluate(describePoint(params.x, params.y));
        else if (command.method === "Polaris.userAgent") {
            phone = params.device === "phone";
            for (const page of pages.values()) await identify(page);
            await browser.call("Page.reload");
        } else if (command.method === "Polaris.keep") result = await keepPage(params.what);
        else if (command.method === "Polaris.copy") result = await evaluate(SELECTED);
        else if (command.method === "Polaris.scheme") {
            scheme = ["light", "dark"].includes(params.scheme) ? params.scheme : "";
            for (const page of pages.values()) await color(page);
        } else await browser.call(command.method, params);
    }
    return result;
}
async function takeFiles(files, at) {
    const dir = await mkdtemp(join(tmpdir(), "polaris-browser-upload-"));
    const paths = [];
    for (const [index, file] of files.entries()) {
        // A folder each, so two files of one name both keep it.
        const folder = join(dir, String(index));
        await mkdir(folder);
        const path = join(folder, basename(String(file.name)).replace(/^\\.+$/, "file") || "file");
        await writeFile(path, Buffer.from(String(file.data), "base64"));
        paths.push(path);
    }
    if (at) {
        const data = { items: [], files: paths, dragOperationsMask: 1 };
        for (const type of ["dragEnter", "dragOver", "drop"])
            await browser.call("Input.dispatchDragEvent", { type, x: Number(at.x) || 0, y: Number(at.y) || 0, data });
        return;
    }
    await browser.call("DOM.setFileInputFiles", { files: paths, backendNodeId: chooserNode });
    chooserNode = 0;
    publishState({ chooser: null });
}
function readBody(req, res, limit, then) {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
        size += chunk.length;
        if (size > limit) { req.destroy(); return; }
        chunks.push(chunk);
    });
    req.on("end", () => {
        let parsed;
        try { parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { return answer(res, 400, { error: "invalid" }); }
        then(parsed || {});
    });
}
createServer((req, res) => {
    if (!authorized(req)) return answer(res, 401, { error: "unauthorized" });
    if (req.method === "GET" && req.url === "/stream") {
        res.writeHead(200, { "content-type": "application/octet-stream", "cache-control": "no-store" });
        const viewer = { res, busy: false, pending: false };
        res.on("drain", () => {
            viewer.busy = false;
            if (viewer.pending && lastFrame) { viewer.pending = false; viewer.busy = !res.write(lastFrame); }
        });
        const first = viewers.size === 0;
        viewers.add(viewer);
        res.write(statePacket());
        if (lastFrame) viewer.busy = !res.write(lastFrame);
        if (first) startCast();
        req.on("close", () => {
            viewers.delete(viewer);
            if (viewers.size === 0) stopCast();
        });
        return;
    }
    if (req.method === "POST" && req.url === "/input") {
        return readBody(req, res, 65536, async ({ commands }) => {
            if (!Array.isArray(commands) || commands.length === 0 || commands.length > 8) return answer(res, 400, { error: "invalid" });
            for (const c of commands)
                if (!c || !METHODS.has(c.method) || !c.params || typeof c.params !== "object" || Array.isArray(c.params)) return answer(res, 400, { error: "invalid" });
            if (!browser) return answer(res, 409, { error: "no-browser" });
            // A dialog holds the agent's own call too, so it is answered at any time.
            if (driving > 0 && !commands.every((c) => c.method === "Polaris.dialog")) return answer(res, 409, { error: "agent-driving" });
            try { answer(res, 200, { ok: true, result: await relay(commands) }); }
            catch { answer(res, 502, { error: "browser" }); }
        });
    }
    if (req.method === "POST" && req.url === "/upload") {
        return readBody(req, res, ${Math.ceil((protocol.UPLOAD_MAX_BYTES * 4) / 3) + 65536}, async ({ files, at }) => {
            if (!Array.isArray(files) || files.length === 0 || files.length > ${protocol.UPLOAD_MAX_FILES}) return answer(res, 400, { error: "invalid" });
            if (!browser || (!chooserNode && !at)) return answer(res, 409, { error: "no-browser" });
            if (driving > 0) return answer(res, 409, { error: "agent-driving" });
            try { await takeFiles(files, at); answer(res, 200, { ok: true }); }
            catch { answer(res, 502, { error: "browser" }); }
        });
    }
    if (req.method === "GET" && req.url === "/log") return answer(res, 200, logs);
    if (req.method === "GET" && req.url.startsWith("/download?id=")) {
        // Only one this server recorded: the id is never used as a path otherwise.
        const entry = state.downloads.find((d) => d.id === req.url.slice("/download?id=".length) && d.status === "completed");
        let size = 0;
        try { size = entry ? statSync(join(downloadDir, entry.id)).size : 0; } catch { return answer(res, 404, { error: "not-found" }); }
        if (!entry) return answer(res, 404, { error: "not-found" });
        res.writeHead(200, { "content-type": "application/octet-stream", "content-length": size, "x-file-name": encodeURIComponent(entry.name) });
        createReadStream(join(downloadDir, entry.id)).on("error", () => res.destroy()).pipe(res);
        return;
    }
    answer(res, 404, { error: "not-found" });
}).on("error", () => {}).listen(PORT, "0.0.0.0");
`;
}
