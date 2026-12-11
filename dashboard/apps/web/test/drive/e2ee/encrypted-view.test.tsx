// @vitest-environment jsdom

/**
 * The encrypted files screen. Pinned: the header paints before the tree is
 * opened; a refusal says what to do and links where it is done; an opened
 * folder lists its names, a folder opens into its children, and an item whose
 * envelope did not open says so instead of showing a blank row; a file the
 * viewers draw from bytes alone opens in the viewer, slides are downloaded.
 */

import { MessagesWrapper } from "../../setup/i18n";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

const fake = vi.hoisted(() => ({
    session: "not-on" as unknown,
    lists: new Map<string, unknown[]>(),
    moves: [] as [string, string][],
    restored: [] as { id: string; name: string }[]
}));

const entry = (id: string, name: string | null, kind: "folder" | "file", parentId = "root") => ({
    id,
    parentId,
    kind,
    name,
    size: kind === "file" ? 2048 : null,
    mimeType: null,
    modifiedAt: 1_800_000_000_000,
    node: {}
});

vi.mock("@/lib/drive/e2ee/tree-client", () => ({
    openSession: async () => fake.session,
    closeSession: () => undefined,
    listFolder: async (_session: unknown, parentId: string) => ({
        entries: fake.lists.get(parentId) ?? []
    }),
    openFolder: async () => new Uint8Array(32),
    openPath: async () => fake.restored,
    loadThumbnails: async () => new Map(),
    freeName: (name: string) => name,
    moveNode: async (_session: unknown, entry: { id: string }, parentId: string) => {
        fake.moves.push([entry.id, parentId]);
        for (const [folder, items] of fake.lists)
            fake.lists.set(
                folder,
                items.filter((item) => (item as { id: string }).id !== entry.id)
            );
        return { id: entry.id };
    }
}));

const { EncryptedView, nameProblem, pathIds, previewable } =
    await import("@/app/(app)/drive/encrypted/encrypted-view");

async function show(write = true) {
    render(
        <MessagesWrapper>
            <EncryptedView write={write} />
        </MessagesWrapper>
    );
    await act(async () => undefined);
}

describe("encrypted files screen", () => {
    beforeEach(() => {
        fake.session = "not-on";
        fake.lists.clear();
        fake.moves = [];
        fake.restored = [];
    });
    afterEach(cleanup);

    it("says encryption is off and links to Drive settings", async () => {
        await show();
        expect(screen.getByRole("heading", { name: "Encrypted files" })).toBeTruthy();
        expect(screen.getByText("Encryption is off")).toBeTruthy();
        expect(screen.getByRole("link", { name: "Open Drive settings" }).getAttribute("href")).toBe(
            "/drive/settings"
        );
    });

    it("sends a locked browser to security settings", async () => {
        fake.session = "locked";
        await show();
        expect(
            screen.getByRole("link", { name: "Open security settings" }).getAttribute("href")
        ).toBe("/account/security");
    });

    it("lists a folder, opens a child folder, and marks an item that did not open", async () => {
        fake.session = { folderKeys: new Map() };
        fake.lists.set("root", [entry("f1", "Taxes", "folder"), entry("x1", null, "file")]);
        fake.lists.set("f1", [entry("d1", "receipt.pdf", "file", "f1")]);
        await show();
        expect(screen.getByText("Cannot be opened")).toBeTruthy();
        await act(async () => {
            fireEvent.click(screen.getByRole("button", { name: "Taxes" }));
        });
        expect(screen.getByText("receipt.pdf")).toBeTruthy();
        expect(screen.getByRole("button", { name: "Encrypted files" })).toBeTruthy();
    });

    it("shows an empty folder as empty", async () => {
        fake.session = { folderKeys: new Map() };
        await show();
        expect(screen.getByText("This folder is empty")).toBeTruthy();
    });

    it("refuses empty names and names a file system cannot hold", () => {
        expect(nameProblem("  ")).toBe("empty");
        expect(nameProblem("a/b")).toBe("invalid");
        expect(nameProblem("..")).toBe("invalid");
        expect(nameProblem("x".repeat(256))).toBe("invalid");
        expect(nameProblem(" Notes ")).toBeNull();
    });

    it("previews in the browser everything but slides, which only the server renders", () => {
        expect(previewable("photo.jpg")).toBe(true);
        expect(previewable("report.pdf")).toBe(true);
        expect(previewable("deck.pptx")).toBe(false);
        expect(previewable("notes.txt")).toBe(true);
    });

    it("moves a row dropped on a folder into it, and names the folder opened by id only", async () => {
        fake.session = { folderKeys: new Map() };
        fake.lists.set("root", [
            entry("f1", "Taxes", "folder"),
            entry("d1", "receipt.pdf", "file")
        ]);
        const onPathChange = vi.fn();
        render(
            <MessagesWrapper>
                <EncryptedView write path="" onPathChange={onPathChange} />
            </MessagesWrapper>
        );
        await act(async () => undefined);
        const carried = new Map<string, string>();
        const dataTransfer = {
            types: [] as string[],
            effectAllowed: "",
            setData(type: string, value: string) {
                carried.set(type, value);
                this.types.push(type);
            },
            getData: (type: string) => carried.get(type) ?? ""
        };
        const [folderRow, fileRow] = screen.getAllByRole("listitem");
        fireEvent.dragStart(fileRow!, { dataTransfer });
        fireEvent.dragOver(folderRow!, { dataTransfer });
        await act(async () => {
            fireEvent.drop(folderRow!, { dataTransfer });
        });
        expect(fake.moves).toEqual([["d1", "f1"]]);
        expect(screen.queryByText("receipt.pdf")).toBeNull();

        await act(async () => {
            fireEvent.click(screen.getByRole("button", { name: "Taxes" }));
        });
        expect(onPathChange).toHaveBeenLastCalledWith("f1");
    });

    it("opens again the folder the address names, and reads only ids from it", async () => {
        const id = "0193b1d2-0000-7000-8000-0000000000f1";
        fake.session = { folderKeys: new Map() };
        fake.restored = [{ id, name: "Taxes" }];
        render(
            <MessagesWrapper>
                <EncryptedView write path={id} />
            </MessagesWrapper>
        );
        await act(async () => undefined);
        expect(screen.getByText("Taxes").getAttribute("aria-current")).toBe("page");
        expect(pathIds(`${id}/Taxes/../x`)).toEqual([id]);
    });
});
