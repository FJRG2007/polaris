import { describe, expect, it } from "vitest";
import {
  badgeOrigin,
  fence,
  type Finding,
  MAX_REVIEW_BODY,
  renderDiagram,
  renderFindingBody,
  renderReviewBody,
} from "./reviewRender.ts";

const origin = "https://polaris.example.com";

const finding: Finding = {
  path: "src/a b.ts",
  line: 12,
  startLine: 10,
  severity: "major",
  category: "security",
  effort: "quick",
  title: "Token is <logged>",
  body: "The token reaches the log.",
  suggestion: "  log.info('ok');",
};

describe("badgeOrigin", () => {
  it("keeps a public https address", () => {
    expect(badgeOrigin("https://polaris.example.com/")).toBe(origin);
  });

  it("refuses what GitHub's image proxy cannot reach", () => {
    for (const url of [
      "http://polaris.example.com",
      "https://localhost:3000",
      "https://polaris.local",
      "https://polaris.home.arpa",
      "https://192.168.1.4",
      "https://100.101.2.3",
      "https://[::1]",
      "https://polaris",
      "nonsense",
      "",
    ])
      expect(badgeOrigin(url), url).toBeNull();
  });
});

describe("renderFindingBody", () => {
  it("draws the badges from the fields, with a dark and a light source", () => {
    const body = renderFindingBody(finding, origin);
    expect(body).toContain(`${origin}/api/agents/badges/severity-major.svg?theme=dark`);
    expect(body).toContain(`src="${origin}/api/agents/badges/category-security.svg?theme=light"`);
    expect(body).toContain('alt="Quick fix"');
    expect(body).toContain("**Token is &lt;logged&gt;**");
    expect(body).toContain("```suggestion\n  log.info('ok');\n```");
    expect(body).toContain("<summary>Prompt for AI agents</summary>");
    expect(body).toContain("src/a b.ts, line 10-12:");
  });

  it("falls back to words when the images cannot be served", () => {
    const body = renderFindingBody(finding, null);
    expect(body).not.toContain("<picture>");
    expect(body.startsWith("**Major** · **Security** · **Quick fix**")).toBe(true);
  });

  it("guesses nothing from the text", () => {
    const body = renderFindingBody(
      { path: "a.ts", line: 1, body: "critical security hole" },
      origin
    );
    expect(body).not.toContain("<picture>");
  });
});

describe("fence", () => {
  it("outlasts any backticks inside", () => {
    expect(fence("```\nx\n```", "text")).toBe("````text\n```\nx\n```\n````");
  });
});

describe("renderDiagram", () => {
  it("accepts mermaid, fenced or not, and nothing else", () => {
    expect(renderDiagram("```mermaid\nsequenceDiagram\n  A->>B: hi\n```")).toBe(
      "```mermaid\nsequenceDiagram\n  A->>B: hi\n```"
    );
    expect(renderDiagram("here is a picture")).toBeNull();
    expect(renderDiagram("graph TD\n```\n<img>")).toBeNull();
  });
});

describe("renderReviewBody", () => {
  const overview = {
    body: "> [!IMPORTANT]\n> Look.",
    findings: [finding, { ...finding, path: "b.ts", severity: "nit" as const }],
    risk: 3,
    reviewEffort: 2,
    walkthrough: [{ path: "src/a b.ts", summary: "Logs | more" }],
    diagram: "sequenceDiagram\n  A->>B: hi",
    blobUrl: "https://github.com/acme/app/blob/abc",
    origin,
  };

  it("puts the risk card above the summary and the sections below it", () => {
    const body = renderReviewBody(overview);
    expect(body.indexOf("risk-3.svg")).toBeLessThan(body.indexOf("[!IMPORTANT]"));
    expect(body).toContain("**Review effort:** 2/5 (Simple)");
    expect(body).toContain("Findings by file (2)");
    expect(body).toContain("https://github.com/acme/app/blob/abc/src/a%20b.ts#L10-L12");
    expect(body).toContain("| <code>src/a b.ts</code> | Logs \\| more |");
    expect(body).toContain("```mermaid");
    expect(body).toContain("Prompt for AI agents: all findings");
  });

  it("adds nothing it was not given", () => {
    const body = renderReviewBody({ body: "Fine.", findings: [], risk: 9, origin });
    expect(body).toBe("Fine.");
  });

  it("leaves out a section that would pass GitHub's limit", () => {
    const long = { ...finding, body: "x".repeat(MAX_REVIEW_BODY) };
    const body = renderReviewBody({ ...overview, findings: [long, long] });
    expect(body.length).toBeLessThanOrEqual(MAX_REVIEW_BODY);
    expect(body).toContain("Walkthrough");
  });
});
