import { describe, expect, it } from "vitest";
import {
    MAX_IMPORT_LINES,
    normalizeLabels,
    parseSubscriberImport
} from "@polaris-app/status-pages/src/model/subscriber-import";

describe("a pasted subscriber list", () => {
    it("reads addresses, channels and labels, once each", () => {
        const read = parseSubscriberImport(
            [
                "email,labels",
                " Ada@Example.com ,Customers;VIP",
                "slack,https://hooks.slack.com/services/x,ops",
                "ada@example.com",
                ""
            ].join("\n")
        );
        expect(read.refused).toEqual([]);
        expect(read.rows).toEqual([
            { channel: "email", destination: "ada@example.com", labels: [] },
            {
                channel: "slack",
                destination: "https://hooks.slack.com/services/x",
                labels: ["ops"]
            }
        ]);
    });

    it("names the lines it cannot read", () => {
        const read = parseSubscriberImport("nope\nslack,https://example.com/x\nok@example.com");
        expect(read.refused).toEqual([1, 2]);
        expect(read.rows).toHaveLength(1);
    });

    it("holds a paste to its ceiling", () => {
        const text = Array.from(
            { length: MAX_IMPORT_LINES + 1 },
            (_, at) => `p${at}@example.com`
        ).join("\n");
        expect(parseSubscriberImport(text).rows).toHaveLength(MAX_IMPORT_LINES);
    });

    it("normalizes labels", () => {
        expect(normalizeLabels(" A ; a,  Big  Client ")).toEqual(["a", "big client"]);
    });
});
