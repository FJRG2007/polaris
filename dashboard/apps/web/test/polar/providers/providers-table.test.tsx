// @vitest-environment jsdom

/**
 * The providers table: one row per provider with logo and name first, its
 * figures, a row that opens the existing key editor through the hub, its
 * actions on one line (Test, Edit, Add a key), Test linking to Polar's chat
 * on that provider with only the table's owner's keys, and shown disabled
 * with the reason while no key of it can be spent or none is for the reader, and a search that asks the server again.
 */

import type { ReactNode } from "react";
import { MessagesWrapper } from "../../setup/i18n";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProviderTableRow } from "@/lib/polar/providers-table";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

vi.mock("next/link", () => ({
    default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => (
        <a href={href} {...rest}>
            {children}
        </a>
    )
}));

const push = vi.fn();
const setScope = vi.fn(async (_value: string) => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
vi.mock("@/app/(app)/scope-actions", () => ({
    setWorkspaceScopeAction: (value: string) => setScope(value)
}));

const { ProvidersTable, nextProviderSort, DEFAULT_QUERY } =
    await import("@/components/polar/providers-table");
const { ConnectionHub, useHubFlow } = await import("@/components/model-keys/connection-hub");

afterEach(cleanup);

function row(over: Partial<ProviderTableRow> = {}): ProviderTableRow {
    return {
        slug: "groq",
        name: "Groq",
        keys: 2,
        enabled: 1,
        usable: 1,
        reachable: true,
        probe: { ready: 1, refused: 1, unknown: 0 },
        coolingUntil: null,
        lastUsedAt: null,
        monthSpendUsd: 1.5,
        strategy: "failover",
        firstKeyId: "0190a000-0000-7000-8000-000000000001",
        ...over
    };
}

/** Stands in for the key table's editor and Add dialog, recording what opened. */
function Flows({ edit, add }: { edit: (id?: string) => void; add: (slug?: string) => void }) {
    useHubFlow("edit", (id) => edit(id), []);
    useHubFlow("key", (slug) => add(slug), []);
    return null;
}

function draw(
    items: ProviderTableRow[],
    load = vi.fn(async () => ({ items, next: null })),
    test: { payer: "own" | "instance"; keyOwner?: "account" | "org"; orgId?: string } = {
        payer: "own",
        keyOwner: "account"
    }
) {
    const edit = vi.fn();
    const add = vi.fn();
    render(
        <ConnectionHub>
            <Flows edit={edit} add={add} />
            <ProvidersTable first={{ items, next: null }} load={load} test={test} />
        </ConnectionHub>,
        { wrapper: MessagesWrapper }
    );
    return { edit, add, load };
}

describe("providers table", () => {
    it("draws one row per provider with its figures", () => {
        draw([row()]);
        const line = screen.getByRole("row", { name: "Edit the keys of Groq" });
        expect(within(line).getByText("Groq")).toBeTruthy();
        expect(within(line).getByText("1/2")).toBeTruthy();
        expect(within(line).getByText("1 refused / 1 ready")).toBeTruthy();
        expect(within(line).getByText("Never")).toBeTruthy();
        expect(within(line).getByText("In order")).toBeTruthy();
    });

    it("fits the normal settings width: no wide opt-in, cool-down under the name", () => {
        draw([row({ coolingUntil: "2099-01-01T00:00:00.000Z" })]);
        expect(document.querySelector("[data-wide]")).toBeNull();
        const line = screen.getByRole("row", { name: "Edit the keys of Groq" });
        expect(within(line).getByText(/Cooling until/)).toBeTruthy();
        expect(screen.queryByRole("columnheader", { name: /Cooling until/ })).toBeNull();
    });

    it("opens the existing key editor on the provider's first key", () => {
        const { edit } = draw([row()]);
        fireEvent.click(screen.getByRole("row", { name: "Edit the keys of Groq" }));
        expect(edit).toHaveBeenCalledWith("0190a000-0000-7000-8000-000000000001");
        fireEvent.click(screen.getByRole("button", { name: "Edit Groq" }));
        expect(edit).toHaveBeenCalledTimes(2);
    });

    it("adds a key for the provider without opening the editor", () => {
        const { edit, add } = draw([row()]);
        fireEvent.click(screen.getByRole("button", { name: "Add a Groq key" }));
        expect(add).toHaveBeenCalledWith("groq");
        expect(edit).not.toHaveBeenCalled();
    });

    it("links Test to Polar's chat on that provider", () => {
        draw([row()]);
        const test = screen.getByRole("link", { name: "Test Groq in Polar" });
        expect(test.getAttribute("href")).toBe("/polar?try=groq&payer=own&keys=account");
    });

    it("tests the deployment's keys from the deployment's table", () => {
        draw([row()], undefined, { payer: "instance" });
        const test = screen.getByRole("link", { name: "Test Groq in Polar" });
        expect(test.getAttribute("href")).toBe("/polar?try=groq&payer=instance");
    });

    it("tests an organization's keys from that organization's shelf", async () => {
        push.mockClear();
        setScope.mockClear();
        draw([row()], undefined, { payer: "own", keyOwner: "org", orgId: "o1" });
        fireEvent.click(screen.getByRole("link", { name: "Test Groq in Polar" }));
        await waitFor(() =>
            expect(push).toHaveBeenCalledWith("/polar?try=groq&payer=own&keys=org")
        );
        expect(setScope).toHaveBeenCalledWith("org:o1");
    });

    it("shows Test disabled with the reason while no key can be spent", () => {
        draw([row({ usable: 0 })]);
        expect(screen.queryByRole("link", { name: /Test Groq/ })).toBeNull();
        const test = screen.getByRole("button", { name: /Test Groq in Polar/ });
        expect(test.getAttribute("aria-disabled")).toBe("true");
        expect(test.getAttribute("title")).toMatch(/Turn on a key/);
    });

    it("shows Test disabled with the reason when none of the keys is for the reader", () => {
        draw([row({ reachable: false })]);
        expect(screen.queryByRole("link", { name: /Test Groq/ })).toBeNull();
        const test = screen.getByRole("button", { name: /Test Groq in Polar/ });
        expect(test.getAttribute("aria-disabled")).toBe("true");
        expect(test.getAttribute("title")).toMatch(/available to you/);
    });

    it("asks the server again for a search, and says when nothing matches", async () => {
        const load = vi.fn(async () => ({ items: [] as ProviderTableRow[], next: null }));
        draw([row()], load);
        fireEvent.change(screen.getByRole("searchbox", { name: "Search providers" }), {
            target: { value: "zzz" }
        });
        await waitFor(() => expect(load).toHaveBeenCalled());
        const [, params] = load.mock.calls.at(-1) as unknown as [string | null, { q: string }];
        expect(params.q).toBe("zzz");
        await waitFor(() =>
            expect(screen.getByText("No provider matches that search.")).toBeTruthy()
        );
    });

    it("says so when the owner has no keys", () => {
        draw([]);
        expect(screen.getByText("No provider keys yet.")).toBeTruthy();
    });
});

describe("sorting by a header", () => {
    it("sorts words A-Z and figures biggest first, flips, then returns to by name", () => {
        const spend = nextProviderSort(DEFAULT_QUERY, "spend");
        expect(spend).toMatchObject({ sort: "spend", dir: "desc" });
        expect(nextProviderSort(spend, "spend")).toMatchObject({ sort: "spend", dir: "asc" });
        expect(nextProviderSort(nextProviderSort(spend, "spend"), "spend")).toMatchObject({
            sort: "name",
            dir: "asc"
        });
        expect(nextProviderSort(DEFAULT_QUERY, "name")).toMatchObject({
            sort: "name",
            dir: "desc"
        });
    });
});
