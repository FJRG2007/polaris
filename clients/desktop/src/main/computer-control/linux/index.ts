/**
 * Linux under X11: windows and pixels from the display, what a window holds from
 * the accessibility bus, input through XTEST, and the person's own input told
 * apart by XInput. Under Wayland nothing can say which window is where, so Polar
 * is not given control there (`support.ts`); the window in front can still be
 * read, as text, for a person who sends it.
 */

import { Bus } from "./dbus";
import * as keys from "./keys";
import { Atspi } from "./atspi";
import { join } from "node:path";
import { homedir } from "node:os";
import { desktopApps } from "./apps";
import { spawn } from "node:child_process";
import { readlink } from "node:fs/promises";
import type { Eye, Hands } from "../engine";
import type { ComputerSystem } from "../system";
import { compose, type Encode } from "../pixels";
import type * as view from "@/shared/computer-screen";
import { X11, RAW_KEY_PRESS, type XWindowGeometry } from "./x11";
import { HeldInput, type ControlInput } from "@/shared/remote-control";

export interface LinuxDeps {
    readonly onEscape: () => void;
    readonly onLost: () => void;
    readonly encode: Encode;
    /** Programs of Polaris itself, whose click-through drawing is not a window. */
    readonly own: readonly string[];
}

/** Keycode of Escape: evdev 1, plus eight. */
const ESCAPE = 9;
const SHIFT = 50;

async function programOf(pid: number | undefined): Promise<string> {
    if (!pid) return "";
    return readlink(`/proc/${pid}/exe`).then((path) => path.replace(/ \(deleted\)$/, ""), () => "");
}

function startApps() {
    const data = (process.env["XDG_DATA_DIRS"] || "/usr/local/share:/usr/share").split(":").filter(Boolean);
    const own = process.env["XDG_DATA_HOME"] || join(homedir(), ".local/share");
    const flatpak = [join(own, "flatpak/exports/share"), "/var/lib/flatpak/exports/share"];
    return desktopApps([...new Set([own, ...data, ...flatpak])].map((folder) => join(folder, "applications")));
}

const launch = async (shortcut: string) => {
    spawn("gio", ["launch", shortcut], { windowsHide: true, detached: true, stdio: "ignore" }).on("error", () => undefined).unref();
};

const sessionBus = async (): Promise<Bus | null> => {
    const address = process.env["DBUS_SESSION_BUS_ADDRESS"] || (process.env["XDG_RUNTIME_DIR"] ? `unix:path=${process.env["XDG_RUNTIME_DIR"]}/bus` : "");
    return address ? Bus.open(address).catch(() => null) : null;
};

export async function hasAccessibilityBus(): Promise<boolean> {
    const session = await sessionBus();
    const tree = session ? await Atspi.connect(session) : null;
    tree?.close();
    session?.close();
    return tree !== null;
}

/** The desktop's own screen lock, by the interface GNOME, KDE and the rest answer. */
async function screenLocked(session: Bus | null): Promise<boolean> {
    for (const [destination, path] of [["org.freedesktop.ScreenSaver", "/org/freedesktop/ScreenSaver"], ["org.gnome.ScreenSaver", "/org/gnome/ScreenSaver"]] as const) {
        const answer = await session?.call({ destination, path, interface: destination, member: "GetActive" }).catch(() => null);
        if (answer) return answer[0] === true;
    }
    return false;
}

