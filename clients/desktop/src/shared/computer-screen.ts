/**
 * The pure half of Polar's use of this computer: what the Windows helper says,
 * checked; where a point of a screenshot lands on the screen; a chord as key
 * events; the window's elements as text; and what is drawn or asked on screen.
 */

import { SCAN_CODES, type ControlInput, type PixelRect } from "@/shared/remote-control";

export interface EyeWindow {
    readonly handle: number;
    /** The program that owns it, as a path or a macOS bundle id; "" when the system would not say. */
    readonly path: string;
    /** What the system calls the app, where its path does not say. Shown only. */
    readonly name?: string | undefined;
    readonly title: string;
    readonly className?: string | undefined;
    readonly bounds: PixelRect;
    readonly front: boolean;
    /** Clicks pass through it. */
    readonly through: boolean;
    /** Kept out of screenshots by whoever drew it. */
    readonly unseen: boolean;
}

export interface EyeElement {
    readonly type: string;
    readonly name: string;
    readonly value: string;
    readonly bounds: PixelRect;
    readonly password: boolean;
    readonly enabled: boolean;
}

export interface EyeState {
    readonly locked: boolean;
    readonly idleMs: number;
    /** Since the person's own last input, Polar's left out; absent where the
     *  system cannot tell the two apart. */
    readonly personMs?: number | undefined;
    /** A password field has the keyboard. */
    readonly password: boolean;
    readonly screen: PixelRect;
    /** What has the keyboard, and where the pointer is. */
    readonly focus?: { readonly role: string; readonly name: string; } | null;
    readonly cursor?: { readonly x: number; readonly y: number; } | null;
}

function rect(raw: unknown): PixelRect | null {
    if (!Array.isArray(raw) || raw.length !== 4 || !raw.every(Number.isFinite)) return null;
    const [x, y, width, height] = raw as [number, number, number, number];
    return { x, y, width, height };
}

const record = (raw: unknown): Record<string, unknown> => (raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {});
const text = (raw: unknown): string => (typeof raw === "string" ? raw : "");

/** The windows the helper listed, front first; a malformed one is left out. */
export function parseWindows(raw: unknown): EyeWindow[] {
    if (!Array.isArray(raw)) return [];
    return raw.flatMap((item) => {
        const row = record(item);
        const bounds = rect(row["r"]);
        if (!bounds || !Number.isSafeInteger(row["h"])) return [];
        return [{
            handle: row["h"] as number,
            path: text(row["path"]),
            name: text(row["name"]),
            title: text(row["title"]),
            className: text(row["cls"]),
            bounds,
            front: row["front"] === true,
            through: row["through"] === true,
            unseen: row["unseen"] === true
        }];
    });
}

export function parseElements(raw: unknown): EyeElement[] {
    if (!Array.isArray(raw)) return [];
    return raw.flatMap((item) => {
        const row = record(item);
        const bounds = rect(row["r"]);
        if (!bounds) return [];
        const password = row["password"] === true;
        // A password's value is never read by the helper; dropped again here.
        return [{ type: text(row["type"]), name: text(row["name"]), value: password ? "" : text(row["value"]), bounds, password, enabled: row["enabled"] !== false }];
    });
}

export function parseState(raw: unknown): EyeState | null {
    const row = record(raw);
    const screen = rect(row["screen"]);
    if (!screen || typeof row["idleMs"] !== "number") return null;
    const focus = row["focus"] ? record(row["focus"]) : null;
    const cursor = Array.isArray(row["cursor"]) && row["cursor"].length === 2 && row["cursor"].every(Number.isFinite) ? (row["cursor"] as [number, number]) : null;
    return {
        locked: row["locked"] === true,
        idleMs: row["idleMs"],
        ...(typeof row["personMs"] === "number" ? { personMs: row["personMs"] } : {}),
        password: row["password"] === true,
        screen,
        focus: focus ? { role: text(focus["type"]), name: text(focus["name"]) } : null,
        cursor: cursor ? { x: cursor[0], y: cursor[1] } : null
    };
}

