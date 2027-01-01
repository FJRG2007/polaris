/**
 * Test results out of an artifact's zip, read as a hostile file.
 *
 * Everything is bounded: how many entries, how much each one and all of them may
 * unpack to (counted while unpacking, since a zip's own sizes can lie) and how
 * many cases are kept. A document with a DTD is refused outright, so there is no
 * entity to define or fetch.
 */

import JSZip from "jszip";
import { XMLParser } from "fast-xml-parser";

export const LIMITS = {
    entries: 5_000,
    files: 200,
    fileBytes: 5 * 1024 * 1024,
    totalBytes: 25 * 1024 * 1024,
    cases: 5_000,
    depth: 10
} as const;

export interface TestCase {
    suite: string;
    name: string;
    outcome: "passed" | "failed" | "skipped";
    durationMs: number;
    message: string | null;
}

export class TooLarge extends Error {}

const parser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: "",
    textNodeName: "text",
    parseTagValue: false,
    parseAttributeValue: false,
    isArray: (name) => name === "testsuite" || name === "testcase" || name === "failure" || name === "error"
});

type Node = Record<string, unknown>;
const nodes = (value: unknown): Node[] =>
    (Array.isArray(value) ? value : [value]).filter((entry): entry is Node => typeof entry === "object" && !!entry);
const string = (value: unknown) => (typeof value === "string" ? value : "");

/** Text the database takes: no NUL, and never half of a character at the cut. */
const clip = (value: string, max: number) =>
    value.replaceAll("\0", "").slice(0, max).replace(/[\uD800-\uDBFF]$/, "");

function caseOf(node: Node, suite: string): TestCase {
    const broke = [...((node.failure as unknown[]) ?? []), ...((node.error as unknown[]) ?? [])][0];
    const detail =
        typeof broke === "object" && broke
            ? [string((broke as Node).message), string((broke as Node).text)].filter(Boolean).join("\n")
            : string(broke);
    const seconds = Number(node.time);
    return {
        suite: clip(string(node.classname) || suite, 200),
        name: clip(string(node.name), 300),
        outcome: broke !== undefined ? "failed" : "skipped" in node ? "skipped" : "passed",
        durationMs: Number.isFinite(seconds) ? Math.min(2 ** 31 - 1, Math.max(0, Math.round(seconds * 1000))) : 0,
        message: broke !== undefined ? clip(detail, 2_000) : null
    };
}

function walk(suite: Node, into: TestCase[], depth: number): void {
    if (depth > LIMITS.depth) return;
    for (const node of nodes(suite.testcase)) {
        if (into.length >= LIMITS.cases) return;
        into.push(caseOf(node, string(suite.name)));
    }
    for (const inner of nodes(suite.testsuite)) walk(inner, into, depth + 1);
}

/** The cases of one report, appended to `into`. Anything that is not a JUnit
 *  report adds nothing. */
export function parseJunit(xml: string, into: TestCase[] = []): TestCase[] {
    if (/<!(DOCTYPE|ENTITY)/i.test(xml)) return into;
    let document: Node;
    try {
        document = parser.parse(xml) as Node;
    } catch {
        return into;
    }
    for (const root of nodes(document.testsuites)) walk(root, into, 0);
    walk({ testsuite: document.testsuite }, into, 0);
    return into;
}

/** One entry's text, given up on as soon as it unpacks past `limit`. */
function unpack(entry: JSZip.JSZipObject, limit: number): Promise<Buffer> {
    return new Promise((resolve, reject) => {
        const chunks: Uint8Array[] = [];
        let size = 0;
        const stream = (entry as unknown as { internalStream(type: "uint8array"): JSZip.JSZipStreamHelper<Uint8Array> })
            .internalStream("uint8array");
        stream
            .on("data", (chunk) => {
                size += chunk.length;
                if (size > limit) {
                    stream.pause();
                    chunks.length = 0;
                    reject(new TooLarge("an entry unpacks past the limit"));
                } else chunks.push(chunk);
            })
            .on("error", reject)
            .on("end", () => resolve(Buffer.concat(chunks)))
            .resume();
    });
}

/** Every test case in a zip's `.xml` files. Throws `TooLarge` past a limit. */
export async function readReports(zipped: Uint8Array, into: TestCase[] = []): Promise<TestCase[]> {
    const zip = await JSZip.loadAsync(zipped);
    const all = Object.values(zip.files);
    if (all.length > LIMITS.entries) throw new TooLarge("too many entries");
    const reports = all.filter((entry) => !entry.dir && entry.name.toLowerCase().endsWith(".xml"));
    if (reports.length > LIMITS.files) throw new TooLarge("too many reports");
    let total = 0;
    for (const entry of reports) {
        const bytes = await unpack(entry, Math.min(LIMITS.fileBytes, LIMITS.totalBytes - total));
        total += bytes.length;
        parseJunit(bytes.toString("utf8"), into);
    }
    return into;
}