export function linuxSystem(deps: LinuxDeps): ComputerSystem {
    let display: Promise<{ x: X11; injected: ReadonlySet<number>; }> | null = null;
    let session: Promise<Bus | null> | null = null;
    let reader: Promise<Atspi | null> | null = null;
    let lastPerson = 0;
    /** What each listed window is, so its tree and address can be found. */
    let listed = new Map<number, { pid: number; title: string; }>();

    const shared = () => (session ??= sessionBus());
    const atspi = async () => {
        const known = await reader;
        if (known && !known.open) reader = null;
        reader ??= shared().then((bus) => (bus ? Atspi.connect(bus) : null));
        const found = await reader;
        if (!found) reader = null;
        return found;
    };
    const x11 = () =>
        (display ??= (async () => {
            const x = await X11.open();
            const injected = await x.watchInput();
            x.onRaw = (event) => {
                if (injected.has(event.source) || event.repeat) return;
                lastPerson = Date.now();
                if (event.type === RAW_KEY_PRESS && event.detail === ESCAPE) deps.onEscape();
            };
            x.onClose = () => {
                display = null;
                deps.onLost();
            };
            return { x, injected };
        })().catch((error: unknown) => {
            display = null;
            throw error;
        }));

    /** The app's own window inside the window manager's frame. */
    const client = async (x: X11, frame: number): Promise<number> => {
        let level = [frame];
        for (let depth = 0; depth < 4 && level.length; depth += 1) {
            for (const window of level) if (await x.property(window, "WM_STATE")) return window;
            level = (await Promise.all(level.slice(0, 20).map((window) => x.children(window)))).flat();
        }
        return frame;
    };

    const describe = async (x: X11, frame: number): Promise<(view.EyeWindow & { pid: number; }) | null> => {
        if (!(await x.viewable(frame))) return null;
        const outer = await x.geometry(frame);
        if (!outer || outer.width < 2 || outer.height < 2) return null;
        const window = await client(x, frame);
        const [pid] = await x.cardinals(window, "_NET_WM_PID");
        const path = await programOf(pid);
        const title = ((await x.property(window, "_NET_WM_NAME")) ?? (await x.property(window, "WM_NAME")))?.toString("utf8") ?? "";
        const className = (await x.property(window, "WM_CLASS"))?.toString("latin1").split("\0")[1] ?? "";
        // An app's invisible shadow is not its window: what shows through it is
        // somebody else's.
        const [left = 0, right = 0, top = 0, bottom = 0] = await x.cardinals(window, "_GTK_FRAME_EXTENTS");
        const through = await x.clickThrough(frame);
        return {
            handle: window,
            pid: pid ?? 0,
            path,
            title,
            className,
            bounds: { x: outer.x + left, y: outer.y + top, width: outer.width - left - right, height: outer.height - top - bottom },
            front: false,
            through,
            unseen: through && deps.own.includes(path)
        };
    };

    const windows = async (): Promise<view.EyeWindow[]> => {
        const { x } = await x11();
        const frames = (await x.children(x.root)).reverse().slice(0, 200);
        const found = (await Promise.all(frames.map((frame) => describe(x, frame).then((each) => (each ? { ...each, frame } : null))))).filter((each) => each !== null);
        const [declared] = await x.cardinals(x.root, "_NET_ACTIVE_WINDOW");
        const focus = declared || (await x.inputFocus());
        let front = found.find((each) => each.handle === focus || each.frame === focus);
        // With no window manager naming it, the focus can be the pointer's root.
        if (!front && !declared) {
            const at = await x.pointer();
            front = found.find(({ bounds }) => at.x >= bounds.x && at.y >= bounds.y && at.x < bounds.x + bounds.width && at.y < bounds.y + bounds.height);
        }
        listed = new Map(found.map((each) => [each.handle, { pid: each.pid, title: each.title }]));
        return found.map(({ frame: _frame, pid: _pid, ...each }) => ({ ...each, front: each.handle === front?.handle }));
    };

    const frameOf = async (handle: number) => {
        const window = listed.get(handle);
        const tree = await atspi();
        const frame = window && tree ? await tree.frame(window.pid, window.title) : null;
        return frame && tree ? { tree, frame } : null;
    };

    const eye: Eye = {
        windows,
        tree: async (handle) => {
            const found = await frameOf(handle);
            return found ? found.tree.tree(found.frame) : [];
        },
        capture: async (area, maxWidth, parts, masks) => {
            const { x } = await x11();
            const left = Math.max(0, area.x);
            const top = Math.max(0, area.y);
            const shown: XWindowGeometry = {
                x: left,
                y: top,
                width: Math.min(x.screenWidth, area.x + area.width) - left,
                height: Math.min(x.screenHeight, area.y + area.height) - top
            };
            if (shown.width < 1 || shown.height < 1) return null;
            const picture = compose([{ rect: shown, width: shown.width, height: shown.height, data: await x.image(shown) }], area, maxWidth, parts, masks);
            return picture ? deps.encode(picture, Math.min(maxWidth, area.width)) : null;
        },
        state: async () => {
            const { x } = await x11();
            const front = (await windows()).find((window) => window.front);
            // No bus, or one that fails: what cannot be read is a password field.
            let password = true;
            let focus: { role: string; name: string; } | null = null;
            try {
                if (await atspi()) {
                    const found = front ? await frameOf(front.handle) : null;
                    const focused = found ? await found.tree.focused(found.frame) : null;
                    password = focused?.password ?? false;
                    focus = focused ? { role: focused.role, name: focused.name } : null;
                }
            } catch {
                password = true;
            }
            const since = lastPerson ? Date.now() - lastPerson : 1_000_000_000;
            return {
                locked: await screenLocked(await shared()),
                idleMs: since,
                personMs: since,
                password,
                focus,
                cursor: await x.pointer(),
                screen: { x: 0, y: 0, width: x.screenWidth, height: x.screenHeight }
            };
        },
        focus: async (handle) => {
            const { x } = await x11();
            await x.activate(handle);
            await x.sync();
        },
        page: async (handle) => {
            const found = await frameOf(handle);
            return found ? found.tree.urls(found.frame) : [];
        }
    };

    const hands = (): Hands => {
        const held = new HeldInput();
        // Everything goes out one after another, in the order asked.
        let queue: Promise<unknown> = Promise.resolve();
        const later = <T>(step: (x: X11) => Promise<T>) => {
            const next = queue.then(async () => step((await x11()).x));
            queue = next.catch(() => deps.onLost());
            return next;
        };
        const layout = async (x: X11) => {
            const { keysyms, per } = await x.keyboard();
            return keys.layoutOf(keysyms, per, x.minKeycode);
        };
        const one = async (x: X11, event: ControlInput) => {
            if (event.t === "move") await x.fake(6, 0, Math.round(event.x), Math.round(event.y));
            else if (event.t === "button") await x.fake(event.down ? 4 : 5, event.b + 1);
            else if (event.t === "wheel") {
                // Buttons 4 and 5 scroll up and down, 6 and 7 left and right.
                for (const [amount, button] of [[event.dy, event.dy < 0 ? 4 : 5], [event.dx, event.dx < 0 ? 6 : 7]] as const) {
                    for (let notch = 0; notch < Math.abs(amount); notch += 1) {
                        await x.fake(4, button);
                        await x.fake(5, button);
                    }
                }
            } else {
                const code = keys.xKeycode(event.code, (await layout(x)).places);
                if (code !== null) await x.fake(event.down ? 2 : 3, code);
            }
        };
        const apply = (events: readonly ControlInput[]) => {
            for (const event of events) {
                held.note(event);
                void later((x) => one(x, event)).catch(() => undefined);
            }
        };
        const press = async (x: X11, code: number, shift: boolean) => {
            if (shift) await x.fake(2, SHIFT);
            await x.fake(2, code);
            await x.fake(3, code);
            if (shift) await x.fake(3, SHIFT);
        };
        const pause = () => new Promise((resolve) => setTimeout(resolve, 30));
        const release = () => apply(held.release());
        return {
            move: (atX, atY) => apply([{ t: "move", x: atX, y: atY }]),
            apply,
            type: async (text) => {
                await later(async (x) => {
                    const { places, spare } = await layout(x);
                    let borrowed = false;
                    for (const character of text) {
                        if (character === "\r") continue;
                        const symbol = keys.keysymOf(character);
                        const place = places.get(symbol);
                        if (place) {
                            await press(x, place.code, place.shift);
                            continue;
                        }
                        // Not on this layout: an unused key borrows the symbol.
                        x.mapKey(spare, symbol);
                        borrowed = true;
                        await x.sync();
                        await pause();
                        await press(x, spare, false);
                        await x.sync();
                        await pause();
                    }
                    if (borrowed) x.mapKey(spare, 0);
                    await x.sync();
                });
            },
            release,
            close: release
        };
    };

    return {
        eye: () => eye,
        hands,
        startApps,
        launch: (found) => launch(found.shortcut),
        close: () => {
            void display?.then(({ x }) => {
                x.onClose = () => undefined;
                x.close();
            }, () => undefined);
            void session?.then((bus) => bus?.close());
            void reader?.then((tree) => tree?.close());
        }
    };
}

