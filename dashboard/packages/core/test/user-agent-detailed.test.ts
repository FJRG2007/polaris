import { readUap } from "../src/ua-uap.js";
import { describe, expect, it } from "vitest";
import { describeClient, describeClientDetailed } from "../src/user-agent.js";

const CASES: [string, string, { browser: string; os: string; deviceType: string }][] = [
    [
        "Chrome on Windows",
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36",
        { browser: "Chrome", os: "Windows", deviceType: "desktop" }
    ],
    [
        "Firefox on Linux",
        "Mozilla/5.0 (X11; Linux x86_64; rv:130.0) Gecko/20100101 Firefox/130.0",
        { browser: "Firefox", os: "Linux", deviceType: "desktop" }
    ],
    [
        "Safari on macOS",
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15",
        { browser: "Safari", os: "macOS", deviceType: "desktop" }
    ],
    [
        "Safari on iPhone",
        "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
        { browser: "Safari", os: "iOS", deviceType: "mobile" }
    ],
    [
        "Chrome on Android phone",
        "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Mobile Safari/537.36",
        { browser: "Chrome", os: "Android", deviceType: "mobile" }
    ],
    [
        "Chrome on Android tablet",
        "Mozilla/5.0 (Linux; Android 13; SM-X700) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36",
        { browser: "Chrome", os: "Android", deviceType: "tablet" }
    ],
    [
        "Samsung Internet",
        "Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/25.0 Chrome/121.0.0.0 Mobile Safari/537.36",
        { browser: "Samsung Internet", os: "Android", deviceType: "mobile" }
    ],
    [
        "Opera",
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 OPR/115.0.0.0",
        { browser: "Opera", os: "Windows", deviceType: "desktop" }
    ],
    [
        "Smart TV",
        "Mozilla/5.0 (SMART-TV; LINUX; Tizen 6.5) AppleWebKit/537.36 (KHTML, like Gecko) 85.0.4183.93/6.5 TV Safari/537.36",
        { browser: "Safari", os: "Tizen", deviceType: "tv" }
    ],
    [
        "PlayStation",
        "Mozilla/5.0 (PlayStation; PlayStation 5/2.26) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/13.0 Safari/605.1.15",
        { browser: "Safari", os: "Unknown OS", deviceType: "console" }
    ],
    [
        "Googlebot",
        "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
        { browser: "Googlebot", os: "Unknown OS", deviceType: "bot" }
    ]
];

describe("describeClientDetailed", () => {
    it.each(CASES)("%s", (_name, ua, want) => {
        const got = describeClientDetailed(ua);
        expect(got.browser).toBe(want.browser);
        expect(got.os).toBe(want.os);
        expect(got.deviceType).toBe(want.deviceType);
    });

    it("never changes what describeClient already answered", () => {
        for (const [, ua] of CASES) {
            const base = describeClient(ua);
            const detailed = describeClientDetailed(ua);
            for (const key of Object.keys(base) as (keyof typeof base)[]) {
                if ((key === "browser" || key === "os") && base[key] !== "Browser" && base[key] !== "Unknown OS") expect(detailed[key]).toBe(base[key]);
            }
        }
    });

    it("answers for an empty user agent without throwing", () => {
        expect(describeClientDetailed("").deviceType).toBe("unknown");
        expect(describeClientDetailed(null).deviceType).toBe("unknown");
    });

    it("lets client hints name Windows 11 and the device model", () => {
        const ua =
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";
        expect(describeClientDetailed(ua, null, "Windows", { platformVersion: "15.0.0" }).osVersion).toBe("11");
        expect(describeClientDetailed(ua, null, "Windows", { platformVersion: "10.0.0" }).osVersion).not.toBe("11");
        const phone =
            "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36";
        expect(describeClientDetailed(phone, null, "Android", { model: "Pixel 8", mobile: true }).deviceModel).toBe("Pixel 8");
    });
});

describe("readUap", () => {
    it("reads the long tail the substring list never knew", () => {
        expect(readUap("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Vivaldi/6.8.3381.55").browser).toBe("Vivaldi");
    });

    it("is bounded: a huge user agent is read by its first part only", () => {
        const long = `Mozilla/5.0 (Windows NT 10.0) Firefox/130.0 ${"x".repeat(100_000)}`;
        const started = Date.now();
        expect(readUap(long).browser).toBe("Firefox");
        expect(Date.now() - started).toBeLessThan(1000);
    });
});
