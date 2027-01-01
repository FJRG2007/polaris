// @vitest-environment jsdom

/**
 * A notification destination and a project webhook keep their URL encrypted, so
 * the page cannot compare it: the server is asked as it is typed, and the dialog
 * names the entry it repeats, holds Add, and "Show it" lands on that row.
 */

import { MessagesWrapper } from "../setup/i18n";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));

const destinationTaken = vi.fn(
    async (_input: unknown): Promise<{ id: string; name: string } | null> => null
);
const createDestination = vi.fn(async (_input: unknown) => ({}));
vi.mock("@/app/(app)/account/notifications/actions", () => ({
    createDestinationAction: (input: unknown) => createDestination(input),
    destinationTakenAction: (input: unknown) => destinationTaken(input),
    deleteDestinationAction: async () => ({}),
    setDestinationEnabledAction: async () => ({}),
    setDestinationMinLevelAction: async () => ({}),
    testDestinationAction: async () => ({})
}));

const webhookTaken = vi.fn(
    async (_input: unknown): Promise<{ id: string; name: string } | null> => null
);
const createWebhook = vi.fn(async (_input: unknown) => ({}));
vi.mock("@/app/(app)/apps/deploy/project-actions", () => ({
    createProjectWebhookAction: (input: unknown) => createWebhook(input),
    projectWebhookTakenAction: (input: unknown) => webhookTaken(input),
    deleteProjectWebhookAction: async () => ({}),
    listProjectWebhooksAction: async () => ({ webhooks: [HOOK], canManage: true }),
    setProjectWebhookEnabledAction: async () => ({}),
    testProjectWebhookAction: async () => ({})
}));

const { DestinationsCard } = await import("@/app/(app)/account/notifications/destinations-card");
const { ProjectWebhooks } = await import("@/components/project-webhooks");

const DESTINATION = {
    id: "fixture-destination-1",
    kind: "webhook" as const,
    name: "Team chat",
    format: null,
    minLevel: "warning" as const,
    projects: [],
    targetHint: "chat.example.test/...",
    enabled: true,
    status: "ok",
    lastError: null,
    lastUsedAt: null
};

const HOOK = {
    id: "fixture-webhook-1",
    name: "Deploys",
    format: "json" as const,
    targetHint: "hooks.example.test/...",
    events: [],
    enabled: true,
    status: "ok",
    lastError: null,
    lastUsedAt: null,
    createdAt: "2026-10-01T00:00:00.000Z"
};

afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    destinationTaken.mockResolvedValue(null);
    webhookTaken.mockResolvedValue(null);
});

describe("adding a notification destination", () => {
    it("names the destination already posting there and holds Add", async () => {
        destinationTaken.mockResolvedValue({ id: DESTINATION.id, name: DESTINATION.name });
        render(<DestinationsCard destinations={[DESTINATION as never]} smsReady={false} />, {
            wrapper: MessagesWrapper
        });
        fireEvent.click(screen.getByRole("button", { name: "Add" }));
        fireEvent.change(screen.getByPlaceholderText("Ops channel"), {
            target: { value: "Again" }
        });
        fireEvent.change(screen.getByPlaceholderText("https://discord.com/api/webhooks/..."), {
            target: { value: "https://chat.example.test/hooks/T1/AbC" }
        });
        expect(await screen.findByText("Already on your list as Team chat.")).toBeTruthy();
        const adds = screen.getAllByRole("button", { name: "Add" });
        expect((adds[adds.length - 1] as HTMLButtonElement).disabled).toBe(true);
        fireEvent.click(screen.getByRole("button", { name: "Show it" }));
        await waitFor(() =>
            expect(document.activeElement?.id).toBe("listed-destination-fixture-destination-1")
        );
        expect(createDestination).not.toHaveBeenCalled();
    });

    it("asks nothing until the form is complete, and says nothing for a new target", async () => {
        render(<DestinationsCard destinations={[DESTINATION as never]} smsReady={false} />, {
            wrapper: MessagesWrapper
        });
        fireEvent.click(screen.getByRole("button", { name: "Add" }));
        fireEvent.change(screen.getByPlaceholderText("https://discord.com/api/webhooks/..."), {
            target: { value: "https://chat.example.test/hooks/T2/new" }
        });
        await new Promise((resolve) => setTimeout(resolve, 500));
        expect(destinationTaken).not.toHaveBeenCalled();
        fireEvent.change(screen.getByPlaceholderText("Ops channel"), { target: { value: "New" } });
        await waitFor(() => expect(destinationTaken).toHaveBeenCalledTimes(1));
        expect(screen.queryByText(/Already on your list/)).toBeNull();
    });
});

describe("adding a project webhook", () => {
    it("names the webhook already posting to the URL and holds Add", async () => {
        webhookTaken.mockResolvedValue({ id: HOOK.id, name: HOOK.name });
        render(<ProjectWebhooks projectId="00000000-0000-7000-8000-000000000001" />, {
            wrapper: MessagesWrapper
        });
        fireEvent.click(await screen.findByRole("button", { name: "Add endpoint" }));
        fireEvent.change(screen.getByPlaceholderText("Team channel"), {
            target: { value: "Again" }
        });
        fireEvent.change(screen.getByPlaceholderText("https://discord.com/api/webhooks/..."), {
            target: { value: "https://hooks.example.test/in" }
        });
        expect(await screen.findByText("Already on your list as Deploys.")).toBeTruthy();
        expect(webhookTaken).toHaveBeenCalledWith({
            projectId: "00000000-0000-7000-8000-000000000001",
            url: "https://hooks.example.test/in"
        });
        const adds = screen.getAllByRole("button", { name: "Add endpoint" });
        const submit = adds[adds.length - 1] as HTMLButtonElement;
        expect(submit.getAttribute("aria-disabled")).toBe("true");
        fireEvent.click(submit);
        expect(createWebhook).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole("button", { name: "Show it" }));
        await waitFor(() =>
            expect(document.activeElement?.id).toBe("listed-project-webhook-fixture-webhook-1")
        );
    });
});