/** Wayland: the window in front, as text, for a person who sends it. Nothing else. */
export function waylandSystem(): ComputerSystem {
    let session: Promise<Bus | null> | null = null;
    let reader: Promise<Atspi | null> | null = null;
    const atspi = async () => {
        const bus = await (session ??= sessionBus());
        return (reader ??= bus ? Atspi.connect(bus) : Promise.resolve(null));
    };
    let front: { pid: number; title: string; } | null = null;
    const eye: Eye = {
        windows: async () => {
            front = (await (await atspi())?.activeWindow()) ?? null;
            if (!front) return [];
            return [{ handle: 1, path: await programOf(front.pid), title: front.title, bounds: { x: 0, y: 0, width: 0, height: 0 }, front: true, through: false, unseen: false }];
        },
        tree: async () => {
            const tree = await atspi();
            const frame = front && tree ? await tree.frame(front.pid, front.title) : null;
            return frame && tree ? tree.tree(frame) : [];
        },
        capture: async () => null,
        state: async () => ({ locked: await screenLocked(await (session ??= sessionBus())), idleMs: 1_000_000_000, password: true, screen: { x: 0, y: 0, width: 0, height: 0 } }),
        focus: async () => undefined,
        page: async () => {
            const tree = await atspi();
            const frame = front && tree ? await tree.frame(front.pid, front.title) : null;
            return frame && tree ? tree.urls(frame) : [];
        }
    };
    return {
        eye: () => eye,
        hands: () => null,
        startApps: async () => [],
        launch: async () => undefined,
        close: () => {
            void session?.then((bus) => bus?.close());
            void reader?.then((tree) => tree?.close());
        }
    };
}
