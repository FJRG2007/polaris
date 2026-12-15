import { describe, expect, it } from "vitest";
import { handleArg, handleOf, openLauncherOver, pasteCommand, pasteFailureText, pasteResultOf, PASTE_RESULTS, PASTE_SOURCE } from "@/main/launcher-paste";

describe("the launcher's paste", () => {
    it("reads only the results the paste call writes", () => {
        for (const result of PASTE_RESULTS) expect(pasteResultOf(`${result}\r\n`)).toBe(result);
        expect(pasteResultOf("")).toBe("failed");
        expect(pasteResultOf("Exception calling Paste")).toBe("failed");
        expect(pasteResultOf("sent extra")).toBe("failed");
    });

    it("says something for every result but a paste that landed, and always where the answer is", () => {
        expect(pasteFailureText("sent", "win32")).toBeNull();
        for (const result of PASTE_RESULTS.filter((result) => result !== "sent")) {
            const text = pasteFailureText(result, "win32");
            expect(text).toMatch(/clipboard: press Ctrl\+V/);
        }
        expect(pasteFailureText("failed", "darwin")).toMatch(/Accessibility.*Cmd\+V/);
        expect(pasteFailureText("held", "win32")).toMatch(/held down/);
        expect(pasteFailureText("focus", "win32")).toMatch(/front/);
    });

    it("compiles from a source that fits in one quoted line, sized for 64-bit SendInput", () => {
        expect(PASTE_SOURCE).not.toMatch(/['\r\n]/);
        // MOUSEINPUT in the union: INPUT is 40 bytes on x64 only with it, and SendInput refuses any other size.
        expect(PASTE_SOURCE).toContain("[FieldOffset(0)]public Mouse M;[FieldOffset(0)]public Key K;");
        // The keys go in one batch, Ctrl and V down then up, with their scan codes.
        expect(PASTE_SOURCE).toContain("Send(new[]{K(17,false),K(86,false),K(86,true),K(17,true)})==4");
        expect(PASTE_SOURCE).toContain("MapVirtualKey((uint)vk,0)");
        // Nothing is pressed until the window is in front and the person's keys are up.
        const paste = PASTE_SOURCE.slice(PASTE_SOURCE.indexOf("public static string Paste("));
        expect(paste.indexOf("Up(2000)")).toBeLessThan(paste.indexOf("Bring(t)"));
        expect(paste.indexOf("Bring(t)")).toBeLessThan(paste.indexOf("Send("));
        expect(paste.indexOf("Root(GetForegroundWindow())!=t")).toBeLessThan(paste.indexOf("Send("));
    });

    it("compiles once per shell and answers unavailable where it cannot", () => {
        const command = pasteCommand("[PolarisPaste]::Front()", "<<end>>");
        expect(command).toMatch(/^if \(-not \('PolarisPaste' -as \[type\]\)\) \{ try \{ Add-Type -TypeDefinition '/);
        expect(command).toContain("if ('PolarisPaste' -as [type]) { [PolarisPaste]::Front() } else { 'unavailable' }; '<<end>>'\n");
    });

    it("hands the shell window handles as plain integers only", () => {
        expect(handleArg(0x1234n)).toBe("4660");
        expect(handleArg(42)).toBe("42");
        expect(handleArg(-1)).toBe("0");
        expect(handleArg(-5n)).toBe("0");
        expect(handleArg(1.5)).toBe("0");
        expect(handleArg(Number.NaN)).toBe("0");
        expect(handleArg(null)).toBe("0");
        const wide = Buffer.alloc(8);
        wide.writeBigUInt64LE(0x5_0012_3456n);
        expect(handleOf(wide)).toBe(0x5_0012_3456n);
        const narrow = Buffer.alloc(4);
        narrow.writeUInt32LE(0x10203);
        expect(handleOf(narrow)).toBe(0x10203n);
        expect(handleOf(null)).toBe(0n);
    });

    it("looks at the window in front before the launcher shows, and shows anyway when the look is slow", async () => {
        const order: string[] = [];
        const quick = { front: async () => (order.push("front"), 0x42n), maskAlt: async () => void order.push("mask") };
        expect(await openLauncherOver(quick, () => order.push("show"))).toBe(0x42n);
        expect(order.indexOf("front")).toBeLessThan(order.indexOf("show"));
        let answer: (handle: bigint) => void = () => undefined;
        const slow = { front: () => new Promise<bigint>((done) => (answer = done)), maskAlt: async () => undefined };
        let shown = false;
        const opened = openLauncherOver(slow, () => (shown = true), 20);
        await new Promise((done) => setTimeout(done, 40));
        expect(shown).toBe(true);
        answer(7n);
        expect(await opened).toBe(7n);
        const broken = { front: () => Promise.reject(new Error("no shell")), maskAlt: () => Promise.reject(new Error("no shell")) };
        let opens = 0;
        expect(await openLauncherOver(broken, () => opens++)).toBe(0n);
        expect(opens).toBe(1);
    });
});
