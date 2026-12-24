/**
 * The main window's page crashing: reloaded at once, asked about when it
 * crashes again within a minute, left alone on a clean exit; and the dialog's
 * words in Spanish for any Spanish locale.
 */

import { describe, expect, it } from "vitest";
import { CRASH_REPEAT_MS, crashStep, recoveryWords } from "@/main/page-recovery";

describe("a crashed page", () => {
    it("reloads the first time", () => {
        expect(crashStep("crashed", 1_000_000, null)).toBe("reload");
        expect(crashStep("oom", 1_000_000, 1_000_000 - CRASH_REPEAT_MS)).toBe("reload");
    });

    it("asks when it crashes again within a minute", () => {
        expect(crashStep("crashed", 1_000_000, 1_000_000 - 5_000)).toBe("ask");
    });

    it("does nothing on a clean exit", () => {
        expect(crashStep("clean-exit", 1_000_000, null)).toBe("ignore");
    });
});

describe("the recovery words", () => {
    it("are Spanish for any es locale and English otherwise", () => {
        expect(recoveryWords("es").reload).toBe("Recargar");
        expect(recoveryWords("es-419").copy).toBe("Copiar diagnóstico");
        expect(recoveryWords("en-US").reload).toBe("Reload");
        expect(recoveryWords("fr").reload).toBe("Reload");
    });

    it("have every key in both languages", () => {
        expect(Object.keys(recoveryWords("es-ES")).sort()).toEqual(Object.keys(recoveryWords("en-US")).sort());
    });
});
