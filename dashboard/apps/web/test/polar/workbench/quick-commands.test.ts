import { describe, expect, it } from "vitest";
import * as quick from "@/lib/polar/workbench/quick-commands";
import { withCommand, withDeviceCommands, withoutCommand } from "@/lib/polar/workbench/quick-commands";

describe("saved commands", () => {
    it("reads nothing from what is not a list of them", () => {
        expect(quick.parseCommands(null)).toEqual([]);
        expect(quick.parseCommands("{")).toEqual([]);
        expect(quick.parseCommands('[{"id":"a"}]')).toEqual([]);
    });

    it("keeps one of each line per place, and refuses an empty one", () => {
        let list = quick.addCommand([], "1", "  npm test ", "o/r");
        list = quick.addCommand(list, "2", "npm test", "o/r");
        list = quick.addCommand(list, "3", "   ", null);
        expect(list).toEqual([{ id: "2", command: "npm test", repo: "o/r" }]);
    });

    it("offers a task its repository's first, then the ones for all", () => {
        let list = quick.addCommand([], "1", "ls", null);
        list = quick.addCommand(list, "2", "make", "o/r");
        list = quick.addCommand(list, "3", "cargo b", "o/other");
        expect(quick.commandsFor(list, "o/r").map((entry) => entry.id)).toEqual(["2", "1"]);
        expect(quick.commandsFor(list, null).map((entry) => entry.id)).toEqual(["1"]);
    });
});

describe("commands kept with the layout", () => {
    it("changes nothing when there is nothing to change", () => {
        const kept = { commands: [{ id: "a", command: "ls", repo: null }] };
        expect(withoutCommand(kept, "b")).toBe(kept);
        expect(withCommand(kept, "b", "  ", null)).toBe(kept);
        expect(withDeviceCommands(kept, [{ id: "c", command: "ls", repo: null }])).toBe(kept);
    });

    it("takes what a device kept after what is there", () => {
        const kept = { commands: [{ id: "a", command: "ls", repo: null }] };
        const next = withDeviceCommands(kept, [{ id: "c", command: "pwd", repo: null }]);
        expect(next.commands.map((entry) => entry.command)).toEqual(["ls", "pwd"]);
    });
});
