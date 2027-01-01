import { describe, expect, it } from "vitest";
import { MAX_DIFF_BYTES, MAX_DIFF_BYTES_ASKED, fileDiffScript } from "@/lib/agents/session-changes";

const input = { workdir: "/work", baseRef: "main", path: "a.txt", offset: 0 };

describe("fileDiffScript", () => {
    it("raises the limit only when the person asked", () => {
        expect(fileDiffScript(input)).toContain(`-gt ${MAX_DIFF_BYTES} `);
        expect(fileDiffScript({ ...input, anyway: true })).toContain(`-gt ${MAX_DIFF_BYTES_ASKED} `);
    });
});
