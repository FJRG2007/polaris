import { describe, expect, it } from "vitest";
import { kitFileName } from "@/app/(app)/account/security/chat-recovery-card";

describe("recovery kit file name", () => {
    it("names the account, so kits of several accounts are told apart", () => {
        expect(kitFileName("jdoe")).toBe("polaris-recovery-kit-jdoe.html");
        expect(kitFileName("  Ana.Lopez ")).toBe("polaris-recovery-kit-ana.lopez.html");
    });

    it("keeps only characters every file system takes", () => {
        expect(kitFileName("a/b\\c:d")).toBe("polaris-recovery-kit-a-b-c-d.html");
        expect(kitFileName("../x")).toBe("polaris-recovery-kit-x.html");
        expect(kitFileName("x".repeat(200))).toBe(`polaris-recovery-kit-${"x".repeat(64)}.html`);
    });

    it("falls back to the plain name with no username", () => {
        expect(kitFileName("")).toBe("polaris-recovery-kit.html");
        expect(kitFileName("///")).toBe("polaris-recovery-kit.html");
    });
});
