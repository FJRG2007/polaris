/**
 * The settings screen, loaded as the Stream Deck app loads it, signs what it
 * sends with its own id. The app drops a message signed with the action's id
 * ("from the wrong context"), which left Connect and the timer's fields doing
 * nothing at all.
 */

import { JSDOM } from "jsdom";
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

const UI = join(__dirname, "..", "io.github.fjrg2007.polaris.sdPlugin", "ui");

type Sent = { event: string; action?: string; context?: string; payload?: Record<string, unknown> };

function openScreen(screen: "key" | "timer" | "folder") {
    const dom = new JSDOM(
        `<!doctype html><body data-screen="${screen}"><main id="root"></main></body>`,
        {
            runScripts: "outside-only"
        }
    );
    const sent: Sent[] = [];
    const listeners = new Map<string, (event: { data?: string }) => void>();
    class FakeSocket {
        static OPEN = 1;
        readyState = 1;
        addEventListener(type: string, listener: (event: { data?: string }) => void) {
            listeners.set(type, listener);
        }
        send(text: string) {
            sent.push(JSON.parse(text) as Sent);
        }
    }
    Object.assign(dom.window, { WebSocket: FakeSocket });
    // The repository's own two scripts, in the order the page loads them.
    dom.window.eval(readFileSync(join(UI, "words.js"), "utf8"));
    dom.window.eval(readFileSync(join(UI, "pi.js"), "utf8"));
    const action = `io.github.fjrg2007.polaris.${screen}`;
    (
        dom.window as unknown as { connectElgatoStreamDeckSocket: (...args: unknown[]) => void }
    ).connectElgatoStreamDeckSocket(
        1234,
        "inspector-id",
        "registerPropertyInspector",
        JSON.stringify({ application: { language: "en" } }),
        JSON.stringify({ action, context: "action-id", payload: { settings: {} } })
    );
    listeners.get("open")?.({});
    return { dom, sent, listeners, action };
}

