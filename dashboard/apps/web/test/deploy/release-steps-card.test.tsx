// @vitest-environment jsdom

/** The card around a deploy: what it accepts, and what it stores. */

import { afterEach, expect, it, vi } from "vitest";
import { MessagesWrapper } from "../setup/i18n";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { releaseStepsSchema } from "@/lib/deploy/release-steps-schema";

const setReleaseStepsAction = vi.fn(async (): Promise<{ error?: string }> => ({}));
vi.mock("@/app/(app)/apps/deploy/deploy-behaviour-actions", () => ({
    releaseStepsAction: async () => ({ steps: { preDeployCommand: null, drainSeconds: 10 } }),
    setReleaseStepsAction
}));

const { ReleaseStepsCard } = await import("@/app/(app)/apps/deploy/release-steps-card");
afterEach(cleanup);

it("stores the command and the seconds the old version stays", async () => {
    const page = render(<ReleaseStepsCard applicationId="app-1" canConfigure />, {
        wrapper: MessagesWrapper
    });
    fireEvent.change(await page.findByLabelText(/Run before the deploy/), {
        target: { value: "  npm run migrate " }
    });
    const drain = page.getByLabelText(/Seconds the old version stays/);
    fireEvent.change(drain, { target: { value: "5" } });
    expect(page.container.textContent).toContain("Between 10 and 600 seconds.");
    fireEvent.change(drain, { target: { value: "45" } });
    fireEvent.click(page.getByRole("button", { name: /save/i }));
    await waitFor(() =>
        expect(setReleaseStepsAction).toHaveBeenCalledWith("app-1", {
            preDeployCommand: "npm run migrate",
            drainSeconds: 45
        })
    );
});

it("takes one line, and an empty one as none", () => {
    const read = (preDeployCommand: string) =>
        releaseStepsSchema.safeParse({ preDeployCommand, drainSeconds: 10 });
    expect(read("a\nb").success).toBe(false);
    expect(read("  ").data?.preDeployCommand).toBeNull();
});
