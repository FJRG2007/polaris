/**
 * The parts of the Manage window that need no bridge: reading the plugin
 * snapshot into rows, and the in-page confirmation.
 */

export function element<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] {
    const made = document.createElement(tag);
    if (className) made.className = className;
    if (text !== undefined) made.textContent = text;
    return made;
}

/** Ask in place of the buttons, never with the system's dialog. */
export function confirmThen(acts: HTMLElement, question: string, yes: string, go: () => void): void {
    const before = [...acts.childNodes];
    const confirm = element("button", "danger", yes);
    const cancel = element("button", "", "Cancel");
    confirm.type = cancel.type = "button";
    confirm.addEventListener("click", go);
    cancel.addEventListener("click", () => acts.replaceChildren(...before));
    acts.replaceChildren(element("p", "spread", question), cancel, confirm);
    cancel.focus();
}

export interface PluginRow {
    readonly id: string;
    readonly name: string;
    readonly detail: string;
    readonly status: string;
    readonly installed: boolean;
    readonly enabled: boolean;
    readonly update: string | null;
    /** What installing or updating accepts, and the words for it. */
    readonly permissions: readonly string[];
    readonly asks: readonly string[];
    readonly requires: readonly string[];
    readonly actions: readonly { readonly id: string; readonly label: string; }[];
}

const PERMISSION_WORDS: Readonly<Record<string, string>> = {
    usb: "talk to the USB devices it supports",
    "audio-sessions": "change the volume of apps on this computer",
    display: "draw on the device's own screen",
    "polaris-actions": "run call actions: mute, camera, hang up",
    network: "reach the internet"
};

interface Words { readonly "en-US": string; }
interface Requirement { readonly key: string; readonly label: Words; }
interface Manifest {
    readonly name: string;
    readonly summary: string;
    readonly permissions?: readonly string[];
    readonly requires?: Readonly<Record<string, readonly Requirement[]>>;
}
interface Installed {
    readonly id: string;
    readonly version: string;
    readonly enabled: boolean;
    readonly manifest: Manifest | null;
    readonly update: string | null;
    readonly run: { readonly state: string; readonly status?: { readonly state: string; readonly detail?: string; } | null; };
    readonly actions?: readonly { readonly id: string; readonly label: Words; }[];
}
interface Snapshot {
    readonly platform: string | null;
    readonly installed: readonly Installed[];
    readonly installing: Readonly<Record<string, unknown>>;
    readonly catalog: { readonly plugins: readonly (Manifest & { readonly id: string; readonly version: string; readonly packages?: Readonly<Record<string, unknown>>; })[]; } | null;
}

/** The main process's snapshot (`PluginsSnapshot`) as rows: installed first, then
 *  what the catalog offers this computer. Null when there is no snapshot. */
export function readPlugins(raw: unknown): PluginRow[] | null {
    const snapshot = raw as Snapshot | null;
    if (!snapshot?.installed) return null;
    const platform = snapshot.platform ?? "";
    const offered = snapshot.catalog?.plugins ?? [];
    const consent = (manifest: Manifest | null | undefined) => {
        const permissions = manifest?.permissions ?? [];
        const requires = manifest?.requires?.[platform] ?? [];
        return {
            permissions,
            asks: [...permissions.map((permission) => PERMISSION_WORDS[permission] ?? permission), ...requires.map((item) => item.label["en-US"])],
            requires: requires.map((item) => item.key)
        };
    };
    const installed = snapshot.installed.map((plugin): PluginRow => {
        const entry = offered.find((item) => item.id === plugin.id);
        const status = plugin.run.status;
        return {
            id: plugin.id,
            name: plugin.manifest?.name ?? entry?.name ?? plugin.id,
            detail: [`Version ${plugin.version}`, plugin.update ? `${plugin.update} available` : "", status?.detail ?? ""].filter(Boolean).join(" - "),
            status: plugin.id in snapshot.installing ? "Installing" : plugin.run.state === "running" && status ? status.state : plugin.run.state,
            installed: true,
            enabled: plugin.enabled,
            update: plugin.update,
            ...consent(plugin.update ? entry : plugin.manifest),
            actions: (plugin.actions ?? []).map((action) => ({ id: action.id, label: action.label["en-US"] }))
        };
    });
    const available = offered
        .filter((entry) => !snapshot.installed.some((plugin) => plugin.id === entry.id) && Boolean(entry.packages?.[platform]))
        .map((entry): PluginRow => ({
            id: entry.id,
            name: entry.name,
            detail: entry.summary,
            status: entry.id in snapshot.installing ? "Installing" : "Not installed",
            installed: false,
            enabled: false,
            update: null,
            ...consent(entry),
            actions: []
        }));
    return [...installed, ...available];
}
