/**
 * A provider another tool files under a different name is still found by it.
 */

import { describe, expect, it } from "vitest";
import { PROVIDER_ALIASES } from "@/lib/integrations/provider-aliases";

describe("providers under another name", () => {
    it.each([
        ["abliteration", "abliteration-ai"],
        ["tensorix", "tensorx"],
        ["gitee", "moark"],
        ["bigmodel", "zhipu"],
        ["tencent", "tencent-tokenhub"]
    ])("%s finds %s", (name, slug) => {
        expect(PROVIDER_ALIASES[slug]).toContain(name);
    });
});
