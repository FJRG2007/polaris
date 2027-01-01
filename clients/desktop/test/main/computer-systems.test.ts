import { describe, expect, it } from "vitest";
import * as view from "@/shared/computer-screen";
import { standingOf } from "@/shared/computer-access";
import { compose } from "@/main/computer-control/pixels";
import { cookieFor, displayNumber } from "@/main/computer-control/linux/x11";
import { keysymOf, layoutOf, xKeycode } from "@/main/computer-control/linux/keys";
import { execProgram, parseDesktopEntry } from "@/main/computer-control/linux/apps";
import { supportOf, stopKey, type SupportFacts } from "@/main/computer-control/support";
import { callMessage, Reader, socketPath, splitSignature, Writer } from "@/main/computer-control/linux/dbus";

const rect = (x: number, y: number, width: number, height: number) => ({ x, y, width, height });

describe("the picture of macOS and Linux", () => {
    const frame = { rect: rect(0, 0, 4, 2), width: 4, height: 2, data: new Uint8Array(32).fill(200) };
    const lit = (data: Buffer) => Array.from({ length: data.length / 4 }, (_, at) => (data[at * 4] ? 1 : 0));

    it("draws only the allowed parts, and paints password fields over", () => {
        const picture = compose([frame], rect(0, 0, 4, 2), 4, [rect(0, 0, 2, 2)], [rect(0, 0, 1, 1)])!;
        expect([picture.width, picture.height]).toEqual([4, 2]);
        expect(lit(picture.data)).toEqual([0, 1, 0, 0, 1, 1, 0, 0]);
    });

    it("stays black with nothing allowed", () => {
        expect(lit(compose([frame], rect(0, 0, 4, 2), 4, [], [])!.data).every((each) => each === 0)).toBe(true);
    });
});

describe("support", () => {
    const facts = (patch: Partial<SupportFacts>): SupportFacts =>
        ({ platform: "linux", env: { DISPLAY: ":0" }, helper: true, accessibilityBus: true, screenRecording: true, accessibility: true, ...patch });

    it("refuses Wayland, even with an X display beside it", () => {
        expect(supportOf(facts({ env: { DISPLAY: ":0", WAYLAND_DISPLAY: "wayland-0" } }))).toEqual({ kind: "unsupported", reason: "wayland" });
        expect(supportOf(facts({}))).toEqual({ kind: "ready" });
        expect(supportOf(facts({ accessibilityBus: false }))).toEqual({ kind: "unsupported", reason: "no-accessibility" });
    });

    it("says which macOS permission is missing", () => {
        expect(supportOf(facts({ platform: "darwin", accessibility: false }))).toEqual({ kind: "permissions", missing: ["accessibility"] });
        expect(stopKey("darwin").accelerator).not.toContain("End");
    });
});

describe("each system's apps and keys", () => {
    it("asks every time for an interpreter or a starter on Linux", () => {
        for (const id of ["/usr/bin/python3.12", "/usr/bin/flatpak", "/usr/bin/bash"])
            expect(standingOf({ id, name: "" }, "linux")).toBe("each-time");
        expect(standingOf({ id: "/usr/bin/gedit", name: "" }, "linux")).toBe("normal");
    });

    it("knows a Mac browser by its bundle id", () => {
        expect(view.isBrowser("com.apple.safari")).toBe(true);
    });

    it("takes Command on a Mac only, and never a chord that leaves the window", () => {
        expect(view.chordEvents("cmd+s", "darwin")?.[0]).toEqual({ t: "key", code: "MetaLeft", down: true });
        expect(view.chordEvents("cmd+s")).toBeNull();
        for (const chord of ["cmd+space", "cmd+tab", "cmd+alt+escape", "cmd+shift+q"]) expect(view.chordEvents(chord, "darwin")).toBeNull();
    });

    it("finds a program in an Exec line", () => {
        expect(execProgram("env FOO=1 /usr/bin/app %U")).toBe("/usr/bin/app");
        expect(parseDesktopEntry("[Desktop Entry]\nType=Application\nName=Notes\nExec=notes\n[Desktop Action new]\nName=New\n")).toEqual({ name: "Notes", exec: "notes" });
        expect(parseDesktopEntry("[Desktop Entry]\nType=Application\nName=Hidden\nExec=x\nNoDisplay=true\n")).toBeNull();
    });

    it("names characters and finds a free key", () => {
        expect([keysymOf("a"), keysymOf("\n"), keysymOf("€")]).toEqual([0x61, 0xff0d, 0x010020ac]);
        const { places, spare } = layoutOf([0x61, 0x41, 0, 0], 2, 8);
        expect(places.get(0x41)).toEqual({ code: 8, shift: true });
        expect(spare).toBe(9);
        expect(xKeycode("KeyA", places)).toBe(8);
        expect(xKeycode("ArrowUp", places)).toBe(111);
        expect(xKeycode("Enter", places)).toBe(36);
    });
});

describe("the display and the bus", () => {
    it("reads the display and its cookie", () => {
        expect([displayNumber(":99.0"), displayNumber("remote:0")]).toEqual([99, null]);
        const field = (value: string) => Buffer.concat([Buffer.from([0, value.length]), Buffer.from(value)]);
        const file = Buffer.concat([Buffer.from([1, 0]), field("host"), field("99"), field("MIT-MAGIC-COOKIE-1"), field("secret")]);
        expect(cookieFor(file, 99)?.data.toString()).toBe("secret");
        expect(cookieFor(file, 1)).toBeNull();
    });

    it("writes what it reads back", () => {
        const signature = "a(yv)su";
        const values = [[[1, { type: "o", value: "/a" }]], "text", 7];
        const writer = new Writer();
        splitSignature(signature).forEach((type, index) => writer.write(type, values[index]));
        const reader = new Reader(writer.done());
        expect(splitSignature(signature).map((type) => reader.read(type))).toEqual([[[1, "/a"]], "text", 7]);
    });

    it("heads a method call as the bus expects", () => {
        const message = callMessage(3, { destination: "a.b", path: "/", interface: "a.b", member: "C" });
        expect([message[0], message[1], message[3], message.readUInt32LE(8), message.length % 8]).toEqual([0x6c, 1, 1, 3, 0]);
        expect(socketPath("unix:path=/run/bus,guid=1")).toBe("/run/bus");
        expect(socketPath("unix:abstract=/tmp/x,guid=1")).toBe("\0/tmp/x");
    });
});