describe("the settings screen", () => {
    it("says what the folder key does, and asks nothing", () => {
        const { dom } = openScreen("folder");
        const root = dom.window.document.getElementById("root")!;
        expect(root.textContent).toContain("this same key brings you back");
        expect(root.querySelector("input, button")).toBeNull();
    });

    it("signs Connect with its own id, not the action's", () => {
        const { dom, sent, action, listeners } = openScreen("key");
        // What the plugin answers the screen's hello with.
        listeners.get("message")?.({
            data: JSON.stringify({
                event: "sendToPropertyInspector",
                payload: {
                    type: "status",
                    link: "unset",
                    address: null,
                    account: null,
                    connecting: { phase: "idle" },
                    update: null,
                    catalogue: []
                }
            })
        });
        const input = dom.window.document.querySelector("input");
        input.value = "polaris.example.com";
        input.dispatchEvent(new dom.window.Event("input"));
        const button = [...dom.window.document.querySelectorAll("button")].find((b) => !b.disabled);
        button?.click();

        const connect = sent.find((message) => message.payload?.type === "connect");
        expect(connect).toMatchObject({
            event: "sendToPlugin",
            action,
            context: "inspector-id",
            payload: { type: "connect", address: "polaris.example.com" }
        });
        for (const message of sent.filter((entry) => entry.event !== "registerPropertyInspector")) {
            expect(message.context).toBe("inspector-id");
        }
    });

    it("says when the deck is on its local network address", () => {
        const { dom, listeners } = openScreen("key");
        const tell = (local: boolean) =>
            listeners.get("message")?.({
                data: JSON.stringify({
                    event: "sendToPropertyInspector",
                    payload: {
                        type: "status",
                        link: "online",
                        address: "https://polaris.example.com",
                        account: "Ada",
                        local,
                        connecting: { phase: "idle" },
                        update: null,
                        catalogue: []
                    }
                })
            });
        tell(false);
        expect(dom.window.document.body.textContent).not.toContain(
            "Using your local network address"
        );
        tell(true);
        expect(dom.window.document.body.textContent).toContain("Using your local network address");
    });

    function showUpdate(update: Record<string, unknown>) {
        const opened = openScreen("key");
        opened.listeners.get("message")?.({
            data: JSON.stringify({
                event: "sendToPropertyInspector",
                payload: {
                    type: "status",
                    link: "online",
                    address: "https://polaris.example.com",
                    account: "Ada",
                    connecting: { phase: "idle" },
                    update: {
                        version: "9.9.9",
                        url: "https://polaris.example.com/account/downloads",
                        ...update
                    },
                    catalogue: []
                }
            })
        });
        const text = opened.dom.window.document.body.textContent ?? "";
        const buttons = [...opened.dom.window.document.querySelectorAll("button")].map(
            (b) => b.textContent
        );
        return { ...opened, text, buttons };
    }

    it("offers Update now to a copy the install line put in, and asks the plugin for it", () => {
        const { dom, sent, text } = showUpdate({ now: true, updating: "idle" });
        expect(text).toContain("installs itself within the hour, or now");
        const button = [...dom.window.document.querySelectorAll("button")].find(
            (b) => b.textContent === "Update now"
        );
        button?.click();
        expect(sent.find((message) => message.payload?.type === "updateNow")).toMatchObject({
            event: "sendToPlugin",
            context: "inspector-id"
        });
    });

    it("sends a copy opened from a file to Downloads, and says when updating is under way or failed", () => {
        expect(showUpdate({ now: false, updating: "idle" }).buttons).toContain("Open Downloads");
        const started = showUpdate({ now: true, updating: "started" });
        expect(started.text).toContain("closes and opens again");
        expect(started.buttons).not.toContain("Update now");
        expect(showUpdate({ now: true, updating: "failed" }).buttons).toContain("Open Downloads");
    });

    it("saves a new timer length signed with its own id", async () => {
        const { dom, sent, action } = openScreen("timer");
        const minutes = dom.window.document.querySelector('input[type="number"]');
        minutes.value = "12";
        minutes.dispatchEvent(new dom.window.Event("input"));
        // Saved a moment after the last keystroke.
        await new Promise((resolve) => setTimeout(resolve, 400));

        expect(sent.find((message) => message.event === "setSettings")).toMatchObject({
            action,
            context: "inspector-id",
            payload: { minutes: 12 }
        });
    });

    it("lists Polaris's timers as soon as the source is switched to Polaris", () => {
        const { dom, sent, listeners } = openScreen("timer");
        listeners.get("message")?.({
            data: JSON.stringify({
                event: "sendToPropertyInspector",
                payload: {
                    type: "status",
                    link: "online",
                    address: "https://polaris.example.com",
                    account: "Ana",
                    connecting: { phase: "idle" },
                    update: null,
                    catalogue: [
                        {
                            id: "calendar.timer",
                            kind: "toggle",
                            area: "tools",
                            label: "Calendar timer",
                            icon: "timer",
                            live: true,
                            options: [
                                {
                                    name: "timer",
                                    type: "choice",
                                    label: "Timer",
                                    required: true,
                                    choices: [
                                        { value: "new", label: "A new timer" },
                                        { value: "focus", label: "Focus cycle" },
                                        { value: "t1", label: "Tea" }
                                    ]
                                }
                            ]
                        }
                    ]
                }
            })
        });
        const document = dom.window.document;
        const source = document.querySelector("select") as InstanceType<
            typeof dom.window.HTMLSelectElement
        >;
        source.value = "polaris";
        source.dispatchEvent(new dom.window.Event("change"));
        // Nothing comes back from the app: the screen draws the Polaris fields itself.
        const options = [...document.querySelectorAll("select option")].map(
            (option) => option.textContent
        );
        expect(options).toEqual(expect.arrayContaining(["A new timer", "Focus cycle", "Tea"]));
        expect(
            sent.filter((message) => message.event === "setSettings").at(-1)?.payload
        ).toMatchObject({
            source: "polaris"
        });

        // Picking one of the account's timers drops the new timer's name field.
        expect(document.querySelector('input[type="text"]')).not.toBeNull();
        const timer = document.querySelectorAll("select")[1] as InstanceType<
            typeof dom.window.HTMLSelectElement
        >;
        timer.value = "t1";
        timer.dispatchEvent(new dom.window.Event("change"));
        expect(document.querySelector('input[type="text"]')).toBeNull();
    });

    it("says it is reading the connection instead of drawing nothing before the plugin answers", () => {
        const { dom } = openScreen("timer");
        const document = dom.window.document;
        const source = document.querySelector("select") as InstanceType<typeof dom.window.HTMLSelectElement>;
        source.value = "polaris";
        source.dispatchEvent(new dom.window.Event("change"));
        expect(document.getElementById("root")!.textContent).toContain("Reading the deck's connection");
    });

    it("offers Reconnect where a timer needs the deck connected again, and reconnects to the same address", () => {
        const { dom, sent, listeners } = openScreen("timer");
        const status = (connecting: Record<string, unknown>) =>
            listeners.get("message")?.({
                data: JSON.stringify({
                    event: "sendToPropertyInspector",
                    payload: {
                        type: "status",
                        link: "online",
                        address: "https://polaris.example.com",
                        account: "Ana",
                        connecting,
                        update: null,
                        catalogue: [],
                        locked: [
                            {
                                id: "calendar.timer",
                                label: "Calendar timer",
                                message: "Reconnect this deck to allow: See upcoming calendar events."
                            }
                        ]
                    }
                })
            });
        status({ phase: "idle" });
        const document = dom.window.document;
        const source = document.querySelector("select") as InstanceType<typeof dom.window.HTMLSelectElement>;
        source.value = "polaris";
        source.dispatchEvent(new dom.window.Event("change"));
        expect(document.getElementById("root")!.textContent).toContain("See upcoming calendar events");

        const button = [...document.querySelectorAll("button")].find((b) => b.textContent === "Reconnect");
        expect(button).toBeDefined();
        button!.click();
        expect(sent.find((message) => message.payload?.type === "connect")?.payload).toEqual({
            type: "connect",
            address: "https://polaris.example.com"
        });

        // While it waits for approval the timer screen shows the code, not the old notice.
        status({ phase: "waiting", userCode: "ABCD-EFGH", url: "https://polaris.example.com/deck/approve" });
        expect(document.getElementById("root")!.textContent).toContain("ABCD-EFGH");
    });

    it("draws more presses for a key and saves a double press with its window", () => {
        const { dom, sent, listeners } = openScreen("key");
        const fan = (id: string, label: string, kind = "run") => ({
            id,
            kind,
            area: "places",
            label,
            icon: "fan",
            live: false,
            options: []
        });
        const status = (catalogue: unknown[]) =>
            listeners.get("message")?.({
                data: JSON.stringify({
                    event: "sendToPropertyInspector",
                    payload: {
                        type: "status",
                        link: "online",
                        address: "https://polaris.example.com",
                        account: "Ana",
                        connecting: { phase: "idle" },
                        update: null,
                        catalogue
                    }
                })
            });
        status([
            fan("fan.on", "Fan on"),
            fan("fan.off", "Fan off"),
            fan("door", "<img onerror=x>")
        ]);
        listeners.get("message")?.({
            data: JSON.stringify({
                event: "didReceiveSettings",
                context: "action-id",
                payload: { settings: { action: "fan.on" } }
            })
        });
        const document = dom.window.document;
        const double = document.querySelector('select[data-binding="double"]') as InstanceType<
            typeof dom.window.HTMLSelectElement
        >;
        expect(double).not.toBeNull();
        expect(document.querySelector('select[data-binding="alternate"]')).not.toBeNull();
        expect(document.querySelector('input[data-window="doubleMs"]')).toBeNull();
        // A label from Polaris stays text.
        expect(document.querySelector("img")).toBeNull();

        double.value = "fan.off";
        double.dispatchEvent(new dom.window.Event("change"));
        const saved = sent.filter((message) => message.event === "setSettings").at(-1);
        expect(saved?.payload).toMatchObject({ action: "fan.on", double: { action: "fan.off" } });
        const window = document.querySelector('input[data-window="doubleMs"]') as InstanceType<
            typeof dom.window.HTMLInputElement
        >;
        expect(window.value).toBe("300");

        // A real toggle offers nothing to alternate.
        status([fan("fan.on", "Fan", "toggle"), fan("fan.off", "Fan off")]);
        expect(document.querySelector('select[data-binding="alternate"]')).toBeNull();
        expect(document.querySelector(".gestures")?.textContent).toContain(
            "already switches on and off"
        );
    });

    it("picks several devices for one key, with a search, saved as a comma-separated list", () => {
        const { dom, sent, listeners } = openScreen("key");
        const entry = {
            id: "places.devices-switch",
            kind: "toggle",
            area: "places",
            label: "Switch several devices",
            icon: "power",
            live: true,
            options: [
                {
                    name: "deviceIds",
                    type: "choice",
                    multiple: true,
                    label: "Devices",
                    required: true,
                    choices: [
                        { value: "a", label: "Living room lamp" },
                        { value: "b", label: "Kitchen" },
                        { value: "c", label: "<b>Garage</b>" }
                    ]
                }
            ]
        };
        listeners.get("message")?.({
            data: JSON.stringify({
                event: "sendToPropertyInspector",
                payload: {
                    type: "status",
                    link: "online",
                    address: "https://polaris.example.com",
                    account: "Ana",
                    connecting: { phase: "idle" },
                    update: null,
                    catalogue: [entry]
                }
            })
        });
        listeners.get("message")?.({
            data: JSON.stringify({
                event: "didReceiveSettings",
                context: "action-id",
                payload: { settings: { action: entry.id, options: { deviceIds: "b" } } }
            })
        });
        const document = dom.window.document;
        const boxes = [...document.querySelectorAll(".multi-item input")] as InstanceType<
            typeof dom.window.HTMLInputElement
        >[];
        expect(boxes.map((box) => box.checked)).toEqual([false, true, false]);
        // A label from Polaris stays text.
        expect(document.querySelector(".multi b")).toBeNull();

        vi.useFakeTimers();
        boxes[0]!.checked = true;
        boxes[0]!.dispatchEvent(new dom.window.Event("change"));
        vi.advanceTimersByTime(400);
        vi.useRealTimers();
        const saved = sent.filter((message) => message.event === "setSettings").at(-1);
        const list = String((saved?.payload as { options: { deviceIds: string } }).options.deviceIds);
        expect(list.split(",").sort()).toEqual(["a", "b"]);
        const search = document.querySelector(".multi input[type=search]") as InstanceType<
            typeof dom.window.HTMLInputElement
        >;
        search.value = "kit";
        search.dispatchEvent(new dom.window.Event("input"));
        const shown = [...document.querySelectorAll(".multi-item")].filter(
            (item) => !(item as HTMLElement).hidden
        );
        expect(shown.map((item) => item.textContent)).toEqual(["Kitchen"]);
    });
});
