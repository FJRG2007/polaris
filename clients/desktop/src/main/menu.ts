/**
 * The application menu: File (Servers, Switch to, Back, Reload, Forget API key),
 * Edit, View, Window and Help - which also offers a newer version once one is
 * out.
 *
 * Installed on every platform, and drawn only on macOS, in the menu bar. On
 * Windows and Linux the windows hide it (`hideMenuBar`): a File / Edit / View
 * strip across a chat app is not what anybody expects there, and the menu stays
 * installed so its shortcuts - reload, zoom, back - keep working. What it holds
 * that is the app's own goes in the tray icon too (`appItems`). On Linux, where
 * a desktop such as stock GNOME shows no tray icon at all, Alt still brings the
 * menu up, so none of it is left without a way in.
 * Electron's roles bring the right labels, shortcuts and translations - Edit in
 * particular is what makes Cmd+C and Cmd+V reach a text field on macOS at all.
 *
 * While a page is playing a game (`holdGameKeys`) every shortcut but Edit's is
 * let go: Ctrl+W, Ctrl+R and Ctrl+M are crouch-and-move, crouch-and-reload and
 * the like in a game, and closed, reloaded or hid the window under the player
 * while the game went on playing out of sight.
 */

import { app, Menu, type BrowserWindow, type MenuItemConstructorOptions } from "electron";
import { describeServer, type ServerRow } from "@/shared/servers";

export interface MenuActions {
    readonly changeServer: () => void;
    /** Settings > This app > Hosts, where the hosts are added, named and removed. */
    readonly manageHosts: () => void;
    readonly switchServer: (origin: string) => void;
    readonly back: () => void;
    readonly reload: () => void;
    readonly forgetApiKey: () => void;
    readonly openApiKeys: () => void;
    /** Remote support, this computer being the one helped (`main/support`). */
    readonly getHelp: () => void;
    readonly installOnTv: () => void;
    readonly openInBrowser: () => void;
    /** Put the logs that carry nothing personal on the clipboard (`diagnostics.ts`). */
    readonly copyDiagnostics: () => void;
    /** Its label, in the app's language. */
    readonly copyDiagnosticsLabel: string;
}

const isMac = process.platform === "darwin";

/** A newer version to offer, and how to get it. */
export interface MenuUpdate {
    readonly version: string;
    readonly open: () => void;
    /** Set once it is installed: restart into it instead of downloading. */
    readonly restart?: () => void;
}

/** One line per server, the one in use ticked. Only worth a submenu once there
 *  is somewhere else to go. */
function switchTo(actions: MenuActions, servers: readonly ServerRow[]): MenuItemConstructorOptions[] {
    return (
        servers.length > 1
            ? [
                  {
                      label: "Switch to",
                      submenu: [
                          ...servers.map((server) => ({
                              label: describeServer(server),
                              sublabel: server.name ? server.host : undefined,
                              type: "radio" as const,
                              checked: server.active,
                              click: () => {
                                  if (!server.active) actions.switchServer(server.origin);
                              }
                          })),
                          { type: "separator" as const },
                          { label: "Manage hosts...", click: actions.manageHosts }
                      ]
                  }
              ]
            : []
    );
}

/** The newer version on offer, as a line to act on. */
function updateItems(update?: MenuUpdate): MenuItemConstructorOptions[] {
    if (!update) return [];
    return [
        update.restart
            ? { label: `Restart to update to Polaris ${update.version}`, click: update.restart }
            : { label: `Download Polaris ${update.version}...`, click: update.open },
        { type: "separator" }
    ];
}

/**
 * What the app itself offers, for the tray icon where the window draws no menu:
 * the servers, the saved API key, an update waiting, and the browser.
 */
export function appItems(
    actions: MenuActions,
    update?: MenuUpdate,
    servers: readonly ServerRow[] = []
): MenuItemConstructorOptions[] {
    return [
        ...updateItems(update),
        { label: "Settings...", click: actions.changeServer },
        ...switchTo(actions, servers),
        { type: "separator" },
        { label: "Get help...", click: actions.getHelp },
        { label: "API keys", click: actions.openApiKeys },
        { label: "Install on a TV...", click: actions.installOnTv },
        { label: "Forget the saved API key", click: actions.forgetApiKey },
        { label: "Open this Polaris in the browser", click: actions.openInBrowser },
        { type: "separator" },
        { label: actions.copyDiagnosticsLabel, click: actions.copyDiagnostics }
    ];
}

