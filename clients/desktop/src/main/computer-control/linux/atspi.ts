/**
 * What a window holds on Linux, from the desktop's accessibility bus (AT-SPI).
 * An app is matched to a window by its process. A password field is known by its
 * role, and its value is never asked for.
 *
 * Interfaces and numbers: at-spi2-core (`xml/*.xml`, `atspi-constants.h`).
 */

import { Bus } from "./dbus";
import type * as view from "@/shared/computer-screen";

const ROLE_PASSWORD = 40;
const ROLE_ENTRY = 79;
const ROLE_TEXT = 61;
const ROLE_DOCUMENT_WEB = 95;

export const STATE_ACTIVE = 1;
const STATE_ENABLED = 8;
const STATE_FOCUSED = 12;
const STATE_SENSITIVE = 24;
const STATE_SHOWING = 25;

const MAX_VISITED = 1_200;
const MAX_LISTED = 400;
const WALK_MS = 3_000;

/** An object on the accessibility bus. */
export interface Node {
    readonly bus: string;
    readonly path: string;
}

export function hasState(words: readonly number[], state: number): boolean {
    return ((words[Math.floor(state / 32)] ?? 0) & (1 << (state % 32))) !== 0;
}

const node = (raw: unknown): Node => {
    const [bus, path] = raw as [string, string];
    return { bus, path };
};

const clipped = (text: unknown) => String(text ?? "").slice(0, 120);

export class Atspi {
    #focused: Node | null = null;

    private constructor(private readonly bus: Bus) {}

    get open(): boolean {
        return this.bus.open;
    }

    /** Null when the desktop runs no accessibility bus. */
    static async connect(session: Bus): Promise<Atspi | null> {
        try {
            const where = { destination: "org.a11y.Bus", path: "/org/a11y/bus" };
            const [address] = await session.call({ ...where, interface: "org.a11y.Bus", member: "GetAddress" });
            // Toolkits only describe their windows once somebody says they read them.
            await session
                .call({ ...where, interface: "org.freedesktop.DBus.Properties", member: "Set", signature: "ssv", body: ["org.a11y.Status", "IsEnabled", { type: "b", value: true }] })
                .catch(() => undefined);
            return new Atspi(await Bus.open(String(address)));
        } catch {
            return null;
        }
    }

