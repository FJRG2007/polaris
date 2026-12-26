import { tmpdir } from "node:os";
import { join } from "node:path";
import { computeModes } from "../modes.ts";
import { cappedSeverity } from "../utils/securityFindings.ts";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { checkCitation, quoteHash } from "./securityFindings.ts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

let root = "";
let repo = "";

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "polaris-findings-"));
  repo = join(root, "repo");
  await mkdir(repo);
  await writeFile(join(repo, "a.ts"), "one\ntwo\n  db.query(`select ${id}`);\nfour\n");
  await writeFile(join(root, "outside.ts"), "secret value here\n");
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("checkCitation", () => {
  const quote = "db.query(`select ${id}`);";

  it("accepts code that is at the cited line", async () => {
    expect(await checkCitation(repo, { path: "a.ts", line: 3, quote })).toBeNull();
  });

  it("refuses an invented quote, a missing file or line, and a path outside", async () => {
    expect(await checkCitation(repo, { path: "a.ts", line: 3, quote: "eval(input)" })).toMatch("not at that line");
    expect(await checkCitation(repo, { path: "b.ts", line: 1, quote })).toBe("there is no such file");
    expect(await checkCitation(repo, { path: "a.ts", line: 99, quote })).toBe("the file has no such line");
    expect(await checkCitation(repo, { path: "../outside.ts", line: 1, quote: "secret value" })).toBe(
      "the path leaves the repository"
    );
  });

  it("identifies the code whatever its indentation", () => {
    expect(quoteHash(`   ${quote}\n`)).toBe(quoteHash(quote));
  });
});

describe("the security passes", () => {
  it("caps what nobody can reach at low", () => {
    expect(cappedSeverity("critical", "none")).toBe("low");
    expect(cappedSeverity("critical", "internal")).toBe("critical");
  });

  it("are part of the audit and both review modes", () => {
    const modes = computeModes("claude");
    for (const name of ["SecurityAudit", "Review", "IncrementalReview"]) {
      const prompt = modes.find((mode) => mode.name === name)?.prompt ?? "";
      expect(prompt).toContain("report_security_findings");
      expect(prompt).toContain("verifier");
    }
  });
});
