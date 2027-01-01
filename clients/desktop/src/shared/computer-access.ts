/**
 * Which apps of this computer Polar may see and use, decided here on the
 * computer and never by the server.
 *
 * - An app is known by the program that owns the window (its executable path,
 *   bundle id or desktop entry), never by the window's title: any page can put
 *   any words in a title.
 * - Some apps are never available, whatever was allowed: they hold secrets,
 *   answer for the system's own security, or are Polaris itself, which could
 *   then allow the rest.
 * - Some are asked about every time: a terminal or the system's settings can do
 *   anything the person can, so "always" is not offered for them.
 * - A screenshot keeps only what belongs to allowed apps. What to keep is
 *   computed rather than what to hide, so a window nobody listed is left out.
 *
 * Pure: the main process passes what the system reported.
 */

import type { PixelRect } from "@/shared/remote-control";

export type Platform = "win32" | "darwin" | "linux";

/** The program that owns a window, as the system reports it. */
export interface AppIdentity {
    /** Executable path on Windows and Linux, bundle id on macOS. */
    readonly id: string;
    /** What the person calls it. Shown, never used to decide. */
    readonly name: string;
    /** The window's class on Windows, which tells a system dialog apart. */
    readonly className?: string | undefined;
}

export type AppStanding = "never" | "each-time" | "normal";

/** What the person answered for an app. `once` lasts until the task ends. */
export type AppChoice = "once" | "always" | "deny";

export type AppDecision =
    | { readonly kind: "allow"; }
    | { readonly kind: "ask"; readonly canAlways: boolean; }
    | { readonly kind: "refuse"; readonly reason: "protected" | "denied" | "unknown"; };

/** Program names, without folder or extension, lowercase. */
const NEVER_PROGRAMS: Readonly<Record<Exclude<Platform, "darwin">, ReadonlySet<string>>> = {
    win32: new Set([
        "1password", "bitwarden", "keepass", "keepassxc", "lastpass", "dashlane", "enpass", "nordpass", "proton pass", "protonpass", "roboform",
        "consent", "credentialuibroker", "logonui", "lockapp", "securityhealthsystray", "sechealthui", "winlogon", "lsass",
        "polaris", "polaris-vpn-helper", "polaris-native-host", "polaris-computer"
    ]),
    linux: new Set([
        "1password", "bitwarden", "keepass", "keepassxc", "lastpass", "enpass", "nordpass", "proton-pass", "seahorse", "kwalletmanager", "kwalletmanager5",
        "kwalletd5", "kwalletd6", "gnome-keyring-daemon", "gcr-prompter", "gcr4-ssh-askpass", "pinentry", "pinentry-gnome3", "pinentry-gtk-2", "pinentry-qt",
        "polkit-gnome-authentication-agent-1", "polkit-kde-authentication-agent-1", "ksmserver-logout-greeter", "kscreenlocker_greet", "swaylock", "i3lock",
        "polaris", "polaris-vpn-helper", "polaris-native-host", "polaris-computer"
    ])
};

const EACH_TIME_PROGRAMS: Readonly<Record<Exclude<Platform, "darwin">, ReadonlySet<string>>> = {
    win32: new Set([
        "windowsterminal", "wt", "cmd", "conhost", "openconsole", "powershell", "powershell_ise", "pwsh", "wsl", "bash", "mintty", "alacritty", "wezterm-gui",
        "kitty", "hyper", "tabby", "putty", "regedit", "mmc", "control", "systemsettings", "taskmgr", "msconfig", "services",
        // The shell and script hosts: each of them can start anything.
        "explorer", "searchhost", "searchapp", "startmenuexperiencehost", "shellexperiencehost", "applicationframehost", "wscript", "cscript", "mshta", "rundll32"
    ]),
    linux: new Set([
        "gnome-terminal-server", "gnome-terminal", "kgx", "ptyxis", "konsole", "xterm", "alacritty", "kitty", "foot", "wezterm-gui", "tilix", "terminator",
        "xfce4-terminal", "gnome-control-center", "systemsettings", "systemsettings5", "gnome-system-monitor",
        // Starters of other programs: a standing grant would cover whatever they run.
        "bash", "sh", "dash", "zsh", "fish", "env", "flatpak", "snap", "java"
    ])
};

/** An interpreter, with or without its version: every script it runs is the same program. */
const INTERPRETER = /^(?:python|ruby|perl|node|gjs)[\d.]*$/;

/** Bundle ids, lowercase; an entry that ends in a dot covers what follows it. */
const NEVER_BUNDLES = [
    "com.1password.", "com.agilebits.", "com.bitwarden.", "org.keepassxc.", "com.lastpass.", "com.dashlane.", "in.sinew.enpass", "com.nordpass.", "me.proton.pass.",
    "com.apple.keychainaccess", "com.apple.passwords", "com.apple.securityagent", "com.apple.loginwindow", "com.apple.localauthentication.", "com.apple.screensaver.",
    "io.github.fjrg2007.polaris."
];
const EACH_TIME_BUNDLES = [
    "com.apple.terminal", "com.googlecode.iterm2", "org.alacritty", "net.kovidgoyal.kitty", "com.github.wez.wezterm", "co.zeit.hyper", "com.mitchellh.ghostty",
    "dev.warp.", "com.apple.systempreferences", "com.apple.activitymonitor", "com.apple.scripteditor2", "com.apple.automator"
];

