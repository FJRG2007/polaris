/**
 * Which family a controller belongs to, from what the browser says in
 * `Gamepad.id`, and what its buttons are called. Vendor and product ids are the
 * ones SDL_GameControllerDB (github.com/mdqinc/SDL_GameControllerDB) and
 * Chromium's `gamepad_id_list.cc` record for these pads. Kept free of imports:
 * the New York engine bundles it too.
 */

export const FAMILIES = ["xbox", "playstation", "nintendo", "joycon", "generic"] as const;
export type Family = (typeof FAMILIES)[number];

/** The W3C standard layout's button count. */
export const BUTTON_COUNT = 17;

/**
 * Vendor and product from the forms browsers use: Chromium (and Android's
 * WebView) end the id with "Vendor: 054c Product: 09cc"; Firefox starts it with
 * "054c-09cc-". Safari gives the name alone.
 */
export function parseGamepadId(id: string): { vendor: string; product: string } | null {
    const found =
        /vendor:\s*([0-9a-f]{1,4})\s+product:\s*([0-9a-f]{1,4})/i.exec(id) ??
        /^([0-9a-f]{1,4})-([0-9a-f]{1,4})-/i.exec(id);
    if (!found) return null;
    const pad = (part: string) => part.toLowerCase().padStart(4, "0");
    return { vendor: pad(found[1]!), product: pad(found[2]!) };
}

/** A single Joy-Con (L, R and the Switch 2 pair), held sideways. */
const SINGLE_JOYCONS = new Set(["2006", "2007", "2066", "2067"]);

export function detectFamily(id: string): Family {
    const ids = parseGamepadId(id);
    if (ids?.vendor === "057e") {
        if (SINGLE_JOYCONS.has(ids.product)) return "joycon";
        // Pro Controller, and the pair Chromium joins as "Joy-Con L+R" (or docked in the grip)
        if (ids.product === "2009" || ids.product === "200e") return "nintendo";
        return "generic";
    }
    if (ids?.vendor === "054c") return "playstation";
    if (ids?.vendor === "045e") return "xbox";
    // Third-party pads and Safari: by name
    if (/joy-?con\s*\(?[lr]\)?(?![+/a-z])/i.test(id)) return "joycon";
    if (/nintendo|switch|joy-?con|^pro controller\b/i.test(id)) return "nintendo";
    if (/playstation|dualsense|dualshock|\bps[345]\b/i.test(id)) return "playstation";
    if (/xbox|x-?input|x-box/i.test(id)) return "xbox";
    return "generic";
}

/** A pad's name for the screen, without the vendor and product codes. */
export function padName(id: string): string {
    return String(id || "")
        .replace(/\s*\((?:STANDARD GAMEPAD\s*)?Vendor: [0-9a-f]+ Product: [0-9a-f]+\)\s*/gi, " ")
        .replace(/\s*\((?:XInput )?STANDARD GAMEPAD\)\s*/gi, " ")
        .replace(/^[0-9a-f]{1,4}-[0-9a-f]{1,4}-/i, "")
        .replace(/\s+Extended Gamepad$/i, "")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 48);
}

export type Shape = "cross" | "circle" | "square" | "triangle";
export type Direction = "up" | "down" | "left" | "right";

/** What a button shows: text printed on it, or a shape or arrow drawn for it
 *  (and named in the reader's language). */
export type ButtonLabel =
    | { kind: "text"; text: string }
    | { kind: "shape"; shape: Shape }
    | { kind: "arrow"; direction: Direction }
    | { kind: "position"; direction: Direction };

const text = (value: string): ButtonLabel => ({ kind: "text", text: value });
const texts = (...values: string[]) => values.map(text);
const DPAD: Direction[] = ["up", "down", "left", "right"];

const XBOX = texts("A", "B", "X", "Y", "LB", "RB", "LT", "RT", "View", "Menu", "LS", "RS");
const PLAYSTATION: ButtonLabel[] = [
    ...(["cross", "circle", "square", "triangle"] as const).map(
        (shape): ButtonLabel => ({ kind: "shape", shape })
    ),
    ...texts("L1", "R1", "L2", "R2", "Share", "Options", "L3", "R3")
];
// Browsers map Nintendo pads by position, so the bottom button (standard 0) is the one printed B
const NINTENDO = texts("B", "A", "Y", "X", "L", "R", "ZL", "ZR", "-", "+", "LS", "RS");
// One Joy-Con held sideways: what is printed does not line up with where it sits
const JOYCON: ButtonLabel[] = [
    ...(["down", "right", "left", "up"] as const).map(
        (direction): ButtonLabel => ({ kind: "position", direction })
    ),
    ...texts("SL", "SR", "ZL", "ZR", "-", "+", "LS", "RS")
];
const TABLES: Record<Family, ButtonLabel[]> = {
    xbox: XBOX,
    playstation: PLAYSTATION,
    nintendo: NINTENDO,
    joycon: JOYCON,
    generic: XBOX
};

export function buttonLabel(family: Family, index: number): ButtonLabel {
    if (index >= 12 && index <= 15) return { kind: "arrow", direction: DPAD[index - 12]! };
    return TABLES[family][index] ?? text("Home");
}

/** The buttons that confirm and go back, as each family's own menus have them:
 *  Nintendo confirms with A, which sits on the right. */
export function menuButtons(family: Family): { confirm: number; back: number } {
    return family === "nintendo" ? { confirm: 1, back: 0 } : { confirm: 0, back: 1 };
}