/** How the pixels of the last screenshot sit on the screen. */
export interface Mapping {
    readonly area: PixelRect;
    /** Screenshot pixels per screen pixel, never above 1. */
    readonly scale: number;
}

export function mappingFor(area: PixelRect, maxWidth: number): Mapping {
    return { area, scale: Math.min(1, maxWidth / Math.max(1, area.width)) };
}

/** A point of the screenshot on the screen, or null when it is outside it. */
export function toScreen(mapping: Mapping, x: number, y: number): { x: number; y: number; } | null {
    const { area, scale } = mapping;
    if (x < 0 || y < 0 || x > Math.round(area.width * scale) || y > Math.round(area.height * scale)) return null;
    return {
        x: area.x + Math.min(area.width - 1, Math.round(x / scale)),
        y: area.y + Math.min(area.height - 1, Math.round(y / scale))
    };
}

export function toImage(mapping: Mapping, x: number, y: number): { x: number; y: number; } {
    return { x: Math.round((x - mapping.area.x) * mapping.scale), y: Math.round((y - mapping.area.y) * mapping.scale) };
}

export function centerOf(bounds: PixelRect): { x: number; y: number; } {
    return { x: bounds.x + Math.floor(bounds.width / 2), y: bounds.y + Math.floor(bounds.height / 2) };
}

/** One element a line: its id, what it is, what it says, and where its middle is. */
export function elementLines(elements: readonly EyeElement[], mapping: Mapping, most: number): { text: string; ids: ReadonlyMap<string, EyeElement>; } {
    const ids = new Map<string, EyeElement>();
    const lines: string[] = [];
    let size = 0;
    for (const element of elements) {
        const id = `e${ids.size + 1}`;
        const at = centerOf(element.bounds);
        const point = toImage(mapping, at.x, at.y);
        const label = element.password ? "password field (never read or typed)" : element.type;
        const name = element.name ? ` ${JSON.stringify(element.name)}` : "";
        const value = !element.password && element.value && element.value !== element.name ? ` value=${JSON.stringify(element.value)}` : "";
        const line = `${id} ${label}${name}${value}${element.enabled ? "" : " (disabled)"} @${point.x},${point.y}`;
        if (size + line.length + 1 > most) {
            lines.push("... more elements not listed");
            break;
        }
        size += line.length + 1;
        ids.set(id, element);
        lines.push(line);
    }
    return { text: lines.join("\n"), ids };
}

const NAMED_KEYS: Readonly<Record<string, string>> = {
    enter: "Enter", return: "Enter", tab: "Tab", escape: "Escape", esc: "Escape", space: "Space", backspace: "Backspace",
    delete: "Delete", del: "Delete", insert: "Insert", home: "Home", end: "End", pageup: "PageUp", pagedown: "PageDown",
    up: "ArrowUp", down: "ArrowDown", left: "ArrowLeft", right: "ArrowRight", ctrl: "ControlLeft", control: "ControlLeft",
    shift: "ShiftLeft", alt: "AltLeft", minus: "Minus", equal: "Equal", comma: "Comma", period: "Period", slash: "Slash"
};

const COMMAND: ReadonlySet<string> = new Set(["cmd", "command", "meta"]);

function keyCode(part: string): string | null {
    const code = NAMED_KEYS[part] ?? (/^[a-z]$/.test(part) ? `Key${part.toUpperCase()}` : /^\d$/.test(part) ? `Digit${part}` : /^f([1-9]|1[0-2])$/.test(part) ? part.toUpperCase() : null);
    return code && Object.hasOwn(SCAN_CODES, code) ? code : null;
}

/**
 * `ctrl+shift+s` as keys pressed in order and let go in reverse. Null for a key
 * that is not one, and for the system key: its chords open Run, Settings and the
 * lock screen, none of which the window in front can be checked for.
 */