/** Take the menu bar off a window on Windows and Linux; see the file comment. */
export function hideMenuBar(window: BrowserWindow): void {
    if (isMac) return;
    if (process.platform === "linux") window.setAutoHideMenuBar(true);
    window.setMenuBarVisibility(false);
}

/** The pages playing a game now, by their `WebContents` id. */
const playing = new Set<number>();
let installed: Parameters<typeof installMenu> | null = null;

/** A page starts or stops playing a game; the menu's shortcuts follow. */
export function holdGameKeys(page: number, held: boolean): void {
    const before = playing.size > 0;
    if (held) playing.add(page);
    else playing.delete(page);
    if (installed && before !== playing.size > 0) installMenu(...installed);
}

/** The same items with no shortcut taken from the keyboard, still shown. */
function released(items: MenuItemConstructorOptions[]): MenuItemConstructorOptions[] {
    return items.map((item) => ({
        ...item,
        registerAccelerator: false,
        ...(Array.isArray(item.submenu) ? { submenu: released(item.submenu) } : {})
    }));
}

export function installMenu(actions: MenuActions, update?: MenuUpdate, servers: readonly ServerRow[] = []): void {
    installed = [actions, update, servers];
    const template: MenuItemConstructorOptions[] = [
        ...(isMac
            ? ([
                  {
                      label: app.name,
                      submenu: [
                          { role: "about" },
                          { type: "separator" },
                          { role: "services" },
                          { type: "separator" },
                          { role: "hide" },
                          { role: "hideOthers" },
                          { role: "unhide" },
                          { type: "separator" },
                          { role: "quit" }
                      ]
                  }
              ] satisfies MenuItemConstructorOptions[])
            : []),
        {
            label: "File",
            submenu: [
                { label: "Settings...", click: actions.changeServer },
                ...switchTo(actions, servers),
                { label: "Back", accelerator: isMac ? "Cmd+[" : "Alt+Left", click: actions.back },
                { label: "Reload", accelerator: "CmdOrCtrl+R", click: actions.reload },
                { type: "separator" },
                { label: "Get help...", click: actions.getHelp },
                { label: "API keys", click: actions.openApiKeys },
                { label: "Install on a TV...", click: actions.installOnTv },
                { label: "Forget the saved API key", click: actions.forgetApiKey },
                { type: "separator" },
                isMac ? { role: "close" } : { role: "quit" }
            ]
        },
        {
            label: "Edit",
            submenu: [
                { role: "undo" },
                { role: "redo" },
                { type: "separator" },
                { role: "cut" },
                { role: "copy" },
                { role: "paste" },
                ...(isMac
                    ? ([{ role: "pasteAndMatchStyle" }, { role: "delete" }, { role: "selectAll" }] satisfies MenuItemConstructorOptions[])
                    : ([{ role: "delete" }, { type: "separator" }, { role: "selectAll" }] satisfies MenuItemConstructorOptions[]))
            ]
        },
        {
            label: "View",
            submenu: [
                { role: "forceReload" },
                { role: "toggleDevTools" },
                { type: "separator" },
                { role: "resetZoom" },
                { role: "zoomIn" },
                { role: "zoomOut" },
                { type: "separator" },
                { role: "togglefullscreen" }
            ]
        },
        {
            label: "Window",
            submenu: [
                { role: "minimize" },
                { role: "zoom" },
                ...(isMac
                    ? ([{ type: "separator" }, { role: "front" }] satisfies MenuItemConstructorOptions[])
                    : ([{ role: "close" }] satisfies MenuItemConstructorOptions[]))
            ]
        },
        {
            role: "help",
            submenu: [
                ...updateItems(update),
                { label: "Open this Polaris in the browser", click: actions.openInBrowser },
                { label: actions.copyDiagnosticsLabel, click: actions.copyDiagnostics },
                ...(isMac ? [] : ([{ type: "separator" }, { role: "about" }] satisfies MenuItemConstructorOptions[]))
            ]
        }
    ];
    const held = playing.size > 0;
    Menu.setApplicationMenu(
        Menu.buildFromTemplate(
            held
                ? template.map((menu) =>
                      menu.label === "Edit" || !Array.isArray(menu.submenu)
                          ? menu
                          : { ...menu, submenu: released(menu.submenu) }
                  )
                : template
        )
    );
}
