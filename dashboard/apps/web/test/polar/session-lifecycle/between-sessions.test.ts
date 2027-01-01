import { describe, expect, it } from "vitest";
import * as shared from "@/lib/agents/session-lifecycle-shared";

const sender = { id: "s-1", title: 'Back "end"' };
const at = (seconds: number) => new Date(seconds * 1000);

describe("a question from one session to another", () => {
    it("is read back as the sender's, and does not ask for a second message", () => {
        const asked = shared.messageFromSession(sender, "Which port?", true);
        expect(asked.startsWith(shared.FROM_SESSION_PREFIX)).toBe(true);
        expect(asked).not.toContain("agent_session_send_message");
        expect(shared.readSessionMessage(asked)).toEqual({
            id: "s-1",
            title: "Back  end ",
            text: "Which port?"
        });
    });
    it("takes only what was said after the question arrived", () => {
        const waiting = { deliveredAt: null, status: "needs_you", answeredAt: at(1) };
        expect(shared.askState(waiting)).toBe("waiting");
        const delivered = { deliveredAt: at(5), status: "needs_you", answeredAt: at(1) };
        expect(shared.askState(delivered)).toBe("waiting");
        expect(shared.askState({ ...delivered, answeredAt: at(9) })).toBe("answered");
        expect(shared.askState({ ...delivered, status: "working", answeredAt: at(9) })).toBe(
            "waiting"
        );
        expect(shared.askState({ ...delivered, status: "failed" })).toBe("failed");
    });
});
