/**
 * What an installed app's browser modules take from the dashboard.
 *
 * A bundle's browser half carries none of React, Next, zod or the @polaris
 * packages; it asks for each by name, and gets the copy this page is already
 * running, so an app's component shares the page's React tree, router and
 * design system. Its server actions are forwarded to `/api/app-bundles/action`.
 *
 * Loaded the first time an app component is drawn, so a page with no app on it
 * never downloads any of this.
 */

import * as zod from "zod";
import * as React from "react";
import * as ReactDOM from "react-dom";
import * as ui from "@polaris/ui";
import * as core from "@polaris/core";
import * as nextLink from "next/link";
import * as nextImage from "next/image";
import * as zoom from "@polaris/ui/zoom";
import * as useZoomPan from "@polaris/ui/use-zoom-pan";
import * as imageViewer from "@polaris/ui/image-viewer";
import * as automation from "@polaris/ui/automation";
import * as automationRules from "@polaris/ui/automation-rules";
import * as automationAdd from "@polaris/ui/automation-add";
import * as automationGraph from "@polaris/ui/automation-graph";
import * as automationBlocks from "@polaris/ui/automation-blocks";
import * as automationHistory from "@polaris/ui/automation-history";
import * as automationCanvas from "@polaris/ui/automation-canvas";
import * as automationClipboard from "@polaris/ui/automation-clipboard";
import * as clipboard from "@polaris/ui/clipboard";
import * as modelMarks from "@polaris/ui/account-downloads/model-marks";
import * as brandIcons from "@polaris/ui/account-downloads/brand-icons";
import * as serviceMarks from "@polaris/ui/account-downloads/service-marks";
import * as jsxRuntime from "react/jsx-runtime";
import * as nextNavigation from "next/navigation";
import * as hostClient from "@polaris/app-host/client";
import { fromWire, toWire } from "@/lib/app-bundles/wire";
import {
    probe,
    retryAddress,
    withRetry,
    reportPartFailure
} from "@/components/app-bundles/part-retry";
import * as receiptPrint from "@polaris/core/receipt-print";
import * as documentReader from "@polaris/core/document-reader";
import * as catalogSearch from "@polaris/core/catalog-search";
import * as moneyInput from "@polaris/core/money-input";
import * as instanceFallback from "@polaris/core/instance-fallback";
import * as supportProtocol from "@polaris/core/support-protocol";
import * as supportSession from "@polaris/chat-crypto/support-session";

type Router = { push: (href: string) => void; refresh: () => void };

const MODULES: Record<string, object> = {
    "@polaris/app-host/client": hostClient,
    "@polaris/core": core,
    // Remote desktops draws the helper's end of a support session with these.
    "@polaris/chat-crypto/support-session": supportSession,
    "@polaris/core/support-protocol": supportProtocol,
    "@polaris/core/catalog-search": catalogSearch,
    "@polaris/core/money-input": moneyInput,
    "@polaris/core/document-reader": documentReader,
    "@polaris/core/instance-fallback": instanceFallback,
    "@polaris/core/receipt-print": receiptPrint,
    "@polaris/ui": ui,
    "@polaris/ui/zoom": zoom,
    "@polaris/ui/use-zoom-pan": useZoomPan,
    // The picture viewer Chat and Drive open pictures in; Places opens an
    // event's picture in the same one.
    "@polaris/ui/image-viewer": imageViewer,
    // The automation editor Places draws its automations with, and the
    // dashboard draws Mail's filters with: one copy, the page's.
    "@polaris/ui/automation": automation,
    "@polaris/ui/automation-rules": automationRules,
    "@polaris/ui/automation-graph": automationGraph,
    "@polaris/ui/automation-blocks": automationBlocks,
    "@polaris/ui/automation-add": automationAdd,
    "@polaris/ui/automation-history": automationHistory,
    "@polaris/ui/automation-clipboard": automationClipboard,
    "@polaris/ui/automation-canvas": automationCanvas,
    // The page's own copy, so an app's refused copy opens the page's by-hand dialog.
    "@polaris/ui/clipboard": clipboard,
    "@polaris/ui/account-downloads/brand-icons": brandIcons,
    "@polaris/ui/account-downloads/model-marks": modelMarks,
    "@polaris/ui/account-downloads/service-marks": serviceMarks,
    "next/image": nextImage,
    "next/link": nextLink,
    "next/navigation": nextNavigation,
    react: React,
    // Already in every page: a library an app draws with (Calendar's grid)
    // portals and flushes through the dashboard's own copy.
    "react-dom": ReactDOM,
    "react/jsx-runtime": jsxRuntime,
    zod
};

/** The names an app's browser half may ask for. */
export const SHARED_CLIENT_MODULES: readonly string[] = Object.keys(MODULES);

let router: Router | null = null;

type Global = Record<symbol, unknown>;

function moduleFor(side: string, spec: string): object {
    if (side !== "client")
        throw new Error(`A server module of an app was loaded in the browser (${spec})`);
    const found = MODULES[spec];
    if (!found) throw new Error(`The dashboard does not provide ${spec} to apps`);
    return asCommonJs(found);
}