/** The program a path names: last part, no extension, lowercase. */
export function programName(path: string): string {
    const last = path.trim().split(/[\\/]/).pop() ?? "";
    return last.replace(/\.(?:exe|com|scr|appimage)$/i, "").toLowerCase();
}

/** One spelling per app, so a grant is found again whatever its casing. */
export function appKey(app: AppIdentity, platform: Platform): string {
    const id = app.id.trim();
    return platform === "linux" ? id : id.replace(/\//g, platform === "win32" ? "\\" : "/").toLowerCase();
}

function inBundles(id: string, list: readonly string[]): boolean {
    return list.some((entry) => (entry.endsWith(".") ? `${id}.`.startsWith(entry) : id === entry));
}

/** How far this app may ever go, before asking what the person allowed. */
export function standingOf(app: AppIdentity, platform: Platform, own: readonly string[] = []): AppStanding {
    const key = appKey(app, platform);
    if (own.some((id) => appKey({ id, name: "" }, platform) === key)) return "never";
    if (platform === "darwin") {
        if (inBundles(key, NEVER_BUNDLES)) return "never";
        return inBundles(key, EACH_TIME_BUNDLES) ? "each-time" : "normal";
    }
    const program = programName(app.id);
    if (NEVER_PROGRAMS[platform].has(program)) return "never";
    // The Run box is one of the shell's dialogs, and they are titled in the
    // system's language: all of them are refused rather than one guessed at.
    if (platform === "win32" && program === "explorer" && app.className === "#32770") return "never";
    if (platform === "linux" && INTERPRETER.test(program)) return "each-time";
    return EACH_TIME_PROGRAMS[platform].has(program) ? "each-time" : "normal";
}

/** What the person has answered: kept answers, and those of this task alone. */
export interface AppAnswers {
    /** `appKey` to the answer that stays. */
    readonly kept: ReadonlyMap<string, "always" | "deny">;
    /** `appKey`s allowed until this task ends. */
    readonly task: ReadonlySet<string>;
}

/** Whether Polar may use this app now. An app the system cannot name is refused. */
export function decideApp(app: AppIdentity, platform: Platform, answers: AppAnswers, own: readonly string[] = []): AppDecision {
    if (!app.id.trim()) return { kind: "refuse", reason: "unknown" };
    const standing = standingOf(app, platform, own);
    if (standing === "never") return { kind: "refuse", reason: "protected" };
    const key = appKey(app, platform);
    const kept = answers.kept.get(key);
    if (kept === "deny") return { kind: "refuse", reason: "denied" };
    if (answers.task.has(key)) return { kind: "allow" };
    // An "always" kept for an app that has since become one to ask about does
    // not stand.
    if (kept === "always" && standing === "normal") return { kind: "allow" };
    return { kind: "ask", canAlways: standing === "normal" };
}

/** A window on screen, front to back in the list it comes in. */
export interface ScreenWindow {
    readonly app: AppIdentity;
    readonly bounds: PixelRect;
}

function overlap(a: PixelRect, b: PixelRect): PixelRect | null {
    const x = Math.max(a.x, b.x);
    const y = Math.max(a.y, b.y);
    const width = Math.min(a.x + a.width, b.x + b.width) - x;
    const height = Math.min(a.y + a.height, b.y + b.height) - y;
    return width > 0 && height > 0 ? { x, y, width, height } : null;
}

/** What is left of a rectangle once another is taken out: up to four pieces. */
function without(area: PixelRect, hole: PixelRect): PixelRect[] {
    const cut = overlap(area, hole);
    if (!cut) return [area];
    const right = area.x + area.width;
    const bottom = area.y + area.height;
    return [
        { x: area.x, y: area.y, width: area.width, height: cut.y - area.y },
        { x: area.x, y: cut.y + cut.height, width: area.width, height: bottom - cut.y - cut.height },
        { x: area.x, y: cut.y, width: cut.x - area.x, height: cut.height },
        { x: cut.x + cut.width, y: cut.y, width: right - cut.x - cut.width, height: cut.height }
    ].filter((piece) => piece.width > 0 && piece.height > 0);
}

/**
 * The parts of a screenshot that may leave this computer: what is visible of
 * the allowed apps' windows. Everything else - other apps, the desktop, a
 * notification on top - is painted over before the image goes anywhere.
 */
export function visibleParts(windows: readonly ScreenWindow[], allowed: (app: AppIdentity) => boolean, area: PixelRect): PixelRect[] {
    const parts: PixelRect[] = [];
    const above: PixelRect[] = [];
    for (const window of windows) {
        const shown = overlap(window.bounds, area);
        if (shown && allowed(window.app)) {
            let pieces = [shown];
            for (const cover of above) pieces = pieces.flatMap((piece) => without(piece, cover));
            parts.push(...pieces);
        }
        above.push(window.bounds);
    }
    return parts;
}

/**
 * Whether a click at this point lands in an allowed app. Judged on the window in
 * front there at the moment of the click: one that appeared since the last look
 * is not the one the model saw.
 */
export function pointAllowed(windows: readonly ScreenWindow[], allowed: (app: AppIdentity) => boolean, x: number, y: number): boolean {
    const front = windows.find(
        ({ bounds }) => x >= bounds.x && y >= bounds.y && x < bounds.x + bounds.width && y < bounds.y + bounds.height
    );
    return front !== undefined && allowed(front.app);
}
