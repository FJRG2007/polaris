/**
 * A quicklink opened in the browser it names (Raycast's "Open With").
 *
 * The page names a browser from a fixed list, never a program: each name maps
 * here to the places that browser installs itself, so nothing the instance
 * sends can start anything else. The link goes to the program as one argument
 * in an array, never through a shell. A browser that is not installed, or a
 * link that is not a web or mail address, falls back to the default browser
 * (or to nothing, for the address).
 */

import { join } from "node:path";
import { existsSync } from "node:fs";

export const QUICKLINK_BROWSERS = ["default", "chrome", "edge", "firefox", "brave", "opera", "vivaldi", "safari"] as const;

export type QuicklinkBrowser = (typeof QUICKLINK_BROWSERS)[number];

export interface BrowserLaunch {
    readonly file: string;
    readonly args: readonly string[];
}

type Env = Readonly<Record<string, string | undefined>>;

/** Where each browser installs itself on Windows, under these environment folders. */
const WINDOWS: Record<Exclude<QuicklinkBrowser, "default" | "safari">, readonly (readonly [string, string])[]> = {
    chrome: [
        ["ProgramFiles", "Google\\Chrome\\Application\\chrome.exe"],
        ["ProgramFiles(x86)", "Google\\Chrome\\Application\\chrome.exe"],
        ["LOCALAPPDATA", "Google\\Chrome\\Application\\chrome.exe"]
    ],
    edge: [
        ["ProgramFiles(x86)", "Microsoft\\Edge\\Application\\msedge.exe"],
        ["ProgramFiles", "Microsoft\\Edge\\Application\\msedge.exe"]
    ],
    firefox: [
        ["ProgramFiles", "Mozilla Firefox\\firefox.exe"],
        ["ProgramFiles(x86)", "Mozilla Firefox\\firefox.exe"]
    ],
    brave: [
        ["ProgramFiles", "BraveSoftware\\Brave-Browser\\Application\\brave.exe"],
        ["LOCALAPPDATA", "BraveSoftware\\Brave-Browser\\Application\\brave.exe"]
    ],
    opera: [["LOCALAPPDATA", "Programs\\Opera\\opera.exe"]],
    vivaldi: [
        ["LOCALAPPDATA", "Vivaldi\\Application\\vivaldi.exe"],
        ["ProgramFiles", "Vivaldi\\Application\\vivaldi.exe"]
    ]
};

const MAC: Record<Exclude<QuicklinkBrowser, "default">, string> = {
    chrome: "Google Chrome",
    edge: "Microsoft Edge",
    firefox: "Firefox",
    brave: "Brave Browser",
    opera: "Opera",
    vivaldi: "Vivaldi",
    safari: "Safari"
};

const LINUX: Record<Exclude<QuicklinkBrowser, "default" | "safari">, readonly string[]> = {
    chrome: ["google-chrome", "google-chrome-stable"],
    edge: ["microsoft-edge", "microsoft-edge-stable"],
    firefox: ["firefox"],
    brave: ["brave-browser", "brave"],
    opera: ["opera"],
    vivaldi: ["vivaldi", "vivaldi-stable"]
};

const LINUX_DIRS = ["/usr/bin", "/usr/local/bin", "/snap/bin", "/var/lib/flatpak/exports/bin"];

/**
 * How to start `browser` with `url` on this platform, or null when it is the
 * default, not known here, or not installed - the caller then uses the default.
 */
export function browserLaunch(
    browser: string,
    url: string,
    platform: NodeJS.Platform = process.platform,
    env: Env = process.env,
    exists: (path: string) => boolean = existsSync
): BrowserLaunch | null {
    if (!(QUICKLINK_BROWSERS as readonly string[]).includes(browser) || browser === "default") return null;
    const name = browser as Exclude<QuicklinkBrowser, "default">;
    if (platform === "win32") {
        if (name === "safari") return null;
        for (const [folder, rest] of WINDOWS[name]) {
            const base = env[folder];
            if (!base) continue;
            const file = `${base.replace(/[\\/]+$/, "")}\\${rest}`;
            if (exists(file)) return { file, args: [url] };
        }
        return null;
    }
    if (platform === "darwin") {
        const app = MAC[name];
        const installed = [`/Applications/${app}.app`, env.HOME ? join(env.HOME, "Applications", `${app}.app`) : null].some(
            (path) => path !== null && exists(path)
        );
        return installed ? { file: "/usr/bin/open", args: ["-a", app, url] } : null;
    }
    if (name === "safari") return null;
    for (const bin of LINUX[name]) {
        for (const dir of LINUX_DIRS) {
            const file = `${dir}/${bin}`;
            if (exists(file)) return { file, args: [url] };
        }
    }
    return null;
}