/**
 * A module of the page's, in the shape a bundle reads it: CommonJS, marked as
 * compiled from ES modules, with the real default export on `default`.
 *
 * The bundle asks for these through `require` (see the bundler's shared
 * plugin), and esbuild takes `default` from what it is handed only when that is
 * marked `__esModule`; otherwise the whole object becomes the default. An ES
 * namespace carries no such mark, so `import Image from "next/image"` got the
 * namespace - `{ default, getImageProps }` - and React refused it as a
 * component: "Appearance could not be shown", error 130, on every game server.
 *
 * A module with no default gets itself as one. And a CommonJS module that was
 * itself read as a namespace (Node does this) has its real default one level
 * down, which is taken rather than handed on as an object.
 *
 * The mark is not always read. An app's source is an ES module package, and
 * esbuild imports CommonJS into one the way Node does - `__toESM(mod, 1)` -
 * which makes the whole object the default whatever it says. So where the
 * default is a component, what is handed over is itself a component that draws
 * it, carrying the named exports: both readings of `import Link from
 * "next/link"` are then something React can draw. Without it the Game servers
 * list, which links every row, stopped with error 130.
 */
export function asCommonJs(found: object): object {
    if (!("default" in found)) return { ...found, default: found, __esModule: true };
    let value = (found as { default: unknown }).default;
    if (
        value !== null &&
        typeof value === "object" &&
        (value as { __esModule?: unknown }).__esModule === true &&
        "default" in value
    )
        value = (value as { default: unknown }).default;
    if (!isComponent(value)) return { ...found, default: value, __esModule: true };
    const component = value;
    function SharedDefault(props: Record<string, unknown>) {
        return React.createElement(component, props);
    }
    // Defined one by one: a function already owns `name` and `length`, read-only,
    // and a module exporting either must not make handing it over throw.
    const members: Record<string, unknown> = { ...found, default: component, __esModule: true };
    for (const [key, member] of Object.entries(members)) {
        if (Object.getOwnPropertyDescriptor(SharedDefault, key)?.configurable === false) continue;
        Object.defineProperty(SharedDefault, key, {
            value: member,
            enumerable: true,
            configurable: true,
            writable: true
        });
    }
    return SharedDefault;
}

/** Whether a value is something React draws: a function, or one of React's own
 *  wrappers (`forwardRef`, `memo`, `lazy`), which are objects carrying `$$typeof`. */
function isComponent(value: unknown): value is React.ElementType {
    if (typeof value === "function") return true;
    return value !== null && typeof value === "object" && "$$typeof" in value;
}

const GATEWAY_STATUSES = new Set([502, 503, 504]);

interface ActionAnswer {
    value?: unknown;
    revalidated?: boolean;
    redirect?: string;
    error?: string;
}

async function callAction(
    app: string,
    module: string,
    name: string,
    args: unknown[]
): Promise<unknown> {
    const response = await fetch("/api/app-bundles/action", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ app, module, name, args: toWire(args) })
    });
    const answer = (await response.json().catch(() => null)) as ActionAnswer | null;
    // A gateway answered for Polaris (it is down or restarting): said the way
    // Next says it of its own actions, so it reads as Polaris not answering.
    if (!answer && GATEWAY_STATUSES.has(response.status))
        throw new Error("An unexpected response was received from the server.");
    if (!response.ok || !answer)
        throw new Error(answer?.error ?? "The server could not do that. Try again.");
    if (answer.redirect) {
        router?.push(answer.redirect);
        // A redirect ends the action; nothing waiting on it should carry on.
        return new Promise(() => undefined);
    }
    if (answer.revalidated) router?.refresh();
    return fromWire(answer.value);
}

function install(): void {
    const global = globalThis as Global;
    global[Symbol.for("polaris.app-shared")] = moduleFor;
    global[Symbol.for("polaris.app-action")] = callAction;
}

const modules = new Map<string, Promise<Record<string, unknown>>>();

/** The addresses this page already asked the server to draw again, so a part
 *  whose build is gone asks once rather than in a loop. */
const refreshed = new Set<string>();

/** Import `src` itself, then a fresh address for it after each failure the
 *  network caused (`part-retry`). */
function importApp(src: string): Promise<Record<string, unknown>> {
    return withRetry(
        (attempt) =>
            import(/* webpackIgnore: true */ attempt === 0 ? src : retryAddress(src)) as Promise<
                Record<string, unknown>
            >
    );
}

/**
 * An app's browser module, imported once per page.
 *
 * A failed import is retried by itself (`withRetry`), and a failure that
 * outlasts the retries is reported with what the server answers for the
 * address. When that answer is 404 the page is older than the app - it names a
 * build two updates back - and the server is asked to draw it again, which
 * hands the part the address of the build installed now.
 */
export function loadAppModule(src: string, current: Router): Promise<Record<string, unknown>> {
    router = current;
    install();
    let module = modules.get(src);
    if (!module) {
        module = importApp(src).catch(async (error: unknown) => {
            modules.delete(src);
            const answer = await probe(src);
            reportPartFailure(src, error, answer);
            if (answer.startsWith("404 ") && !refreshed.has(src)) {
                refreshed.add(src);
                router?.refresh();
            }
            throw error;
        });
        modules.set(src, module);
    }
    return module;
}
