/** The clients an access point's inform lists: what is read from each and what is dropped. */

import { describe, expect, it } from "vitest";
import * as messages from "@/lib/router/equipment/inform/messages";

const base = { mac: "aa:00:00:00:00:01", model: "U6", hostname: "Hall AP" };

const read = (vap_table: unknown) =>
    messages.readingOf(messages.informSchema.parse({ ...base, vap_table }), 1000);

describe("stations in an inform", () => {
    it("reads each client with its network name, band, signal and traffic", () => {
        const reading = read([
            {
                essid: "Home",
                radio: "na",
                sta_table: [
                    {
                        mac: "AA:11:22:33:44:01",
                        hostname: "laptop",
                        ip: "192.0.2.21",
                        signal: -58,
                        tx_bytes: 100,
                        rx_bytes: 50
                    }
                ]
            },
            { essid: "IoT", radio: "ng", sta_table: [{ mac: "aa:11:22:33:44:02", signal: -71 }] }
        ]);
        expect(reading.stations).toEqual([
            {
                mac: "aa:11:22:33:44:01",
                name: "laptop",
                ip: "192.0.2.21",
                ssid: "Home",
                band: "5",
                signal: -58,
                bytes: 150
            },
            {
                mac: "aa:11:22:33:44:02",
                name: "",
                ip: null,
                ssid: "IoT",
                band: "2.4",
                signal: -71,
                bytes: null
            }
        ]);
        expect(reading.clients).toBe(3 - 1);
    });

    it("drops an entry with no valid MAC, and keeps the count of what the table held", () => {
        const reading = read([
            { essid: "Home", sta_table: [{}, { mac: "not-a-mac" }, "text", { mac: "aa:11:22:33:44:03" }] }
        ]);
        expect(reading.stations.map((one) => one.mac)).toEqual(["aa:11:22:33:44:03"]);
        expect(reading.clients).toBe(4);
    });

    it("reads a value of the wrong shape as unknown instead of failing the inform", () => {
        const reading = read([
            {
                essid: "Home",
                radio: "6e",
                sta_table: [
                    {
                        mac: "aa:11:22:33:44:04",
                        ip: "999.1.1.1",
                        signal: 12,
                        tx_bytes: -5,
                        rx_bytes: "lots",
                        hostname: "tv\u0000\u0007"
                    }
                ]
            }
        ]);
        expect(reading.stations[0]).toEqual({
            mac: "aa:11:22:33:44:04",
            name: "tv",
            ip: null,
            ssid: "Home",
            band: "6",
            signal: null,
            bytes: null
        });
    });

    it("never holds more clients than one access point could carry", () => {
        const many = Array.from({ length: 4096 }, (_, index) => ({
            mac: `aa:11:22:33:${(index >> 8).toString(16).padStart(2, "0")}:${(index & 255).toString(16).padStart(2, "0")}`
        }));
        expect(read([{ essid: "Home", sta_table: many }]).stations).toHaveLength(
            messages.MAX_STATIONS
        );
    });
});
