/** What a device probably is, from its DHCP class, its name and its maker. */

import { describe, expect, it } from "vitest";
import { guessDevice } from "@/lib/router/equipment/clients/device-kind";

const hints = (over: Partial<Parameters<typeof guessDevice>[0]> = {}) => ({
    vendor: null,
    hostName: "",
    classId: "",
    ...over
});

describe("guessDevice", () => {
    it("reads the DHCP vendor class first", () => {
        expect(guessDevice(hints({ classId: "MSFT 5.0" }))).toMatchObject({
            kind: "computer",
            os: "Windows",
            basis: "class"
        });
        expect(guessDevice(hints({ classId: "android-dhcp-13" }))).toMatchObject({
            kind: "phone",
            os: "Android"
        });
        expect(guessDevice(hints({ classId: "dhcpcd-9.4.1:Linux" }))).toMatchObject({
            kind: "computer",
            os: "Linux"
        });
    });

    it("tells an Xbox from a Windows computer, though both name Microsoft", () => {
        expect(guessDevice(hints({ classId: "MSFT 5.0 XBOX" }))).toMatchObject({
            kind: "console",
            model: "Xbox"
        });
    });

    it("reads a host name the way people leave it", () => {
        expect(guessDevice(hints({ hostName: "iPhone-de-Ana" }))).toMatchObject({
            kind: "phone",
            os: "iOS",
            model: "iPhone"
        });
        expect(guessDevice(hints({ hostName: "Anas-MacBook-Pro" }))).toMatchObject({
            kind: "computer",
            os: "macOS"
        });
        expect(guessDevice(hints({ hostName: "DESKTOP-4F2K9QD" }))).toMatchObject({
            kind: "computer",
            os: "Windows"
        });
        expect(guessDevice(hints({ hostName: "EPSON-1A2B3C" }))).toMatchObject({ kind: "printer" });
        expect(guessDevice(hints({ hostName: "PS5-living" }))).toMatchObject({
            kind: "console",
            model: "PlayStation"
        });
        expect(guessDevice(hints({ hostName: "esp32-1a2b3c" }))).toMatchObject({ kind: "iot" });
        expect(guessDevice(hints({ hostName: "LGwebOSTV" }))).toMatchObject({ kind: "tv" });
    });

    it("lets a console's name beat the Windows class it also sends", () => {
        const xbox = guessDevice(hints({ classId: "MSFT 5.0", hostName: "Xbox" }));
        expect(xbox).toMatchObject({ kind: "console", model: "Xbox" });
        expect(xbox.os).toBeNull();
    });

    it("takes the system from the class when the name gives only the kind", () => {
        expect(
            guessDevice(hints({ classId: "MSFT 5.0", hostName: "Anas-Laptop-Win" }))
        ).toMatchObject({
            os: "Windows"
        });
        expect(
            guessDevice(hints({ classId: "android-dhcp-14", hostName: "Galaxy-S23" }))
        ).toMatchObject({
            kind: "phone",
            os: "Android"
        });
    });

    it("trusts a maker only when it makes one kind of thing", () => {
        expect(guessDevice(hints({ vendor: "Brother" }))).toMatchObject({
            kind: "printer",
            basis: "maker"
        });
        expect(guessDevice(hints({ vendor: "Raspberry Pi" }))).toMatchObject({
            kind: "server",
            os: "Linux"
        });
        expect(guessDevice(hints({ vendor: "Ubiquiti" }))).toMatchObject({ kind: "network" });
        // Samsung makes phones, TVs and washing machines: nothing is claimed.
        expect(guessDevice(hints({ vendor: "Samsung" }))).toMatchObject({
            kind: "unknown",
            basis: null
        });
        expect(guessDevice(hints({ vendor: "Apple" }))).toMatchObject({
            kind: "unknown",
            model: "Apple"
        });
    });

    it("does not read a person's name as a device", () => {
        for (const hostName of ["Cameron", "Hannah", "Spring", "Marcos", "Archie"])
            expect(guessDevice(hints({ hostName })).kind).toBe("unknown");
    });

    it("says unknown when there is nothing to go on", () => {
        expect(guessDevice(hints())).toEqual({
            kind: "unknown",
            os: null,
            model: null,
            basis: null
        });
    });
});
