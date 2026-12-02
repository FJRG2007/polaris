// @vitest-environment jsdom
/**
 * A Code turn's work, drawn the Claude Code way: no fold around the turn, one
 * line per group, Polaris's own lines between them, a thinking line while
 * the agent is between steps, a step waiting on permission said as waiting,
 * and parallel subagents as one "Running 2 subagents" line whose steps read
 * each subagent's live line.
 */

import { MessagesWrapper } from "../../setup/i18n";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { CodeActions } from "@/components/polar/actions/code-actions";
import { forgetOpened } from "@/components/polar/actions/action-group";
import type { PolarCodeEntry, PolarCodeSubagent } from "@/lib/polar/code";
import type { CodeToolStep } from "@/lib/polar/code-steps";

let next = 0;
function tool(name: string, input: string, state: CodeToolStep["state"] = "done", output = ""): PolarCodeEntry {
    const id = `row${next++}`;
    return {
        id,
        at: "2026-11-30T10:00:00.000Z",
        type: "tool",
        role: "other",
        text: name,
        detail: input,
        step: { name, kind: name === "Bash" ? "command" : "other", input, output, state, ms: state === "done" ? 1_200 : null }
    };
}

function draw(entries: PolarCodeEntry[], extra: Partial<Parameters<typeof CodeActions>[0]> = {}) {
    return render(
        <MessagesWrapper>
            <CodeActions entries={entries} detailed={false} thinking={false} waitingOn={null} subagents={[]} {...extra} />
        </MessagesWrapper>
    );
}

beforeEach(() => forgetOpened());
afterEach(cleanup);

describe("a Code turn's work", () => {
    it("draws one line per group, with no fold around the turn", () => {
        draw([tool("Bash", "npm ci"), tool("Bash", "npm test"), tool("Read", "src/a.ts"), tool("Read", "src/b.ts")]);
        const lines = screen.getAllByRole("button");
        expect(lines.map((line) => line.textContent?.replace(/\d+(\.\d+)?s$/, "").trim())).toEqual(["Ran 2 commands", "Read 2 files"]);
    });

    it("keeps Polaris's own lines between the groups", () => {
        const event: PolarCodeEntry = { id: "e1", at: "2026-11-30T10:00:00.000Z", type: "event", role: "prompt", text: "Turn started", detail: "on Work" };
        draw([tool("Bash", "a"), event, tool("Bash", "b")]);
        expect(screen.getByText("Turn started")).toBeTruthy();
        expect(screen.getAllByRole("button")).toHaveLength(2);
    });

    it("says the agent is thinking between steps", () => {
        draw([tool("Bash", "a")], { thinking: true });
        expect(screen.getByRole("status")).toBeTruthy();
    });

    it("says the step the agent asks permission for is waiting", () => {
        draw([tool("Bash", "rm -rf build", "running")], { waitingOn: "Bash" });
        expect(screen.getByRole("button").textContent).toContain("Waiting for your answer");
    });

    it("folds parallel subagents into one line, each step with its subagent's live line", () => {
        const subagents: PolarCodeSubagent[] = [
            { id: "a1", agentId: "a1", toolUseId: null, type: "Explore", description: "Audit routes", status: "running", startedAt: Date.now() - 2_000, endedAt: null, steps: [{ tool: "Grep", id: null, status: "running", startedAt: null, endedAt: null }] },
            { id: "a2", agentId: "a2", toolUseId: null, type: "Explore", description: "Audit tests", status: "done", startedAt: Date.now() - 9_000, endedAt: Date.now() - 1_000, steps: [] }
        ];
        draw([tool("Task", "Audit routes", "running"), tool("Task", "Audit tests", "done", "All tests fine.")], { subagents });
        const line = screen.getByRole("button", { name: /Running 1 subagent|Running 2 subagents/ });
        expect(line.textContent).toContain("Running 1 subagent");
        fireEvent.click(line);
        const rows = screen.getAllByRole("button", { expanded: false });
        expect(rows.map((row) => row.textContent)).toEqual([expect.stringContaining("Audit routes"), expect.stringContaining("Audit tests")]);
        fireEvent.click(rows[0]!);
        expect(screen.getByText(/Now: Searching the code/)).toBeTruthy();
        fireEvent.click(rows[1]!);
        expect(screen.getByText("All tests fine.")).toBeTruthy();
    });

    it("opens every group in the detailed view", () => {
        draw([tool("Bash", "npm ci")], { detailed: true });
        expect(screen.getAllByRole("button")[0]!.getAttribute("aria-expanded")).toBe("true");
    });
});
