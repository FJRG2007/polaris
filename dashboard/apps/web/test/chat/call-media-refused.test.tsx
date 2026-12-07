// @vitest-environment jsdom

/**
 * What the browser refused, said in the reader's language.
 *
 * "Your camera is busy - another application is holding it" reached a call in
 * Spanish in English: `refused()` built the sentence itself. It now only says
 * what was refused and why, and the call words it from the catalogs - pinned
 * here for every reason the browser gives and in both languages. See BUG-0328.
 */

import type { ReactNode } from "react";
import { withMessages } from "../setup/i18n";
import { describe, expect, it } from "vitest";
import { renderHook } from "@testing-library/react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { refused, type Refusal } from "@/app/(app)/chat/call-media";

function failure(name: string): Error {
    const error = new Error("refused");
    error.name = name;
    return error;
}

function said(refusal: Refusal, locale: "en-US" | "es-ES" = "en-US"): string {
    const wrapper = ({ children }: { children: ReactNode }) => withMessages(children, locale);
    const { result } = renderHook(() => useTranslations("chat"), { wrapper });
    return result.current(`media.refused.${refusal.kind}` as const, { device: refusal.device });
}

describe("refused", () => {
    it("names why the browser refused", () => {
        expect(refused(failure("NotAllowedError"), "camera")).toEqual({ kind: "denied", device: "camera" });
        expect(refused(failure("SecurityError"), "camera").kind).toBe("denied");
        expect(refused(failure("NotReadableError"), "camera").kind).toBe("busy");
        expect(refused(failure("AbortError"), "screen").kind).toBe("busy");
        expect(refused(failure("NotFoundError"), "microphone").kind).toBe("missing");
        expect(refused(failure("OverconstrainedError"), "microphone").kind).toBe("missing");
        expect(refused(new Error("other"), "other").kind).toBe("unreachable");
        expect(refused("not an error", "other").kind).toBe("unreachable");
    });

    it("keeps the actionable sentence for a busy camera", () => {
        expect(said(refused(failure("NotReadableError"), "camera"))).toBe(
            "Your camera is busy - another application is holding it. Close it, or pick a different device, and rejoin."
        );
    });

    it("says it in Spanish to a reader in Spanish", () => {
        const sentence = said(refused(failure("NotReadableError"), "camera"), "es-ES");
        expect(sentence.startsWith("Tu cámara está ocupada")).toBe(true);
        expect(sentence).not.toContain("busy");
    });

    it("has a sentence for every reason and every device in both languages", () => {
        for (const locale of ["en-US", "es-ES"] as const) {
            for (const name of ["NotAllowedError", "NotReadableError", "NotFoundError", "TypeError"]) {
                for (const device of ["microphone", "camera", "screen", "other"] as const) {
                    const sentence = said(refused(failure(name), device), locale);
                    expect(sentence).not.toMatch(/media\.refused|\{device/);
                    expect(sentence.length).toBeGreaterThan(10);
                }
            }
        }
    });
});