export function chordEvents(chord: string, platform: string = "win32"): ControlInput[] | null {
    const mac = platform === "darwin";
    const codes = chord.trim().toLowerCase().split("+").map((part) => (mac && COMMAND.has(part.trim()) ? "MetaLeft" : keyCode(part.trim())));
    if (codes.length === 0 || codes.length > 4 || codes.some((code) => code === null)) return null;
    const keys = codes as string[];
    // Ctrl+Shift+Esc and Ctrl+Esc open the task manager and the start menu.
    if (keys.includes("ControlLeft") && keys.includes("Escape")) return null;
    // A Mac's Command chords that leave the window: Spotlight, the app switcher,
    // Force Quit, locking and logging out.
    if (keys.includes("MetaLeft") && (keys.some((code) => code === "Space" || code === "Tab" || code === "Escape") || (keys.includes("KeyQ") && keys.length > 2))) return null;
    return [
        ...keys.map((code) => ({ t: "key", code, down: true }) as const),
        ...[...keys].reverse().map((code) => ({ t: "key", code, down: false }) as const)
    ];
}

/** Programs that show web pages, and so possibly this Polaris. */
const BROWSERS: ReadonlySet<string> = new Set([
    "chrome", "msedge", "firefox", "brave", "opera", "vivaldi", "chromium", "arc", "zen", "librewolf", "waterfox", "iexplore", "thorium", "floorp", "msedgewebview2",
    // Linux program names.
    "firefox-bin", "firefox-esr", "chromium-browser", "brave-browser", "microsoft-edge", "epiphany", "konqueror",
    // macOS bundle ids.
    "com.apple.safari", "com.google.chrome", "com.microsoft.edgemac", "com.brave.browser", "org.mozilla.firefox", "company.thebrowser.browser",
    "com.operasoftware.opera", "com.vivaldi.vivaldi", "org.chromium.chromium", "app.zen-browser.zen", "io.gitlab.librewolf-community.librewolf"
]);

export function isBrowser(program: string): boolean {
    return BROWSERS.has(program);
}

/**
 * What a browser window shows, from the addresses of its documents: this
 * Polaris, another page, or nothing that could be read.
 */
export function siteOf(urls: readonly string[], own: readonly string[]): "own" | "other" | "unknown" {
    const origin = (value: string) => {
        try {
            return new URL(value).origin;
        } catch {
            return null;
        }
    };
    const mine = new Set(own.map(origin).filter((each) => each !== null && each !== "null"));
    const read = urls.map(origin).filter((each) => each !== null);
    if (read.some((each) => mine.has(each))) return "own";
    return read.length > 0 ? "other" : "unknown";
}

/** Esc pressed twice within a second. */
export function escTwice(presses: readonly number[], now: number): { stop: boolean; presses: number[]; } {
    const kept = [...presses.filter((at) => now - at < 1_000), now];
    return kept.length >= 2 ? { stop: true, presses: [] } : { stop: false, presses: kept };
}

/**
 * Whether somebody used the mouse or keyboard since Polar last did: the system
 * saw input newer than Polar's own, and recently.
 */
export function personActive(idleMs: number, sinceOwnInputMs: number, quietMs: number): boolean {
    return idleMs < quietMs && idleMs < sinceOwnInputMs - 300;
}

const escapeHtml = (value: string) =>
    value.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!);

/** A mark in this computer's pixels, relative to the drawing window. */
export type DrawnMark =
    | { readonly kind: "arrow"; readonly from: { x: number; y: number; }; readonly to: { x: number; y: number; }; readonly text?: string | undefined; }
    | { readonly kind: "box" | "highlight"; readonly at: { x: number; y: number; }; readonly width: number; readonly height: number; readonly text?: string | undefined; }
    | { readonly kind: "draw"; readonly points: readonly { x: number; y: number; }[]; }
    | { readonly kind: "text"; readonly at: { x: number; y: number; }; readonly text: string; };

