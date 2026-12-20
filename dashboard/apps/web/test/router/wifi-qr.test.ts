import { describe, expect, it } from "vitest";
import { wifiQrField, wifiQrPayload } from "@/lib/router/wifi-qr";

describe("wifiQrPayload", () => {
    it("writes the standard WIFI: text", () => {
        expect(wifiQrPayload({ ssid: "Home", password: "correct horse", hidden: false })).toBe(
            "WIFI:T:WPA;S:Home;P:correct horse;H:false;;"
        );
        expect(wifiQrPayload({ ssid: "Home", password: "correct horse", hidden: true })).toBe(
            "WIFI:T:WPA;S:Home;P:correct horse;H:true;;"
        );
    });

    it("escapes backslash, semicolon, comma, colon and quote once each", () => {
        expect(wifiQrField('a\\b;c,d:e"f')).toBe('a\\\\b\\;c\\,d\\:e\\"f');
        expect(wifiQrPayload({ ssid: "a;b", password: "p:w,d\\", hidden: false })).toBe(
            "WIFI:T:WPA;S:a\\;b;P:p\\:w\\,d\\\\;H:false;;"
        );
    });

    it("quotes a value that would be read as hex", () => {
        expect(wifiQrField("deadBEEF12")).toBe('"deadBEEF12"');
        expect(wifiQrField("deadBEEFxyz")).toBe("deadBEEFxyz");
    });
});
