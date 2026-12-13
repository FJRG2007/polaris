/**
 * The people picker and the telemetry issue stream size their small labels from
 * the type scale, not an arbitrary `text-[...rem]`, so the tag beside an
 * organization and an issue's badge follow the theme with everything else.
 */

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const FILES = ["src/components/directory-picker.tsx", "src/app/(app)/telemetry/issue-stream.tsx"];

describe("type scale", () => {
    it.each(FILES)("%s uses no arbitrary text size", (file) => {
        expect(readFileSync(file, "utf8").match(/text-\[[^\]]*rem\]/g) ?? []).toEqual([]);
    });
});
