/**
 * What the dashboard offers installable apps, checked where a mistake is silent.
 *
 * A server service is loaded on first use, which turns whatever it returns into a
 * promise. For a function that already returned one, nothing changes. For one
 * that did not, an app that used to write `${safeName(id)}` now writes
 * `[object Promise]` into a path, and nothing in the type system objects to a
 * promise inside a template string. So every service offered that way has to be
 * one that is already asynchronous in its own module.
 *
 * The client half is imported by the layout of every authenticated page, so what
 * it imports is in the chunk a reader who never opens an app downloads anyway.
 * A piece that carries a graph of its own is therefore loaded when it is first
 * drawn, and one that is not has to say why.
 */

import { describe, expect, it } from "vitest";
import { dirname, join, resolve } from "node:path";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";

const SRC = resolve(__dirname, "../../src");
/** The host as the formatter wrote it, with any `later(...)` it wrapped put back
 *  on one line - the checks below read the file a line at a time, and a service
 *  whose name made the line too long must not drop out of them. */
const HOST = readFileSync(join(SRC, "lib/app-host/server.ts"), "utf8").replace(
    /later\(\s*(load\.\w+),\s*("\w+")\s*\)/g,
    "later($1, $2)"
).replace(/once\(\s*(\(\) => import\("[^"]+"\))\s*\)/g, "once($1)");

/** Each area loaded on first use, and the module it loads. */
const loads = new Map(
    [...HOST.matchAll(/^\s{4}(\w+): once\(\(\) => import\("@\/([^"]+)"\)\),?$/gm)].map((match) => [
        match[1] ?? "",
        match[2] ?? ""
    ])
);

/** Every service offered from one of those areas. */
const lazy = [...HOST.matchAll(/^\s{8}(\w+): later\(load\.(\w+), "(\w+)"\),?$/gm)].map((match) => ({
    name: match[3] ?? "",
    area: match[2] ?? ""
}));

/** Every service the host offers at all, however it is provided. */
const offered = (() => {
    const body =
        /^export const serverHost = \{$([\s\S]*?)^\}(?: satisfies [^;]+)?;$/m.exec(HOST)?.[1] ?? "";
    const found: { area: string; name: string; from: string }[] = [];
    let area = "";
    for (const line of body.split("\n")) {
        const opens = /^\s{4}(\w+): \{$/.exec(line);
        if (opens) area = opens[1] ?? "";
        // `name: value`, or the shorthand `name` for a binding imported whole.
        const entry = /^\s{8}(\w+)(?:: (.+?))?,?$/.exec(line);
        if (entry) found.push({ area, name: entry[1] ?? "", from: entry[2] ?? entry[1] ?? "" });
    }
    return found;
})();

/**
 * Offered as it is rather than loaded on first use, and why that is allowed.
 *
 * `appsCatalog` is a list and a lookup into it - code, no database, no session,
 * nothing a test replaces - and an app filters it synchronously, which a promise
 * cannot be. Everything else loads on first use.
 */
const EAGER = [
    "appsCatalog.catalogApps",
    "appsCatalog.findApp",
    // The rest of the catalog's own vocabulary - what a setting accepts, how it
    // is spelled back, which ones are asked at install - read while a form is
    // being checked, synchronously, from the same list.
    "appsCatalog.envFormatHint",
    "appsCatalog.isAllowedEnvValue",
    "appsCatalog.isGameServerApp",
    "appsCatalog.normalizeEnvValue",
    "appsCatalog.promptedEnvVars",
    "appsCatalog.tunableEnvVars",
    "appsInstallDefaults.defaultInstallInput",
    // Arithmetic over values the app already has: what a port range means, what a reading of ports says, how a
    // backup selector is built, what an address is, how wide a chart window is,
    // what kind of image some bytes are. No database, no session, no network,
    // and each is called inside a synchronous render or a sort comparator.
    "appsInstallConfig.readInstallConfig",
    "appsPortAdvice.describeBlocksFor",
    "appsPortAdvice.describePorts",
    "appsPortAdvice.gameReachAdvice",
    "appsPortAdvice.gameStoppedAdvice",
    "appsPortBlock.describeBlock",
    "appsPortBlock.inBlock",
    "appsPortRegistry.portKey",
    "backupsSchemas.buildSelector",
    "deployService.hostPortForApp",
    "hostAddress.isLanAddress",
    "metricsShared.resolveRange",
    "mime.imageTypeOfBytes",
    // The staging helpers a backup source is written against, and the error it
    // throws to say it cannot be reached: a class, which a stand-in could not be.
    "backupsSourcesTypes.SourceUnavailableError",
    // The errors an app's automation node throws to fail or refuse a step: classes
    // the engine tells apart with instanceof, which a stand-in could not be.
    "automations.StepError",
    "automations.StepRefusal",
    "backupsSourcesTypes.shellQuote",
    "backupsSourcesTypes.stageDir",
    "backupsSourcesTypes.stagedFrom",
    "hostAddress.getHostLanIp",
    // What an app's MCP tools are written with: the refusal a model is shown,
    // a class like the one above, and the identity function that types a tool
    // against its own schema. Both are reached for once a tool module loads,
    // which is after the dashboard has provided them. A search provider is
    // typed by its identity function the same way.
    "mcp.McpRefusal",
    "mcp.defineTool",
    "mcp.defineSearch"
];

const CLIENT = readFileSync(join(SRC, "components/app-host/client.tsx"), "utf8");

/** Each piece loaded when it is first drawn rather than imported at the top -
 *  the formatter may break the line after the arrow, and a piece that brings
 *  its catalog along loads both with `Promise.all`. */
const drawnLater = new Set(
    [
        ...CLIENT.matchAll(
            /^const (\w+) = dynamic\(\s*\(\) =>\s*(?:Promise\.all\(\[\s*)?import\("[^"]+"/gm
        )
    ].map((match) => match[1] ?? "")
);

/** What the client host is given, one area to a line. */
const clientBody = (/^export const clientHost = \{$([\s\S]*?)^\};$/m.exec(CLIENT)?.[1] ?? "")
    // An area the formatter spread over several lines, put back on one.
    .replace(/^(\s{4}\w+: \{)\n([\s\S]*?)\n\s{4}\}/gm, (_, open: string, inner: string) =>
        `${open} ${inner.trim().split(/\s*\n\s*/).join(" ")} }`
    )
    .split("\n")
    .filter((line) => line.trim() !== "");

/** Every client piece the host offers, and the binding it is given. */
const pieces = (() => {
    const found: { area: string; name: string; from: string }[] = [];
    for (const line of clientBody) {
        const area = /^\s{4}(\w+): \{(.+)\},?$/.exec(line);
        if (!area) continue;
        for (const entry of (area[2] ?? "").split(",")) {
            const named = /^\s*(\w+)(?::\s*(\w+))?\s*$/.exec(entry);
            if (!named) continue;
            const name = named[1] ?? "";
            found.push({ area: area[1] ?? "", name, from: named[2] ?? name });
        }
    }
    return found;
})();

/**
 * Imported at the top rather than loaded when first drawn, and why that is
 * allowed.
 *
 * A hook, a helper and two marks the shell's own screens draw anyway: a chunk
 * apiece would cost a request to save nothing. Anything with a graph behind it
 * - a dialog, a player, a component whose module reaches a server action - is
 * drawn later.
 */
const EAGER_UI = [
    "brandIcons.TpLinkMark",
    "displayFormat.useDisplayFormat",
    "logos.IntegrationLogo",
    "runAction.runAction",
    // A hook: the shell's own security screens already load it, and its dialog
    // and server action only come in when a proof is asked for.
    "stepUp.useStepUpGate",
    // The same kind for Game servers: hooks and helpers the shell's own screens
    // already load, a button, a logo of a few paths, the specs a chart is handed
    // (the chart itself is drawn later), and the tabs a server page is cut into.
    "appAppsInstalledIdTabs.canOpenGameTab",
    "appAppsInstalledIdTabs.gameTabHref",
    "appAppsInstalledIdTabs.gameTabLabel",
    "appAppsInstalledIdTabs.isGameTab",
    "appAppsInstalledIdTabs.visibleGameTabs",
    "appAppsInstalledIdUseRuntimeLog.useRuntimeLog",
    "confirmDialog.useConfirm",
    "copyButton.CopyButton",
    // The picker asked for like a file input: a hook, so it cannot be drawn
    // later, and the dialog it renders is itself loaded with `dynamic`.
    "filePicker.useChooseFiles",
    "gameLogo.GameLogo",
    // Host API 1.6: the app bar's slot for a screen's chooser - a portal into a
    // div the shell already draws, with nothing behind it to load.
    "headerPortal.HeaderPortal",
    // The language a page is drawn in: a hook over a context the root layout
    // already provides.
    "i18nProvider.useLocale",
    // Which Polaris the page is drawn in, from the same context.
    "i18nProvider.useClient",
    // The address Polaris hands out: a hook over a context the app layout
    // already provides.
    "appUrl.useAppUrl",
    // Host API 1.22: whether this account may use Polar - a hook over a
    // context Polar's provider in the app layout already sets.
    "polar.usePolarAllowed",
    // How loud Polaris' sounds are: a number the frame's own chime and toasts
    // already read, so its module is in the shell's chunk anyway.
    "notificationSound.soundGain",
    // Whether the desktop app sounds for the account instead of this page: a
    // read of what the notification stream said, in a module the shell's own
    // message chime (`device-once`) already loads.
    "soundingClient.anotherClientSounds",
    "soundingClient.thisClientRings",
    // Telling the rail an app's favorites changed: a function in the module
    // the rail itself (in the shell) already loads.
    "appFavorites.refreshAppFavorites",
    // The kept-reading hooks and the merge under them: hooks cannot be drawn
    // later, and the shell's own screens load the module anyway.
    "liveRead.useKeptSnapshot",
    "liveRead.useLiveRead",
    // An app's action kept while Polaris cannot be reached: functions and a
    // hook over the device's own queue, no UI to draw later.
    "offline.attempt",
    "offline.discard",
    "offline.keep",
    "offline.retry",
    "offline.useKept",
    "metricsHistory.CONSUMPTION_METRICS",
    "metricsHistory.PLAYER_METRICS",
    "relativeTime.RelativeTime",
    "relativeTime.relativeTime",
    "sessionScope.useSessionScope",
    "sharedStream.subscribeSharedStream",
    "snapshotCache.dropSnapshots",
    "snapshotCache.readSnapshot",
    "snapshotCache.writeSnapshot",
    "structuralMerge.mergeUnchanged",
    "toolbarSwitch.ToolbarSwitch",
    // Not pieces at all but calls, each a wrapper that loads its server action
    // the first time it is made - which is the point the dynamic pieces make.
    "appAppsInstalledIdAccessActions.installAccessAction",
    "appAppsInstalledIdAccessActions.revokeInstallAccessAction",
    "appAppsInstalledIdAccessActions.shareInstallAction",
    "arcadeInvite.gameInviteAccess",
    "arcadeRooms.publicRoomCounts",
    "serverPicker.dropServerOptions"
];

function sourceOf(module: string): string {
    for (const candidate of [`${module}.ts`, `${module}.tsx`]) {
        const path = join(SRC, candidate);
        if (existsSync(path)) return readFileSync(path, "utf8");
    }
    throw new Error(`no module ${module}`);
}

describe("the services the dashboard offers apps", () => {
    it("are found at all, so this cannot pass by reading nothing", () => {
        expect(loads.size).toBeGreaterThan(5);
        expect(lazy.length).toBeGreaterThan(10);
        expect(offered.length).toBeGreaterThanOrEqual(lazy.length);
    });

    // Otherwise a service added any other way than `later(...)` is offered
    // without ever being read here, and the check below never sees it.
    it.each(offered)("$area $name is loaded on first use or named as an exception", (service) => {
        const lazily = /^later\(load\.\w+, "\w+"\)$/.test(service.from);
        const where = `${service.area}.${service.name}`;
        expect(lazily || EAGER.includes(where), where).toBe(true);
    });

    // An app may take a service at its top level before the dashboard has
    // provided any, and is handed a stand-in that calls through later. Only a
    // function can stand in like that, so a value offered here would reach such
    // an app as a function.
    it("offers nothing but functions", async () => {
        const { serverHost } = await import("@/lib/app-host/server");
        const values = Object.entries(serverHost).flatMap(([area, services]) =>
            Object.entries(services)
                .filter(([, service]) => typeof service !== "function")
                .map(([name]) => `${area}.${name}`)
        );
        expect(values).toEqual([]);
    });

    it("names no exception the host no longer offers", () => {
        const where = offered.map((service) => `${service.area}.${service.name}`);
        expect(EAGER.filter((name) => !where.includes(name))).toEqual([]);
    });

    it.each(lazy)("$area.$name is asynchronous where it is defined", ({ name, area }) => {
        const module = loads.get(area);
        expect(module, `area ${area} is not loaded anywhere`).toBeTruthy();
        const source = sourceOf(module as string);
        const asyncFunction = new RegExp(`^export\\s+async\\s+function\\s+${name}\\b`, "m");
        const returnsPromise = new RegExp(
            `^export\\s+function\\s+${name}\\b[\\s\\S]*?\\)\\s*:\\s*Promise<`,
            "m"
        );
        const asyncArrow = new RegExp(`^export\\s+const\\s+${name}\\s*=\\s*async\\b`, "m");
        // React's per-request `cache` around an async function is still one.
        const cachedAsync = new RegExp(
            `^export\\s+const\\s+${name}\\s*=\\s*cache\\(\\s*async\\b`,
            "m"
        );
        const declaration =
            new RegExp(`^export\\s+function\\s+${name}\\b[^{]*`, "m").exec(source)?.[0] ?? "";
        const ok =
            asyncFunction.test(source) ||
            asyncArrow.test(source) ||
            cachedAsync.test(source) ||
            (returnsPromise.test(source) && /\)\s*:\s*Promise</.test(declaration));
        // A synchronous service either moves to a package (as LOCAL_TARGET and the
        // zoom arithmetic did) or its callers await it and it is listed here.
        expect(ok || AWAITED.includes(name), `${area}.${name}`).toBe(true);
    });

    it.each(AWAITED)("%s is awaited wherever an app calls it", (name) => {
        const careless: string[] = [];
        for (const file of appFiles()) {
            const text = readFileSync(file, "utf8");
            // A call through its namespace (`await host.safeFetch.safeUrl(`) is
            // awaited as much as a destructured one, so the receiver is skipped.
            const call = new RegExp(`(\\w*\\s*)\\b(?:\\w+\\.)*${name}\\(`, "g");
            for (const match of text.matchAll(call)) {
                if (!/^(await|void)\s+$/.test(match[1] ?? ""))
                    careless.push(`${file}: ${match[0]}`);
                // What it used to be could not fail, so a call nobody waits for
                // was safe to leave alone. It is a promise now, and one nobody
                // has taken the rejection of is the whole process on its next
                // tick, long after the request that started it has answered.
                if (
                    /^void\s+$/.test(match[1] ?? "") &&
                    !caught(text, (match.index ?? 0) + match[0].length)
                )
                    careless.push(`${file}: void ${name}(...) with nothing to catch it`);
            }
        }
        expect(careless).toEqual([]);
    });
});

describe("the client pieces the dashboard offers apps", () => {
    it("are found at all, so this cannot pass by reading nothing", () => {
        expect(pieces.length).toBeGreaterThan(3);
        expect(drawnLater.size).toBeGreaterThan(0);
    });

    // A line this cannot read is a piece the checks below never see, which is
    // how an allow-list passes a file it has stopped understanding.
    it("leaves no line of the client host unread", () => {
        const areas = new Set(pieces.map((piece) => piece.area));
        expect(
            clientBody.filter((line) => !areas.has(/^\s{4}(\w+):/.exec(line)?.[1] ?? ""))
        ).toEqual([]);
    });

    it.each(pieces)("$area $name is drawn later or named as an exception", (piece) => {
        const where = `${piece.area}.${piece.name}`;
        expect(drawnLater.has(piece.from) || EAGER_UI.includes(where), where).toBe(true);
    });

    it("names no exception the client host no longer offers", () => {
        const where = pieces.map((piece) => `${piece.area}.${piece.name}`);
        expect(EAGER_UI.filter((name) => !where.includes(name))).toEqual([]);
    });

    // Otherwise the piece is in the shell's chunk anyway and the deferral above
    // buys nothing: `dynamic` splits what nothing else already pulled in.
    it.each([...drawnLater])("%s is not also imported here", (name) => {
        expect(new RegExp(`^import .*\\b${name}\\b.*from`, "m").test(CLIENT)).toBe(false);
    });
});

// The server host is provided in the Node process and nowhere else, so an app
// module that takes a service from it and also runs in the browser fails there
// with "called before the dashboard provided its services" - on the first
// keystroke, not at build time. Pure logic both halves need belongs in
// @polaris/core; what the browser needs from the dashboard, in the client host.
describe("an app's browser code", () => {
    it("never takes a service from the server host", () => {
        const files = appFiles();
        const text = new Map(files.map((file) => [file, readFileSync(file, "utf8")]));
        const directive = (file: string, kind: string) =>
            new RegExp(`^\\s*["']use ${kind}["']`).test(text.get(file) ?? "");
        const imports = (file: string): string[] =>
            [
                ...(text.get(file) ?? "").matchAll(
                    /^(?:import|export)\s+(?!type\b)(?:[^;]*?\s+from\s+)?["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)/gm
                )
            ]
                .map((match) => match[1] ?? match[2] ?? "")
                .filter((specifier) => specifier.startsWith("."))
                .flatMap((specifier) => {
                    const base = resolve(dirname(file), specifier);
                    const found = [`${base}.ts`, `${base}.tsx`, join(base, "index.ts"), join(base, "index.tsx")].find(
                        (candidate) => text.has(candidate)
                    );
                    return found ? [found] : [];
                });
        const clients = files.filter((file) => directive(file, "client"));
        const reached = new Map<string, string>();
        for (const client of clients) {
            const stack = [client];
            while (stack.length > 0) {
                const file = stack.pop() as string;
                // A server action reaches the browser as a reference, not as code.
                if (reached.has(file) || directive(file, "server")) continue;
                reached.set(file, client);
                stack.push(...imports(file));
            }
        }
        const serverHost = /^import\s+(?!type\b)[^;]*?from\s+["']@polaris\/app-host["']/m;
        const leaks = [...reached]
            .filter(([file]) => serverHost.test(text.get(file) ?? ""))
            .map(([file, client]) => `${file} (drawn by ${client})`);
        expect(clients.length).toBeGreaterThan(10);
        expect(leaks).toEqual([]);
    });
});

/** Synchronous in the dashboard, so asynchronous for an app: every call awaits it. */
const AWAITED = [
    "holdStorage",
    "installRef",
    "peekServerMetrics",
    "publishChatChange",
    "releaseStorage",
    "requestOrigin",
    "safeName",
    "safeUrl",
    "serviceRef",
    "subscribeMeetingEvents"
];

/** Where the arguments that open at `from` are closed. */
function past(text: string, from: number): number {
    let depth = 1;
    let at = from;
    while (at < text.length && depth > 0) {
        if (text[at] === "(") depth += 1;
        if (text[at] === ")") depth -= 1;
        at += 1;
    }
    return at;
}

/** Whether a `.catch` is anywhere in what is chained onto the call whose
 *  arguments open at `from` - straight after it, or past a `.then`. */
function caught(text: string, from: number): boolean {
    let at = past(text, from);
    for (;;) {
        const next = /^\s*\.(catch|then|finally)\(/.exec(text.slice(at));
        if (!next) return false;
        if (next[1] === "catch") return true;
        at = past(text, at + next[0].length);
    }
}

function appFiles(): string[] {
    const apps = resolve(__dirname, "../../..");
    const found: string[] = [];
    const walk = (directory: string): void => {
        for (const entry of readdirSync(directory)) {
            const full = join(directory, entry);
            if (statSync(full).isDirectory()) walk(full);
            else if (/\.(ts|tsx)$/.test(entry)) found.push(full);
        }
    };
    for (const app of readdirSync(apps)) {
        const src = join(apps, app, "src");
        if (app !== "web" && existsSync(join(apps, app, "package.json")) && existsSync(src))
            walk(src);
    }
    return found;
}