/** The marks as one page of SVG with no script and nothing loaded. */
export function marksHtml(marks: readonly DrawnMark[]): string {
    const color = "#7c5cff";
    const label = (x: number, y: number, value: string | undefined) =>
        value ? `<text x="${x}" y="${Math.max(16, y)}" fill="#fff" stroke="#1b1433" stroke-width="4" paint-order="stroke" font-size="16" font-weight="600">${escapeHtml(value)}</text>` : "";
    const shapes = marks.map((mark) => {
        switch (mark.kind) {
            case "arrow":
                return `<line x1="${mark.from.x}" y1="${mark.from.y}" x2="${mark.to.x}" y2="${mark.to.y}" stroke="${color}" stroke-width="4" marker-end="url(#head)"/>${label(mark.from.x, mark.from.y - 8, mark.text)}`;
            case "box":
            case "highlight":
                return `<rect x="${mark.at.x}" y="${mark.at.y}" width="${mark.width}" height="${mark.height}" rx="6" stroke="${color}" stroke-width="3" fill="${mark.kind === "highlight" ? color : "none"}" fill-opacity="0.25"/>${label(mark.at.x, mark.at.y - 8, mark.text)}`;
            case "draw":
                return `<polyline points="${mark.points.map((point) => `${point.x},${point.y}`).join(" ")}" fill="none" stroke="${color}" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/>`;
            case "text":
                return label(mark.at.x, mark.at.y, mark.text);
        }
    });
    return [
        "<!doctype html><html><head><meta charset=\"utf-8\">",
        "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'unsafe-inline'\">",
        "<style>html,body{margin:0;overflow:hidden;background:transparent;font-family:system-ui,sans-serif}svg{display:block;width:100vw;height:100vh}</style></head><body><svg>",
        `<defs><marker id="head" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto"><path d="M0 0L10 5L0 10z" fill="${color}"/></marker></defs>`,
        ...shapes,
        "</svg></body></html>"
    ].join("");
}

/** A button of a local panel: a link the window catches, never followed. */
export interface PanelButton {
    readonly action: string;
    readonly label: string;
    readonly primary?: boolean;
}

export interface PanelRow {
    readonly label: string;
    readonly detail?: string;
    readonly buttons: readonly PanelButton[];
}

/** The scheme a panel's buttons use. */
export const PANEL_SCHEME = "polaris-computer:";

/** A small window of this computer's own - the consent prompt and the settings -
 *  as a page with no script: the server's page can neither see nor press it. */
export function panelHtml(title: string, body: string, rows: readonly PanelRow[], buttons: readonly PanelButton[]): string {
    const button = (each: PanelButton) => `<a class="${each.primary ? "p" : ""}" href="${PANEL_SCHEME}${escapeHtml(each.action)}">${escapeHtml(each.label)}</a>`;
    return [
        "<!doctype html><html><head><meta charset=\"utf-8\">",
        "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'unsafe-inline'\">",
        "<style>:root{color-scheme:light dark}body{margin:0;padding:20px;font:14px system-ui,sans-serif;background:Canvas;color:CanvasText;-webkit-user-select:none}",
        "h1{font-size:16px;margin:0 0 6px}p{margin:0 0 14px;opacity:.75;line-height:1.4}",
        "ul{list-style:none;margin:0 0 14px;padding:0}li{display:flex;flex-wrap:wrap;gap:8px;align-items:center;padding:8px 0;border-top:1px solid color-mix(in srgb,CanvasText 14%,transparent)}",
        ".n{flex:1 1 180px;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.d{display:block;font-size:12px;opacity:.6;overflow:hidden;text-overflow:ellipsis}",
        "nav{display:flex;flex-wrap:wrap;gap:8px;justify-content:flex-end}a{display:inline-block;padding:6px 14px;border-radius:8px;text-decoration:none;color:inherit;border:1px solid color-mix(in srgb,CanvasText 22%,transparent)}",
        "a.p{background:#6d4aff;border-color:#6d4aff;color:#fff}</style></head><body>",
        `<h1>${escapeHtml(title)}</h1><p>${escapeHtml(body)}</p>`,
        rows.length
            ? `<ul>${rows.map((row) => `<li><span class="n" title="${escapeHtml(row.label)}">${escapeHtml(row.label)}${row.detail ? `<span class="d" title="${escapeHtml(row.detail)}">${escapeHtml(row.detail)}</span>` : ""}</span>${row.buttons.map(button).join("")}</li>`).join("")}</ul>`
            : "",
        `<nav>${buttons.map(button).join("")}</nav></body></html>`
    ].join("");
}
