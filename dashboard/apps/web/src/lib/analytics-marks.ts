/**
 * Which logo a browser or a system name gets. The names come from the user-agent
 * readers and are not a closed list ("Chrome", "Mobile Safari", "Windows 11", "Chrome 152"
 * from a version-carrying row), so they are matched by what they contain. A name
 * with no logo gets none, and the screen shows a generic mark instead.
 *
 * The files are in `public/analytics-marks/` (Simple Icons, CC0).
 */

const BROWSERS: readonly (readonly [RegExp, string])[] = [
    [/edge|edg\b/i, "edge"],
    [/opera|opr\b/i, "opera"],
    [/brave/i, "brave"],
    [/samsung/i, "samsung"],
    [/vivaldi/i, "vivaldi"],
    [/duckduckgo/i, "duckduckgo"],
    [/firefox|fxios|gecko\b/i, "firefox"],
    [/safari/i, "safari"],
    [/chrom(?!ium|e ?os)|crios|headless ?chrome/i, "chrome"]
];

const SYSTEMS: readonly (readonly [RegExp, string])[] = [
    [/windows|win(?:32|64)/i, "windows"],
    [/ipad|iphone|ipod|\bios\b/i, "ios"],
    [/mac ?os|os ?x|macintosh|darwin/i, "macos"],
    [/android/i, "android"],
    [/ubuntu/i, "ubuntu"],
    [/fedora/i, "fedora"],
    [/openbsd/i, "openbsd"],
    [/linux|debian|mint|arch|centos|red ?hat|suse|gentoo|x11/i, "linux"]
];

/** Whether a browser name is one of Polaris' own apps ("Polaris Desktop", "Polaris Mobile",
 *  with or without the version a row carries): those wear Polaris' mark. */
export function isPolarisClient(name: string | null | undefined): boolean {
    return !!name && /^polaris (desktop|mobile|extension)\b/i.test(name.trim());
}

/** Marks drawn in black, to be inverted on a dark background. */
export const MONOCHROME_MARKS: ReadonlySet<string> = new Set(["macos", "ios"]);

/** The mark file (without extension) for a name, or null when there is none. */
export function markFor(type: "browser" | "os", name: string | null | undefined): string | null {
    if (!name) return null;
    for (const [pattern, file] of type === "browser" ? BROWSERS : SYSTEMS) if (pattern.test(name)) return file;
    return null;
}

/** The address of a mark, served from the app's own public folder. */
export function markSrc(type: "browser" | "os", file: string): string {
    return `/analytics-marks/${type}/${file}.svg`;
}
