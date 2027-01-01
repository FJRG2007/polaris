import { describe, expect, it } from "vitest";
import { actionOf } from "@/lib/polar/action-display";
import { readImagePaths } from "@/lib/polar/read-images";

const read = (path: string, state: "done" | "failed" = "done") =>
    actionOf({ id: path, name: "Read", input: { file_path: path }, state });

describe("the pictures a group of steps read", () => {
    it("takes the images that were read, once each", () => {
        expect(readImagePaths([read("/w/a.PNG"), read("/w/a.PNG"), read("/w/b.jpeg")])).toEqual([
            "/w/a.PNG",
            "/w/b.jpeg"
        ]);
    });

    it("leaves out other files, scripted images and failed reads", () => {
        expect(readImagePaths([read("a.ts"), read("a.svg"), read("a.png", "failed")])).toEqual([]);
    });
});
