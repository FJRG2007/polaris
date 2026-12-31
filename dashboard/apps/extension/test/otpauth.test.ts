import { describe, expect, it } from "vitest";
import { targetFor } from "@/lib/totp-target";
import { cleanSecret, parseOtpauth, uriFor } from "@/lib/otpauth";

const SECRET = "JBSWY3DPEHPK3PXP";

describe("parseOtpauth", () => {
    it("reads issuer, account and the defaults", () => {
        const uri = `otpauth://totp/CircleCI:ada%40example.com?secret=${SECRET}&issuer=CircleCI`;
        expect(parseOtpauth(uri)).toEqual({
            type: "totp",
            uri,
            secret: SECRET,
            issuer: "CircleCI",
            account: "ada@example.com",
            algorithm: "SHA1",
            digits: 6,
            period: 30
        });
    });

    it("reads algorithm, digits and period, and takes the issuer from the label", () => {
        const parsed = parseOtpauth(
            `otpauth://totp/GitHub:ada?secret=${SECRET.toLowerCase()}&algorithm=sha256&digits=8&period=60`
        );
        expect(parsed).toMatchObject({
            issuer: "GitHub",
            account: "ada",
            secret: SECRET,
            algorithm: "SHA256",
            digits: 8,
            period: 60
        });
    });

    it("takes a counter-based link only with its counter", () => {
        expect(parseOtpauth(`otpauth://hotp/a?secret=${SECRET}&counter=0`)?.type).toBe("hotp");
        expect(parseOtpauth(`otpauth://hotp/a?secret=${SECRET}`)).toBeNull();
    });

    it.each([
        "https://example.com/?secret=JBSWY3DPEHPK3PXP",
        "otpauth://totp/a",
        "otpauth://totp/a?secret=",
        "otpauth://totp/a?secret=not-base32!!",
        "otpauth://push/a?secret=JBSWY3DPEHPK3PXP",
        "otpauth://totp/a?secret=JBSWY3DPEHPK3PXP&digits=40",
        "otpauth://totp/a?secret=JBSWY3DPEHPK3PXP&period=0",
        "otpauth://totp/a?secret=JBSWY3DPEHPK3PXP&algorithm=MD5",
        "otpauth://totp/%?secret=JBSWY3DPEHPK3PXP",
        `otpauth://totp/a?secret=${SECRET}&x=${"y".repeat(3000)}`
    ])("refuses %s", (bad) => {
        expect(parseOtpauth(bad)).toBeNull();
    });

    it("cleans a secret shown in groups and writes a link for it", () => {
        expect(cleanSecret("jbsw y3dp ehpk 3pxp")).toBe(SECRET);
        expect(cleanSecret("short")).toBeNull();
        expect(parseOtpauth(uriFor(SECRET, "shop.example.org"))).toMatchObject({
            issuer: "shop.example.org",
            secret: SECRET
        });
    });
});

describe("targetFor", () => {
    const login = (id: string, username: string) => ({ id, name: id, username });
    const two = [login("a", "ada@example.com"), login("b", "bob@example.com")];

    it("picks the login whose name is the setup's account", () => {
        expect(targetFor(two, ["BOB@example.com"])?.id).toBe("b");
    });

    it("guesses nothing between several, and never another address", () => {
        expect(targetFor(two, ["someone"])).toBeNull();
        expect(targetFor([two[0]!], ["bob@example.com"])).toBeNull();
        expect(targetFor([two[0]!], [""])?.id).toBe("a");
    });
});
