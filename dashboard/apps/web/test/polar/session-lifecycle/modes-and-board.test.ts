/**
 * "auto" reaches every place a permission mode goes - Claude Code's own flag
 * and Shift+Tab cycle, Codex, ACP agents (falling back to asking where an
 * agent has no auto of its own), an older desktop runner (told "ask") - and a
 * failed turn files a session under Failed on the board, never Done.
 */

import { describe, expect, it } from "vitest";
import * as core from "@polaris/core";
import * as board from "@/lib/agents/session-board";
import { MODE_SETTINGS } from "@/lib/agents/codex/protocol";
import { acpBinding, acpModeFor } from "@/lib/agents/acp/providers";
import { modePresses } from "@/lib/agents/session-commands";
import { PERMISSION_MODES } from "@/lib/polar/native/tools";
import { ACP_MODES } from "@/lib/polar/native/acp-agent";
import { turnFailureMark } from "@/lib/agents/session-service";

describe("auto mode", () => {
    it("is a mode sessions and the native engine know", () => {
        expect(core.SESSION_PERMISSION_MODES).toContain("auto");
        expect(core.sessionPermissionMode("auto")).toBe("auto");
        expect(PERMISSION_MODES).toContain("auto");
        expect(ACP_MODES.map((mode) => mode.id)).toContain("auto");
    });

    it("is Claude Code's own auto mode on its command line", () => {
        expect(core.permissionModeArgs("claude", "auto")).toEqual(["--permission-mode", "auto"]);
        expect(core.permissionModeArgs("codex", "auto")).toBeNull();
    });

    it("is what Codex calls asking before leaving the checkout", () => {
        expect(MODE_SETTINGS.auto).toEqual({
            approvalPolicy: "on-request",
            sandbox: "workspace-write",
            sandboxPolicy: { type: "workspaceWrite" }
        });
    });

    it("takes an ACP agent's auto where it has one, and asks where it has none", () => {
        const claude = acpBinding("claude")!;
        expect(acpModeFor(claude, "auto", [{ id: "default" }, { id: "auto" }])).toBe("auto");
        expect(acpModeFor(claude, "auto", [{ id: "default" }])).toBe("default");
        const cursor = acpBinding("cursor")!;
        expect(acpModeFor(cursor, "auto", [{ id: "agent" }, { id: "plan" }])).toBe("agent");
        const kimchi = acpBinding("kimchi")!;
        expect(acpModeFor(kimchi, "auto", [{ id: "auto" }, { id: "default" }])).toBe("auto");
    });

    it("is told to a desktop runner as ask, the safe side an older one understands", () => {
        expect(core.runnerPermissionMode("auto")).toBe("ask");
        expect(core.runnerPermissionMode("plan")).toBe("plan");
    });

    it("sits after bypass in Claude Code's Shift+Tab cycle, only when one end is auto", () => {
        expect(modePresses("full", "auto")).toBe(1);
        expect(modePresses("auto", "ask")).toBe(1);
        expect(modePresses("plan", "ask")).toBe(2);
    });
});

describe("a failed turn", () => {
    it("is marked by turn.failed and cleared by the next prompt or a clean end", () => {
        expect(turnFailureMark([{ kind: "turn.failed" }], false).turnFailedAt).toBeInstanceOf(Date);
        expect(turnFailureMark([{ kind: "turn.failed" }, { kind: "prompt" }], false)).toEqual({ turnFailedAt: null });
        expect(turnFailureMark([{ kind: "turn.end" }], false)).toEqual({ turnFailedAt: null });
        expect(turnFailureMark([{ kind: "tool.start" }], false)).toEqual({});
        expect(turnFailureMark([{ kind: "turn.failed" }], true)).toEqual({});
    });

    it("files a session under Failed, apart from Done", () => {
        expect(board.BOARD_COLUMNS).toContain("failed");
        expect(board.boardColumnOf("idle", [], true)).toBe("failed");
        expect(board.boardColumnOf("terminated", [], true)).toBe("failed");
        expect(board.boardColumnOf("terminated", [], false)).toBe("done");
        // Work that landed is done, whatever its last turn said.
        expect(board.boardColumnOf("merged", [], true)).toBe("done");
    });

    it("narrows the board to one of the viewer's tags", () => {
        expect(board.BOARD_FILTERS.parse({ tag: "Infra" })).toEqual({ tag: "infra" });
        expect(board.filterQuery({ tag: "infra" })).toBe("tag=infra");
        expect(board.storedFilters(JSON.stringify({ tag: "<x>" }))).toEqual({});
    });
});
