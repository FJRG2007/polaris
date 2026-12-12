/**
 * One comparison for every "add" list keyed by an address: the dialog refuses a
 * repeat with it as it is typed, and the server refuses it again with it on save.
 */

import { describe, expect, it } from "vitest";
import { locationKey } from "@/lib/storage-moves/location-input";
import { emailEntryKey, findListed, listEntryKey } from "@/lib/list-entry";

describe("listEntryKey", () => {
    it("reads scheme, case, a trailing slash or dot and the default port as the same entry", () => {
        const same = [
            "x.example",
            "https://X.example/",
            "http://x.example:80",
            "https://x.example:443",
            " x.example. "
        ];
        expect(new Set(same.map(listEntryKey))).toEqual(new Set(["x.example"]));
    });

    it("keeps a port that is not the scheme's default, and a path with its case", () => {
        expect(listEntryKey("http://x.example:443")).toBe("x.example:443");
        expect(listEntryKey("x.example:8080")).toBe("x.example:8080");
        expect(listEntryKey("https://chat.example/api/hooks/1/AbC/")).toBe(
            "chat.example/api/hooks/1/AbC"
        );
        expect(listEntryKey("https://chat.example/api/hooks/1/abc")).not.toBe(
            listEntryKey("https://chat.example/api/hooks/1/AbC")
        );
    });

    it("still compares text that is not an address, and empty is no entry", () => {
        expect(listEntryKey(" Not An Address/ ")).toBe(listEntryKey("not an address"));
        expect(listEntryKey("   ")).toBe("");
        expect(listEntryKey("192.0.2.10")).toBe("192.0.2.10");
    });
});

describe("findListed", () => {
    const rows = [
        { id: "1", name: "Main", address: "https://polaris.example" },
        { id: "2", name: "Lab", address: "lab.example:8443" }
    ];

    it("finds the entry a typed value repeats, and nothing for an empty or new one", () => {
        expect(findListed(rows, "POLARIS.example/", (row) => row.address)?.name).toBe("Main");
        expect(findListed(rows, "https://lab.example:8443", (row) => row.address)?.name).toBe(
            "Lab"
        );
        expect(findListed(rows, "lab.example", (row) => row.address)).toBeNull();
        expect(findListed(rows, "", (row) => row.address)).toBeNull();
    });

    it("compares email addresses by case only", () => {
        expect(
            findListed(
                [{ from: "Ops@Example.test" }],
                " ops@example.test ",
                (row) => row.from,
                emailEntryKey
            )
        ).not.toBeNull();
    });
});

describe("locationKey", () => {
    it("is one share for any host spelling and share case, and keeps the NFS path's case", () => {
        expect(locationKey("smb", "NAS.local", "Data")).toBe(
            locationKey("smb", "nas.local.", "data")
        );
        expect(locationKey("nfs", "nas.local", "/volume1/Data/")).toBe(
            locationKey("nfs", "NAS.local", "/volume1/Data")
        );
        expect(locationKey("nfs", "nas.local", "/volume1/data")).not.toBe(
            locationKey("nfs", "nas.local", "/volume1/Data")
        );
        expect(locationKey("smb", "nas.local", "data")).not.toBe(
            locationKey("nfs", "nas.local", "/data")
        );
    });
});
