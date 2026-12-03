/**
 * How the automation screens word and draw the nodes an app's extension runs
 * (`AppExtension.automationNodes`): each node's kind, icon, label and hint, the
 * run errors those nodes store, and the things of the app an automation it made
 * acts on. Declared in the app's manifest (`automationNodes`,
 * `automationRunErrors`, `automationOriginRefs`) and registered when the
 * manifest is read, so core names no app to draw them.
 *
 * Registered for every app the catalog lists, installed or not: an automation
 * that uses an app's node still reads in words while the app is away, and the
 * editor shows the node as unavailable rather than dropping it.
 *
 * Client-safe: plain data, no server import.
 */

export const APP_NODE_KINDS = ["trigger", "condition", "action"] as const;
export type AppNodeKind = (typeof APP_NODE_KINDS)[number];

export interface AppNodeDefinition {
    /** `<app id>.<kind>.<name>`, the type stored in graphs. */
    readonly type: string;
    readonly kind: AppNodeKind;
    /** A lucide icon's name from the dashboard's manifest icon vocabulary. */
    readonly icon?: string;
    readonly label: string;
    readonly hint?: string;
    /** Its output is an automation notice's report, drawn like Polaris's own Notify. */
    readonly notice?: boolean;
}

/** What an app's manifest says about its extension nodes, in one language. */
export interface AppNodeWords {
    readonly nodes: readonly AppNodeDefinition[];
    /** A stored run error code its nodes leave, in words. */
    readonly runErrors: Readonly<Record<string, string>>;
    /** What an automation it made acts on (`originRef`), in words. */
    readonly originRefs: Readonly<Record<string, string>>;
}

export interface RegisteredAppNode extends AppNodeDefinition {
    readonly app: string;
    readonly appName: string;
}

interface Registered {
    readonly appName: string;
    readonly nodes: readonly RegisteredAppNode[];
    readonly runErrors: Readonly<Record<string, string>>;
    readonly originRefs: Readonly<Record<string, string>>;
}

const registry = ((globalThis as Record<symbol, unknown>)[Symbol.for("polaris.automation.app-nodes")] ??=
    new Map()) as Map<string, Registered>;

const NAME = /^[a-z][a-zA-Z0-9-]{0,47}$/;
const CODE = /^[a-z][a-zA-Z0-9]{0,47}$/;
const ICON = /^[A-Z][A-Za-z0-9]{1,47}$/;
const MAX_NODES = 32;
const MAX_WORDS = 32;

/** Whether `node` is the app's own and its type says the kind it declares. */
function ownNode(app: string, node: AppNodeDefinition): boolean {
    const prefix = `${app}.${node.kind}.`;
    return (
        APP_NODE_KINDS.includes(node.kind) &&
        node.type.startsWith(prefix) &&
        NAME.test(node.type.slice(prefix.length)) &&
        node.label.trim().length > 0 &&
        (node.icon === undefined || ICON.test(node.icon))
    );
}

function wordsOf(words: Readonly<Record<string, string>>, key: RegExp): Record<string, string> {
    return Object.fromEntries(
        Object.entries(words)
            .filter(([code, text]) => key.test(code) && text.trim().length > 0)
            .slice(0, MAX_WORDS)
    );
}

/**
 * Register (or replace) what an app declares. A node outside the app's id, or
 * whose type does not say its kind, is left out; so is a second one of a type.
 */
export function registerAppNodes(app: string, appName: string, words: AppNodeWords): void {
    const seen = new Set<string>();
    const nodes: RegisteredAppNode[] = [];
    for (const node of words.nodes.slice(0, MAX_NODES)) {
        if (!ownNode(app, node) || seen.has(node.type)) continue;
        seen.add(node.type);
        nodes.push({ ...node, app, appName });
    }
    registry.set(app, {
        appName,
        nodes,
        runErrors: wordsOf(words.runErrors, CODE),
        originRefs: wordsOf(words.originRefs, NAME)
    });
}

/** Forget every app's declarations except those of `keep`. */
export function retainAppNodes(keep: Iterable<string>): void {
    const kept = new Set(keep);
    for (const app of registry.keys()) if (!kept.has(app)) registry.delete(app);
}

/** One node by its type, or null for a type no listed manifest declares. */
export function appNode(type: string): RegisteredAppNode | null {
    const app = type.slice(0, type.indexOf("."));
    return registry.get(app)?.nodes.find((node) => node.type === type) ?? null;
}

/** Every declared node of the apps in `apps`, in each manifest's order. */
export function appNodesOf(apps: readonly string[]): RegisteredAppNode[] {
    return apps.flatMap((app) => registry.get(app)?.nodes ?? []);
}

/** A run error code an app's nodes store, in words; null for one no manifest declares. */
export function appRunError(code: string): string | null {
    for (const entry of registry.values()) if (Object.hasOwn(entry.runErrors, code)) return entry.runErrors[code]!;
    return null;
}

/** What an automation an app made acts on, in words; null when the manifest does not say. */
export function appOriginRef(app: string, ref: string | null | undefined): string | null {
    const entry = registry.get(app);
    return ref && entry && Object.hasOwn(entry.originRefs, ref) ? entry.originRefs[ref]! : null;
}

/** An app's name in the language its declarations were registered in; null for an app that declared none. */
export function appNodesAppName(app: string): string | null {
    return registry.get(app)?.appName ?? null;
}