    #call(at: Node, face: string, member: string, signature?: string, body?: unknown[]): Promise<unknown[]> {
        return this.bus.call({ destination: at.bus, path: at.path, interface: `org.a11y.atspi.${face}`, member, ...(signature ? { signature, body: body! } : {}) });
    }

    async #property(at: Node, face: string, name: string): Promise<unknown> {
        const [value] = await this.bus.call({ destination: at.bus, path: at.path, interface: "org.freedesktop.DBus.Properties", member: "Get", signature: "ss", body: [`org.a11y.atspi.${face}`, name] });
        return value;
    }

    async #children(at: Node): Promise<Node[]> {
        const [children] = await this.#call(at, "Accessible", "GetChildren");
        return (children as unknown[]).slice(0, 300).map(node);
    }

    async #states(at: Node): Promise<number[]> {
        return (await this.#call(at, "Accessible", "GetState"))[0] as number[];
    }

    async #role(at: Node): Promise<number> {
        return (await this.#call(at, "Accessible", "GetRole"))[0] as number;
    }

    async apps(): Promise<(Node & { pid: number; })[]> {
        const registry = { bus: "org.a11y.atspi.Registry", path: "/org/a11y/atspi/accessible/root" };
        const found: (Node & { pid: number; })[] = [];
        for (const app of await this.#children(registry)) {
            const [pid] = await this.bus
                .call({ destination: "org.freedesktop.DBus", path: "/org/freedesktop/DBus", interface: "org.freedesktop.DBus", member: "GetConnectionUnixProcessID", signature: "s", body: [app.bus] })
                .catch(() => [0]);
            found.push({ ...app, pid: Number(pid) });
        }
        return found;
    }

    /** The top window of a process: the one of that title, else the active one. */
    async frame(pid: number, title: string): Promise<Node | null> {
        const app = (await this.apps()).find((each) => each.pid === pid);
        if (!app) return null;
        const frames = await this.#children(app);
        for (const frame of frames) if ((await this.#property(frame, "Accessible", "Name").catch(() => "")) === title) return frame;
        for (const frame of frames) if (hasState(await this.#states(frame).catch(() => []), STATE_ACTIVE)) return frame;
        return frames.length === 1 ? frames[0]! : null;
    }

    /** The active window of any app, where the display cannot say (Wayland). */
    async activeWindow(): Promise<{ pid: number; title: string; } | null> {
        for (const app of await this.apps()) {
            for (const frame of await this.#children(app).catch(() => [] as Node[])) {
                if (!hasState(await this.#states(frame).catch(() => []), STATE_ACTIVE)) continue;
                return { pid: app.pid, title: clipped(await this.#property(frame, "Accessible", "Name").catch(() => "")) };
            }
        }
        return null;
    }

    /** Depth first over what is showing, bounded in visits and in time. */
    async #walk(root: Node, visit: (at: Node, states: number[]) => Promise<boolean>): Promise<void> {
        const stack = [root];
        const end = Date.now() + WALK_MS;
        for (let visited = 0; stack.length && visited < MAX_VISITED && Date.now() < end; visited += 1) {
            const next = stack.pop()!;
            const states = await this.#states(next).catch(() => null);
            if (!states || (next !== root && !hasState(states, STATE_SHOWING))) continue;
            if (!(await visit(next, states))) return;
            stack.push(...(await this.#children(next).catch(() => [] as Node[])).reverse());
        }
    }

    async tree(frame: Node): Promise<view.EyeElement[]> {
        const found: view.EyeElement[] = [];
        await this.#walk(frame, async (at, states) => {
            const extents = await this.#call(at, "Component", "GetExtents", "u", [0]).catch(() => null);
            if (!extents) return true;
            const [x, y, width, height] = extents[0] as [number, number, number, number];
            if (width < 2 || height < 2) return true;
            const role = await this.#role(at);
            const password = role === ROLE_PASSWORD;
            const name = clipped(await this.#property(at, "Accessible", "Name").catch(() => ""));
            let value = "";
            // The value of a password field is never asked for.
            if (role === ROLE_ENTRY || role === ROLE_TEXT) {
                const count = Number(await this.#property(at, "Text", "CharacterCount").catch(() => 0));
                if (count > 0) value = clipped((await this.#call(at, "Text", "GetText", "ii", [0, Math.min(count, 120)]).catch(() => [""]))[0]);
            }
            const type = password ? "password text" : clipped((await this.#call(at, "Accessible", "GetRoleName").catch(() => [""]))[0]);
            if (password || name || value || !["panel", "filler", "unknown", "section", "redundant object"].includes(type))
                found.push({ type, name, value, bounds: { x, y, width, height }, password, enabled: hasState(states, STATE_ENABLED) || hasState(states, STATE_SENSITIVE) });
            return found.length < MAX_LISTED;
        });
        return found;
    }

    async #describe(at: Node): Promise<{ role: string; name: string; password: boolean; }> {
        const password = (await this.#role(at)) === ROLE_PASSWORD;
        return {
            password,
            role: password ? "password text" : clipped((await this.#call(at, "Accessible", "GetRoleName"))[0]),
            name: clipped(await this.#property(at, "Accessible", "Name").catch(() => ""))
        };
    }

    /** What has the keyboard in a window; the last one found is asked first. */
    async focused(frame: Node): Promise<{ role: string; name: string; password: boolean; } | null> {
        const last = this.#focused;
        if (last && last.bus === frame.bus && hasState(await this.#states(last).catch(() => []), STATE_FOCUSED)) return this.#describe(last);
        this.#focused = null;
        await this.#walk(frame, async (at, states) => {
            if (at !== frame && hasState(states, STATE_FOCUSED)) this.#focused = at;
            return this.#focused === null;
        });
        return this.#focused ? this.#describe(this.#focused) : null;
    }

    /** The addresses of the web documents a window shows. */
    async urls(frame: Node): Promise<string[]> {
        const found: string[] = [];
        await this.#walk(frame, async (at) => {
            if ((await this.#role(at).catch(() => 0)) !== ROLE_DOCUMENT_WEB) return true;
            const [url] = await this.#call(at, "Document", "GetAttributeValue", "s", ["DocURL"]).catch(() => [""]);
            if (url) found.push(String(url).slice(0, 300));
            return found.length < 10;
        });
        return found;
    }

    close(): void {
        this.bus.close();
    }
}
