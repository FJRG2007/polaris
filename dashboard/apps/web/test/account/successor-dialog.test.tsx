// @vitest-environment jsdom
/**
 * The "Add a successor" dialog offers nothing after the search until somebody
 * else has been picked: not the confirmation code, not the consent, and the add
 * button says why it is unavailable instead of going through.
 *
 * The field is the shared people picker. Your own name, username or address
 * lists nobody - the search leaves you out - rather than answering in red.
 */

import { withMessages } from "../setup/i18n";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const search = vi.fn(async (_term: string) => ({ results: [] as unknown[] }));
const setSuccessor = vi.fn(async (_input: unknown) => ({}));

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {}, push: () => {} }) }));
vi.mock("../../src/app/(app)/account/security/successor-actions", () => ({
    searchSuccessorsAction: (term: string) => search(term),
    setSuccessorAction: (input: unknown) => setSuccessor(input),
    clearSuccessorAction: async () => ({})
}));
vi.mock("@/components/step-up-fields", () => ({
    StepUpFields: (props: { purpose: string; onChange: (proof: unknown) => void }) => (
        <button
            type="button"
            data-testid="step-up"
            data-purpose={props.purpose}
            onClick={() => props.onChange({ proof: "email", code: "123456" })}
        >
            code
        </button>
    )
}));
vi.mock("@/lib/step-up-proof-client", () => ({
    stepUpProofToSend: async (proof: unknown) => proof
}));

const { SuccessorCard } = await import("../../src/app/(app)/account/security/successor-card");

function open() {
    render(withMessages(<SuccessorCard successor={null} />));
    fireEvent.click(screen.getByRole("button", { name: /add successor/i }));
}

function type(value: string) {
    fireEvent.change(screen.getByLabelText(/search by username/i), { target: { value } });
}

beforeEach(() => {
    vi.clearAllMocks();
});
afterEach(cleanup);

const ANA = { id: "user-heir", name: "Ana Garcia", username: "ana" };

describe("the add-successor dialog", () => {
    it("offers no code and no consent before anybody is picked, and the add button explains", () => {
        open();
        expect(screen.queryByTestId("step-up")).toBeNull();
        expect(screen.queryByText(/you acknowledge that you own this account/i)).toBeNull();
        const add = screen.getAllByRole("button", { name: /add successor/i }).at(-1)!;
        expect(add.getAttribute("aria-disabled")).toBe("true");
        expect(screen.getByText("Pick the person first.")).toBeTruthy();
    });

    it("lists nobody for your own address, with no error and nothing offered", async () => {
        open();
        type("second@example.test");
        await waitFor(() => expect(search).toHaveBeenCalledWith("second@example.test"));
        expect(await screen.findByText("Nobody found.")).toBeTruthy();
        expect(screen.queryByRole("alert")).toBeNull();
        expect(screen.queryByTestId("step-up")).toBeNull();
        const add = screen.getAllByRole("button", { name: /add successor/i }).at(-1)!;
        fireEvent.click(add);
        expect(setSuccessor).not.toHaveBeenCalled();
    });

    it("lists the people found with their handles, then the code, then adds the one picked", async () => {
        search.mockResolvedValue({
            results: [ANA, { id: "user-ana2", name: "Ana Garcia", username: "ana.g" }]
        });
        open();
        type("ana");
        expect(await screen.findByText("@ana")).toBeTruthy();
        expect(screen.getByText("@ana.g")).toBeTruthy();
        expect(screen.queryByTestId("step-up")).toBeNull();

        fireEvent.mouseDown(screen.getByText("@ana").closest("[role=option]")!);
        const step = await screen.findByTestId("step-up");
        expect(step.getAttribute("data-purpose")).toBe("account-successor-set:user-heir");
        expect(screen.getByText(/you acknowledge that you own this account/i)).toBeTruthy();

        fireEvent.click(step);
        const add = screen.getAllByRole("button", { name: /add successor/i }).at(-1)!;
        await waitFor(() => expect(add.getAttribute("aria-disabled")).toBeNull());
        fireEvent.click(add);
        await waitFor(() => expect(setSuccessor).toHaveBeenCalledOnce());
        // The text that offered them goes with the pick, so the server can run
        // the same search and find them in it.
        expect(setSuccessor.mock.calls[0]![0]).toMatchObject({
            identifier: "ana",
            userId: "user-heir"
        });
    });

    it("takes the code away again when the person picked is removed", async () => {
        search.mockResolvedValue({ results: [ANA] });
        open();
        type("ana");
        fireEvent.mouseDown((await screen.findByText("@ana")).closest("[role=option]")!);
        await screen.findByTestId("step-up");
        fireEvent.click(screen.getByRole("button", { name: "Remove Ana Garcia" }));
        await waitFor(() => expect(screen.queryByTestId("step-up")).toBeNull());
        expect(screen.getByText("Pick the person first.")).toBeTruthy();
    });

    it("says the search failed when it could not ask", async () => {
        search.mockRejectedValue(new Error("offline"));
        open();
        type("ana");
        expect(await screen.findByText("Could not search. Try again.")).toBeTruthy();
    });
});
