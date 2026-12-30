/**
 * The app's own Manage window: hosts, device plugins, the app's settings and
 * updates. Drawn from the app's files and answered by the main process, so it
 * works while every host's page is broken or unreachable.
 */

import { byId, say } from "./dom";
import { describeServer } from "@/shared/servers";
import type { PreferenceToggle } from "@/shared/bridge";
import { describeUpdateCheck, readUpdateCheck } from "@/shared/update-check";
import { confirmThen, element, readPlugins, type PluginRow } from "./manage-view";
import type { HostHealth, ManageOutcome, ManageSection, ManageState } from "@/main/manage-requests";

const api = window.polarisLocal;
const message = byId<HTMLParagraphElement>("message");

function tell(text: string | null, bad = false): void {
    say(message, text);
    message.className = `banner ${bad ? "bad" : "good"}`;
}

/** Run one action, saying what went wrong; then draw again. */
async function act(work: () => Promise<unknown>): Promise<void> {
    tell(null);
    try {
        const outcome = (await work()) as ManageOutcome | boolean | { ok: false; reason: string; } | undefined;
        if (outcome === false) tell("That did not work. Try again.", true);
        else if (outcome && typeof outcome === "object" && !outcome.ok) tell("error" in outcome ? outcome.error : `That did not work (${outcome.reason}). Try again.`, true);
    } catch {
        tell("Something went wrong. Try again.", true);
    }
    await refresh();
}

function button(label: string, press: () => void, look = ""): HTMLButtonElement {
    const made = element("button", look, label);
    made.type = "button";
    made.addEventListener("click", press);
    return made;
}

// ---- Sections ----

let section: ManageSection | null = null;

function show(next: ManageSection): void {
    section = next;
    for (const tab of document.querySelectorAll<HTMLElement>("[data-section]")) tab.setAttribute("aria-selected", String(tab.dataset.section === next));
    for (const panel of document.querySelectorAll<HTMLElement>("[data-panel]")) panel.hidden = panel.dataset.panel !== next;
}

for (const tab of document.querySelectorAll<HTMLButtonElement>("[data-section]")) {
    tab.addEventListener("click", () => show(tab.dataset.section as ManageSection));
}

// ---- Hosts ----

const HEALTH_WORDS: Record<HostHealth, string> = { online: "Online", offline: "Not answering", unknown: "Not checked", broken: "Page failing" };
const health = new Map<string, HostHealth>();
const address = byId<HTMLInputElement>("address");
const nameInput = byId<HTMLInputElement>("name");
const save = byId<HTMLButtonElement>("save-host");
let editing: string | null = null;

function ready(): void {
    save.setAttribute("aria-disabled", String(address.value.trim() === ""));
}

function edit(origin: string | null, current = ""): void {
    editing = origin;
    address.value = origin ?? "";
    nameInput.value = current;
    byId("form-title").textContent = origin ? "Edit host" : "Add a host";
    save.textContent = origin ? "Save" : "Add host";
    byId("cancel-edit").hidden = !origin;
    ready();
    if (origin) address.focus();
}

function drawHosts(state: ManageState): void {
    byId("hosts").replaceChildren(
        ...state.servers.map((server) => {
            const status = health.get(server.origin);
            const row = element("li", "card");
            const head = element("div", "row");
            head.append(element("strong", "spread", describeServer(server)));
            if (server.active) head.append(element("span", "badge", "In use"));
            if (server.isDefault) head.append(element("span", "badge", "Opens at start"));
            const mark = element("span", "badge", status ? HEALTH_WORDS[status] : "Checking...");
            mark.dataset.health = status ?? "checking";
            head.append(mark);
            const acts = element("div", "row");
            acts.append(
                button("Open", () => void act(() => api.manage.call({ kind: "open", origin: server.origin }))),
                button("Open in browser", () => void act(() => api.manage.call({ kind: "browser", origin: server.origin }))),
                button("Edit", () => edit(server.origin, server.name ?? "")),
                button(
                    "Remove",
                    () => confirmThen(acts, `Remove ${describeServer(server)} from this app?`, "Remove", () => void act(() => api.manage.call({ kind: "remove", origin: server.origin }))),
                    "danger"
                )
            );
            if (!server.isDefault) acts.append(button("Set as default", () => void act(() => api.manage.call({ kind: "default", origin: server.origin }))));
            row.append(head, element("p", "path", server.origin), acts);
            return row;
        })
    );
}

/** Ask how each host is, one answer at a time, drawing as they come. */
function checkHealth(state: ManageState): void {
    for (const server of state.servers) {
        void api.manage.call({ kind: "health", origin: server.origin }).then((answer) => {
            const next = (answer as HostHealth | null) ?? "unknown";
            if (health.get(server.origin) === next) return;
            health.set(server.origin, next);
            drawHosts(state);
        });
    }
}

address.addEventListener("input", ready);
byId("cancel-edit").addEventListener("click", () => edit(null));
byId<HTMLFormElement>("host-form").addEventListener("submit", (event) => {
    event.preventDefault();
    if (!address.value.trim()) return;
    const request = editing
        ? { kind: "edit" as const, origin: editing, address: address.value, name: nameInput.value }
        : { kind: "add" as const, address: address.value, name: nameInput.value };
    void act(async () => {
        const outcome = (await api.manage.call(request)) as ManageOutcome;
        if (outcome.ok) edit(null);
        return outcome;
    });
});

