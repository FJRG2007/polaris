import { claudeHookSettings, hookScript, STATUS_LINE_EVENT } from "@/lib/agents/session-hooks";
import { mkdtempSync, readFileSync, writeFileSync, chmodSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { tmpdir } from "node:os";
import { join } from "node:path";

describe("the status line that reports plan usage", () => {
    it("is set only when asked for", () => {
        expect(claudeHookSettings("/s/hook.sh")).not.toHaveProperty("statusLine");
        expect(claudeHookSettings("/s/hook.sh", { reportLimits: true }).statusLine).toEqual({
            type: "command",
            command: `POLARIS_HOOK_EVENT=${STATUS_LINE_EVENT} sh '/s/hook.sh'`
        });
    });

    it("posts the payload under its event name and prints nothing", () => {
        const dir = mkdtempSync(join(tmpdir(), "status-line-"));
        try {
            const sent = join(dir, "sent").replaceAll("\\", "/");
            writeFileSync(join(dir, "curl"), `#!/bin/sh\ncat >> '${sent}'\n`);
            chmodSync(join(dir, "curl"), 0o755);
            writeFileSync(
                join(dir, "hook.sh"),
                hookScript(
                    "https://example.invalid/events",
                    "fake",
                    "https://example.invalid/permission",
                    {
                        guardUrl: "https://example.invalid/guard"
                    }
                )
            );
            const printed = execFileSync(
                "sh",
                ["-c", 'PATH="$(pwd):$PATH" POLARIS_HOOK_EVENT=StatusLine sh hook.sh'],
                {
                    cwd: dir,
                    input: '{"rate_limits":{"five_hour":{"used_percentage":12}}}'
                }
            );
            expect(printed.toString()).toBe("");
            expect(JSON.parse(readFileSync(sent, "utf8"))).toEqual({
                rate_limits: { five_hour: { used_percentage: 12 } },
                hook_event_name: "StatusLine"
            });
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });
});
