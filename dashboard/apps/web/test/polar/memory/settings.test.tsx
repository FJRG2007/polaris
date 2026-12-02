// @vitest-environment jsdom
/**
 * Polar settings > Memory: the notes with their type and scope, search and
 * filters, a draft judged as it is typed (a secret in any field refused before
 * it is sent), a refused name shown on its field, pins put back when the
 * server says no, links between notes followed, and every word in both
 * locales.
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { MessagesWrapper } from "../../setup/i18n";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemorySettings, noteProblem } from "@/components/polar/memory-settings";

const PROJECT = "44444444-4444-4444-8444-444444444444";

const rows = [
    {
        id: "11111111-1111-4111-8111-111111111111",
        name: "units",
        description: "Prefers metric units",
        kind: "user",
        body: "How to apply: use km. See [[site-stack]] and [[gone-note]].",
        projectId: null,
        pinned: true,
        source: "chat",
        useCount: 3,
        lastUsedAt: null,
        updatedAt: "2026-11-01T00:00:00.000Z"
    },
    {
        id: "22222222-2222-4222-8222-222222222222",
        name: "site-stack",
        description: "The site runs on Next",
        kind: "project",
        body: "",
        projectId: PROJECT,
        pinned: false,
        source: "manual",
        useCount: 0,
        lastUsedAt: null,
        updatedAt: "2026-11-02T00:00:00.000Z"
    }
];

let requests: { url: string; method: string; body: unknown }[] = [];
let answers: Record<string, () => Response> = {};

beforeEach(() => {
    requests = [];
    answers = {};
    vi.stubGlobal("sessionStorage", { getItem: () => null, setItem: () => undefined, removeItem: () => undefined });
    vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string, init?: RequestInit) => {
            const method = init?.method ?? "GET";
            requests.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
            const answer = answers[`${method} ${url}`];
            if (answer) return answer();
            if (url === "/api/polar/memories" && method === "GET") {
                return Response.json({ enabled: true, memories: rows, projects: [{ id: PROJECT, name: "Site" }] });
            }
            return Response.json({ ok: true });
        })
    );
});

afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
});

async function open() {
    render(<MemorySettings />, { wrapper: MessagesWrapper });
    await screen.findByText("units");
}

describe("the list", () => {
    it("shows each note's type, scope and pin, and its details behind a disclosure", async () => {
        await open();
        expect(screen.getByText("Prefers metric units")).toBeTruthy();
        expect(screen.getByText("Only Site")).toBeTruthy();
        expect(screen.getByLabelText("Pinned")).toBeTruthy();
        expect(screen.queryByText(/use km/)).toBeNull();
        fireEvent.click(screen.getAllByRole("button", { expanded: false })[0]!);
        expect(screen.getByText(/use km/)).toBeTruthy();
        expect(screen.getByText("Saved from a chat", { exact: false })).toBeTruthy();
        expect(screen.getByText("Recalled 3 times", { exact: false })).toBeTruthy();
        // A link to a note that exists is a link; one that does not is struck out.
        expect(screen.getByTitle("No memory is named gone-note.")).toBeTruthy();
    });

    it("follows a link to the note it names and lists the backlink there", async () => {
        await open();
        fireEvent.click(screen.getAllByRole("button", { expanded: false })[0]!);
        const details = document.getElementById(`memory-details-${rows[0]!.id}`)!;
        fireEvent.click(within(details).getAllByRole("button", { name: "site-stack" })[0]!);
        const target = document.getElementById(`memory-details-${rows[1]!.id}`)!;
        expect(within(target).getByText("Linked from")).toBeTruthy();
        expect(within(target).getByRole("button", { name: "units" })).toBeTruthy();
    });

    it("searches and filters", async () => {
        await open();
        fireEvent.change(screen.getByLabelText("Search memories"), { target: { value: "next" } });
        expect(screen.queryByText("units")).toBeNull();
        expect(screen.getByText("site-stack")).toBeTruthy();
        expect(screen.getByText("1 of 2")).toBeTruthy();
        fireEvent.change(screen.getByLabelText("Search memories"), { target: { value: "zebra" } });
        expect(screen.getByText("No memory matches.")).toBeTruthy();
    });

    it("puts a pin back when the server refuses it", async () => {
        answers[`PATCH /api/polar/memories/${rows[1]!.id}`] = () =>
            Response.json({ error: "rate_limited" }, { status: 429 });
        await open();
        const pins = screen.getAllByRole("button", { name: "Pin" });
        fireEvent.click(pins[0]!);
        await waitFor(() =>
            expect(requests.some((request) => request.method === "PATCH")).toBe(true)
        );
        await waitFor(() => expect(screen.getAllByRole("button", { name: "Unpin" })).toHaveLength(1));
        expect(requests.find((request) => request.method === "PATCH")?.body).toEqual({ pinned: true });
    });
});

describe("the editor", () => {
    it("judges a draft as it is typed and never sends a secret", async () => {
        await open();
        fireEvent.click(screen.getByRole("button", { name: "Add memory" }));
        const form = screen.getByRole("form", { name: "Add memory" });
        fireEvent.change(within(form).getByLabelText("Description"), { target: { value: "deploy notes" } });
        fireEvent.change(within(form).getByLabelText("Details"), { target: { value: "api key: sk-proj-abcdefghijklmnopqrstuvwx" } });
        expect(within(form).getByRole("alert").textContent).toContain("password or key");
        fireEvent.click(within(form).getByRole("button", { name: "Save" }));
        expect(requests.some((request) => request.method === "POST")).toBe(false);
    });

    it("saves a new note with its scope, and shows a taken name on its field", async () => {
        answers["POST /api/polar/memories"] = () =>
            Response.json({ error: "name_taken", field: "name" }, { status: 409 });
        await open();
        fireEvent.click(screen.getByRole("button", { name: "Add memory" }));
        const form = screen.getByRole("form", { name: "Add memory" });
        fireEvent.change(within(form).getByLabelText("Name"), { target: { value: "units" } });
        fireEvent.change(within(form).getByLabelText("Description"), { target: { value: "Likes tea" } });
        fireEvent.click(within(form).getByRole("button", { name: "Save" }));
        await within(form).findByText("Another memory already has that name there.");
        expect(requests.find((request) => request.method === "POST")?.body).toEqual({
            name: "units",
            description: "Likes tea",
            kind: "user",
            body: "",
            projectId: null
        });
    });

    it("edits a note in place", async () => {
        answers[`PATCH /api/polar/memories/${rows[0]!.id}`] = () =>
            Response.json({ memory: { ...rows[0], description: "Prefers imperial units" } });
        await open();
        fireEvent.click(screen.getAllByRole("button", { name: "Edit memory" })[0]!);
        const form = screen.getByRole("form", { name: "Edit memory" });
        fireEvent.change(within(form).getByLabelText("Description"), { target: { value: "Prefers imperial units" } });
        fireEvent.click(within(form).getByRole("button", { name: "Save" }));
        await screen.findByText("Prefers imperial units");
        expect(screen.queryByRole("form")).toBeNull();
    });

    it("noteProblem leaves an empty draft alone and names the field of a problem", () => {
        expect(noteProblem({ name: "", description: "", kind: "user", body: "" })).toBeNull();
        expect(noteProblem({ name: "", description: "x", kind: "user", body: "password: hunter2" })).toEqual({
            refusal: "secret",
            field: "body"
        });
    });
});

describe("words", () => {
    it("has every key it uses in both locales", () => {
        const source = readFileSync(resolve(__dirname, "../../../src/components/polar/memory-settings.tsx"), "utf8");
        const used = [...source.matchAll(/t\("([a-zA-Z.]+)"/g)].map((match) => match[1]!);
        const dynamic = [
            ...["user", "feedback", "project", "reference"].flatMap((kind) => [`memoryNotes.kinds.${kind}`, `memoryNotes.kindHints.${kind}`]),
            ...["chat", "manual", "import"].map((source) => `settings.memory.sources.${source}`),
            ...["name", "description", "body", "kind", "scope"].map((field) => `settings.memory.fields.${field}`),
            ...["empty", "too_long", "secret", "invalid_name", "invalid_kind", "full", "name_taken", "no_project", "not_found", "rate_limited", "failed"].map(
                (code) => `settings.memory.errors.${code}`
            ),
            ...["large", "json", "version", "shape", "empty", "rate_limited", "failed"].map((code) => `settings.memory.importErrors.${code}`),
            "memoryNotes.tools.recall",
            "memoryNotes.tools.update"
        ];
        for (const locale of ["en-US", "es-ES"]) {
            const catalog = JSON.parse(readFileSync(resolve(__dirname, `../../../messages/${locale}/polar.json`), "utf8"));
            for (const key of [...used, ...dynamic]) {
                const value = key.split(".").reduce<unknown>((at, part) => (at as Record<string, unknown> | undefined)?.[part], catalog);
                expect(typeof value, `${locale} ${key}`).toBe("string");
            }
        }
    });
});
