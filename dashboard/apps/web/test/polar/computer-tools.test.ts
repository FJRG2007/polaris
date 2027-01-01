import * as core from "@polaris/core";
import type { ModelMessage } from "ai";
import { describe, expect, it, vi } from "vitest";
import { callKind } from "@/lib/polar/permission-gate";
import { chatSendRoute } from "@/lib/polar/shared";
import { computerHighRisk, usingComputer } from "@/lib/polar/computer-steps";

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
            scene: { elements: [{ id: "e1", role: "button", name: "Send", box: [5, 5, 10, 10] }], focus: null, unknownSite: false },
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

    const element = (id: string, role: string, name: string, box: [number, number, number, number]) => ({ id, role, name, box });
    const scene: core.ComputerScene = {
        elements: [
            element("e1", "toolbar", "Format", [0, 0, 400, 40]),
            element("e2", "button", "Bold", [10, 5, 20, 20]),
            element("e3", "button", "Enviar", [100, 100, 60, 20]),
            element("e4", "button", "", [200, 100, 20, 20]),
            element("e5", "edit", "Search mail", [0, 200, 200, 20]),
            element("e6", "edit", "Message Ana", [0, 300, 200, 20]),
            element("e7", "document", "Page 1", [0, 400, 200, 200])
        ],
        focus: { role: "edit", name: "Message Ana" },
        unknownSite: false
    };
    const asks = (input: Record<string, unknown>) => computerHighRisk(input, scene);

    it("judges a point on the smallest element under it, never on the model's words alone", () => {
        expect(asks({ action: "click", x: 15, y: 10, target: "Bold" })).toBe(false);
        expect(asks({ action: "click", x: 110, y: 105, target: "a button" })).toBe(true);
        expect(asks({ action: "click", x: 900, y: 900, target: "Bold" })).toBe(true);
        expect(asks({ action: "click", element: "e4", target: "the icon" })).toBe(true);
        expect(asks({ action: "click", element: "e99" })).toBe(true);
        expect(asks({ action: "drag", element: "e2", toX: 110, toY: 105 })).toBe(true);
        expect(computerHighRisk({ action: "click", target: "Bold" }, null)).toBe(true);
        expect(asks({ action: "scroll" })).toBe(false);
    });

    it("asks before Enter anywhere it may send", () => {
        expect(asks({ action: "keys", keys: "enter" })).toBe(true);
        expect(asks({ action: "keys", keys: "ctrl+enter", element: "e7" })).toBe(true);
        expect(asks({ action: "keys", keys: "enter", element: "e7" })).toBe(false);
        expect(asks({ action: "keys", keys: "enter", element: "e5" })).toBe(false);
        expect(asks({ action: "type", text: "hi\n" })).toBe(true);
        expect(asks({ action: "type", text: "hi" })).toBe(false);
        expect(asks({ action: "type", element: "e5", text: "invoice\n" })).toBe(false);
        // Typing at a button presses it first.
        expect(asks({ action: "type", element: "e3", text: "x" })).toBe(true);
        expect(asks({ action: "keys", keys: "shift+delete" })).toBe(true);
    });

    it("reads the risky words of other languages", () => {
        for (const word of ["Löschen", "Envoyer", "Acquista", "Excluir", "Verwijderen", "Wyślij", "送信する", "删除", "삭제", "BEZAHLEN", "Ｓｅｎｄ"])
            expect(core.isRiskyWords(word), word).toBe(true);
        for (const word of ["Bold", "Abrir", "設定", "Sender name"]) expect(core.isRiskyWords(word), word).toBe(false);
    });

    it("never allows anything in a browser whose page it cannot read", async () => {
        const run = vi.fn(async (): Promise<core.ComputerAnswer> => ({
            ok: true,
            text: "Window: x (Chrome)",
            scene: { elements: [element("e1", "button", "Allow once", [0, 0, 10, 10])], focus: null, unknownSite: true }
        }));
        const use = polarComputerTools([desk], { taskId: "t1", images: false, run });
        await use.tools.computer_look!.execute!({}, call("a"));
        const pressed = await use.tools.computer_act!.execute!({ action: "click", element: "e1" }, call("b"));
        expect(pressed).toMatchObject({ ok: false });
        expect(run).toHaveBeenCalledTimes(1);
    });

    it("redirects instead of queuing while the computer is in use", () => {
        const using = [{ role: "assistant", parts: [{ type: "tool-computer_act" }] }];
        expect(usingComputer(using)).toBe(true);
        expect(usingComputer([{ role: "assistant", parts: [{ type: "text" }] }])).toBe(false);
        expect(chatSendRoute({ busy: true, waitingApproval: false, queued: 0, computer: true })).toBe("redirect");
        expect(chatSendRoute({ busy: true, waitingApproval: false, queued: 0 })).toBe("queue");
        // An edit is not a new message to queue, even with the queue full.
        expect(chatSendRoute({ busy: true, waitingApproval: false, queued: 99, editing: true })).toBe("stop-then-edit");
    });

    it("logs the app and the kind of step, never what was typed", async () => {
        const record = vi.fn();
        const use = polarComputerTools([desk], { taskId: "t1", images: false, record, run: async () => ({ ok: true, text: "", app: "Notes" }) });
        await use.tools.computer_act!.execute!({ action: "type", text: "a private line" }, call("a"));
        expect(record).toHaveBeenCalledWith("c1", "Notes", "type");
        expect(JSON.stringify(record.mock.calls)).not.toContain("private");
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
