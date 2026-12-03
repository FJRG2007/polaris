/**
 * Installing a file from one of Polaris's own releases, from the Downloads page
 * open in this app: the app downloads it, checks it against what GitHub says the
 * release holds, and starts it, instead of the page telling somebody to find it
 * in a download list.
 *
 * The page hands over a link and nothing else. Only a file attached to a release
 * of this app's own repository is taken (`https://github.com/<repo>/releases/download/<tag>/<file>`),
 * only from the products listed here, and only a kind of file this system can
 * start; the size and the SHA-256 it is checked against are read from GitHub's
 * release API by the app itself, never taken from the page. Pure, so every rule
 * can be asserted without Electron.
 */

import { z } from "zod";

/** The products a page may install this way, by their release tag. The desktop
 *  app updates itself, and the extension and Companion module are loaded from
 *  inside the program that uses them, so none of those can be started from here. */
export const RELEASE_TAG_PREFIXES = ["terminal-v", "streamdeck-v"] as const;

/** How a downloaded file is started. */
export type ReleaseFileKind = "inno-installer" | "disk-image" | "appimage" | "streamdeck-plugin";

export const releaseInstallRequestSchema = z.object({ url: z.string().min(1).max(2048) });
export type ReleaseInstallRequest = z.infer<typeof releaseInstallRequestSchema>;

/** Where an install has got to, sent to the page that asked while it runs. */
export interface ReleaseInstallProgress {
    readonly url: string;
    readonly step: "download" | "verify" | "install";
    readonly received?: number;
    readonly total?: number;
}

/** Machine words the page says in its reader's language. */
export type ReleaseInstallFailure =
    | "refused"
    | "unsupported"
    | "busy"
    | "offline"
    | "checksum"
    | "disk"
    | "blocked"
    | "cancelled"
    | "install";

/** `installed`: the installer said it finished. `opened`: handed to the system
 *  (a disk image to drag from, an AppImage running, a plugin its app installs). */
export type ReleaseInstallResult =
    | { readonly ok: true; readonly outcome: "installed" | "opened"; readonly file: string; }
    | { readonly ok: false; readonly reason: ReleaseInstallFailure; };

export interface ReleaseAsset {
    readonly tag: string;
    readonly name: string;
    readonly kind: ReleaseFileKind;
}

const SAFE_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/;

const ARCH_TOKENS: Readonly<Record<string, readonly string[]>> = {
    x64: ["x64", "x86_64", "amd64"],
    arm64: ["arm64", "aarch64"]
};

function kindOf(tag: string, name: string, platform: string): ReleaseFileKind | null {
    const lower = name.toLowerCase();
    if (tag.startsWith("terminal-v")) {
        if (platform === "win32" && lower.endsWith(".exe")) return "inno-installer";
        if (platform === "darwin" && lower.endsWith(".dmg")) return "disk-image";
        if (platform === "linux" && lower.endsWith(".appimage")) return "appimage";
        return null;
    }
    if (tag.startsWith("streamdeck-v")) {
        // The Stream Deck app has no Linux build.
        if ((platform === "win32" || platform === "darwin") && lower.endsWith(".streamdeckplugin")) return "streamdeck-plugin";
    }
    return null;
}

/** Whether a file is built for this processor, by the name it carries. A name
 *  that names none is taken as one for every processor. */
function forThisArch(name: string, arch: string): boolean {
    const tokens = name.toLowerCase().split(/[-.]/);
    const named = Object.keys(ARCH_TOKENS).filter((key) => ARCH_TOKENS[key]?.some((word) => tokens.includes(word)));
    return named.length === 0 || named.includes(arch);
}

/**
 * The release file a link points at, when it is one this app may download and
 * start on `platform`/`arch`: a release of `repo` ("owner/name"), from a product
 * in `RELEASE_TAG_PREFIXES`, in a kind this system starts. Null for anything
 * else - another host or repository, a query or fragment, `..`, an encoded
 * character, a file of another system or processor.
 */
export function releaseAsset(url: string, repo: string, platform: string, arch: string): ReleaseAsset | null {
    let parsed: URL;
    try {
        parsed = new URL(url);
    } catch {
        return null;
    }
    if (parsed.protocol !== "https:" || parsed.hostname !== "github.com" || parsed.port !== "") return null;
    if (parsed.username || parsed.password || parsed.search || parsed.hash) return null;
    // The link as written, so `%2e%2e` or a doubled slash is refused rather than
    // read as something else.
    const prefix = `https://github.com/${repo}/releases/download/`;
    if (!url.startsWith(prefix) || parsed.href !== url) return null;
    const rest = url.slice(prefix.length).split("/");
    if (rest.length !== 2) return null;
    const [tag, name] = rest as [string, string];
    if (!SAFE_SEGMENT.test(tag) || !SAFE_SEGMENT.test(name) || tag.includes("..") || name.includes("..")) return null;
    if (!RELEASE_TAG_PREFIXES.some((prefix) => tag.startsWith(prefix) && tag.length > prefix.length)) return null;
    const kind = kindOf(tag, name, platform);
    if (!kind || !forThisArch(name, arch)) return null;
    return { tag, name, kind };
}

/** Where the app reads a release's files from, by its tag. */
export function releaseApiUrl(repo: string, tag: string): string {
    return `https://api.github.com/repos/${repo}/releases/tags/${encodeURIComponent(tag)}`;
}

const releaseSchema = z.object({
    draft: z.boolean().optional(),
    assets: z.array(
        z.object({
            name: z.string(),
            size: z.number().int().nonnegative(),
            browser_download_url: z.string(),
            digest: z.string().nullish()
        })
    )
});

/** What the release says the file is: its size, and its SHA-256 where GitHub
 *  has one (assets uploaded before GitHub started computing them have none). */
export interface ExpectedFile {
    readonly size: number;
    readonly sha256: string | null;
}

/** The file `url` names in a release as the API answered it, or null when the
 *  answer is not a published release holding it. */
export function expectedFile(body: unknown, url: string): ExpectedFile | null {
    const release = releaseSchema.safeParse(body);
    if (!release.success || release.data.draft) return null;
    const asset = release.data.assets.find((entry) => entry.browser_download_url === url);
    if (!asset || asset.size <= 0) return null;
    const digest = /^sha256:([0-9a-fA-F]{64})$/.exec(asset.digest ?? "");
    return { size: asset.size, sha256: digest?.[1]?.toLowerCase() ?? null };
}

/** Whether a redirect landed where GitHub serves release files from. */
export function trustedDownloadHost(url: string): boolean {
    try {
        const { protocol, hostname } = new URL(url);
        return protocol === "https:" && (hostname === "github.com" || hostname.endsWith(".githubusercontent.com"));
    } catch {
        return false;
    }
}

/**
 * The Inno Setup switches Polaris Terminal's installer is started with
 * (https://jrsoftware.org/ishelp/index.php?topic=setupcmdline): no "This will
 * install" question and no wizard pages, but the progress window stays on
 * screen and can be canceled, and Windows is never restarted. The installer is
 * per user (`PrivilegesRequired=lowest`), so it needs no administrator.
 */
export const INNO_ARGS = ["/SP-", "/SILENT", "/SUPPRESSMSGBOXES", "/NORESTART"] as const;

/** Inno Setup's exit codes for a cancel, before and during the install. */
export function innoOutcome(code: number | null): "installed" | "cancelled" | "install" {
    if (code === 0) return "installed";
    if (code === 2 || code === 5) return "cancelled";
    return "install";
}
