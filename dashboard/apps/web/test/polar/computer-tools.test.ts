import * as core from "@polaris/core";
import type { ModelMessage } from "ai";
import { describe, expect, it, vi } from "vitest";
import { callKind } from "@/lib/polar/permission-gate";
import { computerHighRisk } from "@/lib/polar/computer-steps";

vi.mock("@/lib/computers/computer-bus", () => ({ onRunnerLive: vi.fn(), publishRunnerLive: vi.fn() }));

const { polarComputerTools, keepLastShots } = await import("@/lib/polar/computer-tools");
const { runComputerStep } = await import("@/lib/computers/computer-workspace");

const desk = { id: "c1", name: "Desk" };
const call = (toolCallId: string) => ({ toolCallId, messages: [] }) as never;

describe("Polar's computer tools", () => {
    it("never sends a step to a desktop that did not say it takes them", async () => {
        const send = vi.fn(async () => true);
        const old = { features: async () => ["workspace-read"], send, listen: vi.fn() };
        expect(await runComputerStep("r1", "t1", { kind: "end" }, old)).toBeNull();
        expect(send).not.toHaveBeenCalled();
    });

    it("fences what a window says, and keeps the screenshot out of the stored result", async () => {
        const run = vi.fn(async (): Promise<core.ComputerAnswer> => ({
            ok: true,
            text: 'Window: Mail (Mail)\ne1 button "Send" @10,10',
            image: { data: "QUJD", width: 10, height: 10 }
        }));
        const use = polarComputerTools([desk], { taskId: "t1", images: true, run });
        const look = use.tools.computer_look!;
        const output = (await look.execute!({}, call("a"))) as { text: string };
        expect(output.text).toContain("<untrusted_web_content");
        expect(JSON.stringify(output)).not.toContain("QUJD");
        const seen = look.toModelOutput!({ toolCallId: "a", input: {}, output } as never);
        expect(JSON.stringify(seen)).toContain("QUJD");
        // The element's own words decide, even when the model calls it something mild.
        await expect(use.approval.computer_act({ action: "click", element: "e1", target: "the button" })).resolves.toBe("user-approval");
        await use.end();
        expect(run).toHaveBeenLastCalledWith("c1", "t1", { kind: "end" });
    });

    it("says what the computer refused, and that an older one did not answer", async () => {
        const refused = polarComputerTools([desk], { taskId: "t1", images: false, run: async () => ({ ok: false, code: "protected", app: "Keys" }) });
        expect(await refused.tools.computer_look!.execute!({}, call("a"))).toMatchObject({ ok: false, text: expect.stringContaining("never available") });
        const silent = polarComputerTools([desk], { taskId: "t1", images: false, run: async () => null });
        expect(await silent.tools.computer_look!.execute!({}, call("b"))).toMatchObject({ ok: false, text: expect.stringContaining("newest Polaris app") });
    });

    it("asks before buying, sending, deleting or accepting, and before a click nobody named", () => {
        expect(computerHighRisk({ action: "click", target: "Send button" }, null)).toBe(true);
        expect(computerHighRisk({ action: "click" }, null)).toBe(true);
        expect(computerHighRisk({ action: "keys", keys: "shift+delete" }, null)).toBe(true);
        expect(computerHighRisk({ action: "click", target: "Aceptar condiciones, accept" }, null)).toBe(true);
        expect(computerHighRisk({ action: "click", target: "Bold" }, null)).toBe(false);
        expect(computerHighRisk({ action: "scroll" }, null)).toBe(false);
    });

    it("leaves an action to the tool's own approval in every mode but a block", () => {
        expect(callKind("computer_act", { action: "click" }, undefined)).toMatchObject({ risky: true, highRisk: false });
        expect(callKind("computer_look", {}, undefined)).toMatchObject({ risky: false, highRisk: false });
    });

    it("keeps only the last two screenshots in what is sent again", () => {
        const result = (id: string): ModelMessage => ({
            role: "tool",
            content: [
                {
                    type: "tool-result",
                    toolCallId: id,
                    toolName: "computer_act",
                    output: { type: "content", value: [{ type: "text", text: id }, { type: "file", mediaType: "image/jpeg", data: { type: "data", data: "QUJD" } }] }
                }
            ]
        }) as never;
        const sent = keepLastShots([result("a"), result("b"), result("c")]);
        const files = sent.map((message) => JSON.stringify(message).includes('"file"'));
        expect(files).toEqual([false, true, true]);
        expect(JSON.stringify(sent[0])).toContain('"text":"a"');
    });
});