// ---- Device plugins ----

async function drawPlugins(): Promise<void> {
    const rows = readPlugins(await api.plugins.get().catch(() => null));
    const note = byId("plugins-note");
    say(note, rows === null ? "Device plugins could not be read. Try again." : rows.length === 0 ? "No plugins are available for this computer." : null);
    byId("plugins").replaceChildren(...(await Promise.all((rows ?? []).map(pluginCard))));
}

async function pluginCard(plugin: PluginRow): Promise<HTMLLIElement> {
    const row = element("li", "card");
    const head = element("div", "row");
    head.append(element("strong", "spread", plugin.name), element("span", "badge", plugin.status));
    const acts = element("div", "row");
    const install = (label: string) =>
        button(label, () => {
            const asks = plugin.asks.length > 0 ? ` It will be allowed to: ${plugin.asks.join("; ")}.` : "";
            confirmThen(acts, `${label} ${plugin.name}?${asks}`, label, () => void act(() => api.plugins.install(plugin.id, plugin.permissions, plugin.requires)));
        }, "primary");
    if (!plugin.installed) acts.append(install("Install"));
    else {
        if (plugin.update) acts.append(install("Update"));
        acts.append(
            button(plugin.enabled ? "Disable" : "Enable", () => void act(() => api.plugins.setEnabled(plugin.id, !plugin.enabled))),
            ...plugin.actions.map((action) => button(action.label, () => void act(() => api.plugins.runAction(plugin.id, action.id)))),
            button("Uninstall", () => confirmThen(acts, `Uninstall ${plugin.name} and its settings?`, "Uninstall", () => void act(() => api.plugins.uninstall(plugin.id))), "danger")
        );
    }
    row.append(head, element("p", "hint", plugin.detail), acts);
    if (plugin.installed) {
        const lines = (await api.manage.call({ kind: "plugin-log", id: plugin.id }).catch(() => [])) as readonly string[] | null;
        if (lines && lines.length > 0) {
            const details = element("details", "");
            details.append(element("summary", "", "Recent log"), element("pre", "log", lines.join("\n")));
            row.append(details);
        }
    }
    return row;
}

byId("refresh-plugins").addEventListener("click", () => void act(() => api.plugins.refresh().then(() => true)));

// ---- App and updates ----

const TOGGLES: readonly (readonly [PreferenceToggle, string])[] = [
    ["minimizeToTray", "Keep running when the window is closed"],
    ["startMinimized", "Start minimized"],
    ["updateAutomatically", "Update Polaris desktop automatically"],
    ["launcher", "Search panel shortcut"]
];

function checkbox(label: string, on: boolean, change: (on: boolean) => void): HTMLLabelElement {
    const made = element("label", "row");
    const input = element("input", "");
    input.type = "checkbox";
    input.checked = on;
    input.addEventListener("change", () => change(input.checked));
    made.append(input, element("span", "", label));
    return made;
}

function drawApp(state: ManageState): void {
    const preferences = state.preferences;
    byId("preferences").replaceChildren(
        checkbox("Open when this computer starts", preferences.openAtLogin, (on) => void act(() => api.manage.call({ kind: "login", on }))),
        checkbox("Use hardware acceleration", preferences.hardwareAcceleration, (on) => void act(() => api.manage.call({ kind: "gpu", on }))),
        ...TOGGLES.filter(([name]) => preferences[name] !== undefined).map(([name, label]) =>
            checkbox(label, preferences[name] === true, (on) => void act(() => api.manage.call({ kind: "toggle", name, on })))
        )
    );
    byId("version").textContent = `Polaris desktop ${state.version}`;
    const install = byId<HTMLButtonElement>("install-update");
    install.hidden = !state.updateReady;
    install.textContent = state.updateReady ? `Restart to update to ${state.updateReady}` : "";
    byId("restart").hidden = !preferences.restartPending;
}

byId("check-update").addEventListener("click", () => {
    tell("Checking...");
    void api.manage.call({ kind: "check-update" }).then((raw) => {
        const check = readUpdateCheck(raw);
        tell(describeUpdateCheck(check), check.kind === "failed");
    });
});
byId("install-update").addEventListener("click", () => void act(() => api.manage.call({ kind: "install-update" })));
byId("restart").addEventListener("click", () => void act(() => api.manage.call({ kind: "restart" })));
byId("diagnostics").addEventListener("click", () => void api.manage.call({ kind: "diagnostics" }));
byId("report").addEventListener("click", () => void api.manage.call({ kind: "report" }));

// ---- Reading ----

/** The section the main process last asked for, so a redraw never moves the reader. */
let asked: ManageSection | null = null;

async function refresh(): Promise<void> {
    const state = (await api.manage.call({ kind: "state" }).catch(() => null)) as ManageState | null;
    if (!state) return tell("This window could not read the app's state. Close it and open it again.", true);
    if (section === null || state.section !== asked) show(state.section);
    asked = state.section;
    drawHosts(state);
    drawApp(state);
    checkHealth(state);
    await drawPlugins();
}

api.manage.onChanged(() => void refresh());
api.plugins.onChanged(() => void drawPlugins());
void refresh();
