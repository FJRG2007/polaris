// "Confirm it is you" asks through server actions, and loading the real ones
// loads the session and the environment it validates. Every screen that can
// start a transfer - a chat member's menu among them - reaches them, so they
// answer "nothing to confirm" here; a test that needs the real actions unmocks
// them.
import { vi } from "vitest";

vi.mock("@/app/(app)/account/step-up-actions", () => ({
    stepUpOptionsAction: async () => ({ choices: [] }),
    sendStepUpCodeAction: async () => ({}),
    proveStepUpAction: async () => ({}),
    stepUpRemainingAction: async () => ({ remainingMs: 0 })
}));
