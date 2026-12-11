/**
 * BUG-0113: Spanish copy shipped without its accents ("Codigo", "sesion",
 * "Hosteleria"), which reads as a typo on every linked handheld. Values only;
 * the sample CSV keeps its plain column names on purpose.
 */

import { describe, expect, it } from "vitest";
import es from "@polaris-app/hospitality/messages/es-ES/hospitality.json";

const PLAIN = /\b(codigo|Codigo|sesion|conexion|Hosteleria|ultima|Ultimo|necesitara|pestana|enviara|telefono|tambien|despues|numero|aqui|todavia|automaticamente|esta[nr]? en la carta|no esta|no estan)\b/;

function values(node: unknown, at: string, out: Array<[string, string]>): Array<[string, string]> {
    if (typeof node === "string") out.push([at, node]);
    else if (node && typeof node === "object") for (const [k, v] of Object.entries(node)) values(v, at ? `${at}.${k}` : k, out);
    return out;
}

describe("hospitality es-ES copy", () => {
    it("writes Spanish with its accents", () => {
        const bad = values(es, "", []).filter(([key, text]) => !key.endsWith("sampleCsv") && PLAIN.test(text));
        expect(bad).toEqual([]);
    });
});
