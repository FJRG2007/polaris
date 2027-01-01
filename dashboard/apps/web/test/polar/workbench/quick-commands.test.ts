import { describe, expect, it } from "vitest";
import * as quick from "@/lib/polar/workbench/quick-commands";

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
