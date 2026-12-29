// @vitest-environment jsdom
/** The longest a query may run: saved as it is picked, and put back if refused. */

import { MessagesWrapper } from "../setup/i18n";
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";

Element.prototype.scrollIntoView ??= () => undefined;

const save = vi.fn(async (): Promise<{ error?: string }> => ({}));
vi.mock("@/app/(app)/apps/deploy/database-actions", () => ({ setQueryLimitAction: save }));

const { QueryLimitField } = await import("@/app/(app)/apps/deploy/query-limit");

afterEach(() => {
    cleanup();
    vi.clearAllMocks();
});

const draw = (seconds: number) =>
    render(<QueryLimitField databaseId="db" seconds={seconds} manage />, {
        wrapper: MessagesWrapper
    });

async function pick(page: ReturnType<typeof draw>, name: string) {
    fireEvent.click(page.getByRole("combobox", { name: "Longest query" }));
    fireEvent.click(await page.findByRole("option", { name }));
}

it("saves the limit picked", async () => {
    const page = draw(0);
    expect(page.getByRole("combobox").textContent).toContain("No limit");
    await pick(page, "5 min");
    await waitFor(() => expect(save).toHaveBeenCalledWith("db", 300));
    expect(page.getByRole("combobox").textContent).toContain("5 min");
});

it("puts the old one back when it is refused", async () => {
    save.mockResolvedValueOnce({ error: "The database refused it" });
    const page = draw(60);
    await pick(page, "30 seconds");
    await page.findByText("The database refused it");
    expect(page.getByRole("combobox").textContent).toContain("1 min");
});

it("shows a limit somebody set by hand", () => {
    expect(draw(45).getByRole("combobox").textContent).toContain("45 seconds");
});
