import { describe, expect, it } from "vitest";
import * as tabs from "@/components/polar/shell-tabs";
import * as shells from "@/lib/agents/session-shells";
import { readBusy } from "@/lib/agents/machine/busy";

const SESSION = "1a2b3c4d-0000-4000-8000-000000000000";

describe("kept shells", () => {
    it("reads only this session's shells", () => {
        const output = "kept\ns1a2b3c4d-2\ns1a2b3c4d-0\nsffffffff-1\nother\n";
        expect(shells.readShells(SESSION, output)).toEqual({ kept: true, shells: [0, 2] });
        expect(shells.readShells(SESSION, "")).toEqual({ kept: false, shells: [] });
    });

    it("refuses anything but a shell number", () => {
        expect(() => shells.endShellCommand(SESSION, 1.5)).toThrow();
        expect(() => shells.endShellCommand("x; rm -rf /", 1)).toThrow();
        expect(shells.endShellCommand(SESSION, 3)).toContain('"=s1a2b3c4d-3"');
    });

    it("restores what is still running, names included, and no tab for the floating shell", () => {
        const saved = tabs.readShellTabs(
            JSON.stringify({ shells: [1, 2], active: 2, next: 5, names: { 2: "logs" } })
        );
        const back = tabs.restoreShellTabs(saved, [0, 2, 3]);
        expect(back.shells).toEqual([2, 3]);
        expect(back.active).toBe(2);
        expect(back.next).toBe(5);
        expect(back.names).toEqual({ 2: "logs" });
        expect(tabs.readShellTabs("not json")).toEqual(tabs.NO_SHELL_TABS);
    });

    it("counts a program left running in a kept shell as background work", () => {
        const probe = (child: string) =>
            ["self 900", "kept 40", "proc 40 30 bash", `proc 41 40 ${child}`].join("\n");
        expect(readBusy(probe("node server.js"))).toBe("background");
        expect(readBusy(probe("bash"))).toBeNull();
    });
});
