/**
 * What a delivered app's bundle may add to the host's surfaces that are still
 * code rather than a declared field (docs/addons-delivery.md): Overview cards,
 * Stream Deck actions, automation nodes with their own settings, backup
 * sources, favorites and record search. Its manifest names each one
 * (`provides`); the host drops whatever its bundle adds without being named, so
 * a catalogue entry says up front everything it brings.
 *
 * Only apps the published catalogue delivers are registered here. An app built
 * into this image has no entry and keeps everything its code adds.
 */

export interface AppProvides {
    /** Overview card kinds. */
    readonly overviewCards: readonly string[];
    /** Stream Deck action ids. */
    readonly deckActions: readonly string[];
    /** Automation node types with their own settings screen. */
    readonly automationNodes: readonly string[];
    /** Resource kinds it backs up in the whole-Polaris export. */
    readonly backupSources: readonly string[];
    /** Whether it lists what a person pinned inside it. */
    readonly favorites: boolean;
    /** Whether search's `/records` asks it. */
    readonly searchRecords: boolean;
}

export type AppProvidedList = "overviewCards" | "deckActions" | "automationNodes" | "backupSources";
export type AppProvidedFlag = "favorites" | "searchRecords";

const registry = ((globalThis as Record<symbol, unknown>)[Symbol.for("polaris.app-provides")] ??= new Map()) as Map<
    string,
    AppProvides
>;

/** Register (or replace) what a delivered app declares it provides. */
export function registerAppProvides(app: string, provides: AppProvides): void {
    registry.set(app, provides);
}

/** Forget every app except those of `keep`. */
export function retainAppProvides(keep: Iterable<string>): void {
    const kept = new Set(keep);
    for (const app of registry.keys()) if (!kept.has(app)) registry.delete(app);
}

/** What an app declared, or undefined for an app built into this image. */
export function appProvides(app: string): AppProvides | undefined {
    return registry.get(app);
}

/** Whether an app's bundle may add this one: always for a built-in app, else only when its manifest names it. */
export function appMayProvide(app: string, surface: AppProvidedList, key: string): boolean;
export function appMayProvide(app: string, surface: AppProvidedFlag): boolean;
export function appMayProvide(app: string, surface: AppProvidedList | AppProvidedFlag, key?: string): boolean {
    const declared = registry.get(app);
    if (!declared) return true;
    const value = declared[surface];
    return typeof value === "boolean" ? value : value.includes(key ?? "");
}
