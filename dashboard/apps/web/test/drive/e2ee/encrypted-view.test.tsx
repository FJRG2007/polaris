// @vitest-environment jsdom

/**
 * The encrypted files screen. Pinned: the header paints before the tree is
 * opened; a refusal says what to do and links where it is done; an opened
 * folder lists its names, a folder opens into its children, and an item whose
 * envelope did not open says so instead of showing a blank row; a file the
 * viewers draw from bytes alone opens in the viewer, slides are downloaded.
 * A listing that comes back after the view moved on is not painted; the
 * location's own link and a changed address open the folder they name; an
 * upload keeps the view busy through a download; the preview's bytes are let
 * go when the view goes; the viewer names the folder by its opened names.
 * A batch upload tries every file and counts what failed; a dropped folder is
 * refused in words; a drop while busy is answered; decrypting can be stopped;
 * a listing cut at its ceiling says so; only files a viewer can draw, under
 * its size ceiling, open in the viewer.
 */

import { MessagesWrapper } from "../../setup/i18n";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

const fake = vi.hoisted(() => ({
    session: "not-on" as unknown,
    lists: new Map<string, unknown[]>(),
    moves: [] as [string, string][],
    restored: [] as { id: string; name: string }[],
    /** A folder whose listing waits until its release is called. */
    held: new Map<string, Promise<void>>(),
    upload: null as null | Promise<void>,
    uploadResults: [] as unknown[],
    uploads: [] as string[],
    truncated: false,
    /** openFile waits for its signal to stop. */
    openWaits: false,
    deleteResult: true as unknown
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
    listFolder: async (_session: unknown, parentId: string) => {
        const entries = fake.lists.get(parentId) ?? [];
        await fake.held.get(parentId);
        return { entries, truncated: fake.truncated };
    },
    LIST_MAX: 50_000,
    uploadFile: async (_session: unknown, _folder: string, file: File) => {
        fake.uploads.push(file.name);
        await fake.upload;
        return fake.uploadResults.shift() ?? { id: "u1" };
    },
    openFile: async (_session: unknown, _entry: unknown, options?: { signal?: AbortSignal }) => {
        if (fake.openWaits)
            return new Promise((resolve) =>
                options?.signal?.addEventListener("abort", () => resolve({ error: "stopped" }))
            );
        return new Blob(["clear"], { type: "image/jpeg" });
    },
    deleteNode: async () => fake.deleteResult,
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

vi.mock("@/app/(app)/drive/file-viewer", async (importOriginal) => ({
    ...(await importOriginal<object>()),
    FileViewer: ({ target }: { target: { name: string; locationLabel?: string } | null }) =>
        target ? <p data-testid="viewer">{`${target.name} in ${target.locationLabel}`}</p> : null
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
        fake.held.clear();
        fake.upload = null;
        fake.uploadResults = [];
        fake.uploads = [];
        fake.truncated = false;
        fake.openWaits = false;
        fake.deleteResult = true;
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

    it("sends a locked browser to security settings, in Drive's own words", async () => {
        fake.session = "locked";
        await show();
        expect(
            screen.getByText(/Unlock your account's encryption key on this device/)
        ).toBeTruthy();
        expect(screen.queryByText(/chats/)).toBeNull();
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

    it("downloads instead of previewing a file of no known kind or one past its viewer's ceiling", () => {
        expect(previewable("disk.img")).toBe(false);
        expect(previewable("disk.img", 10, "text/plain")).toBe(true);
        expect(previewable("photo.jpg", 49 * 1024 * 1024)).toBe(true);
        expect(previewable("photo.jpg", 51 * 1024 * 1024)).toBe(false);
        expect(previewable("notes.txt", 6 * 1024 * 1024)).toBe(false);
    });

    it("tries every file of a batch and says how many did not go up", async () => {
        fake.session = { folderKeys: new Map() };
        fake.uploadResults = [{ error: "too-big" }, { id: "u2" }, { error: "failed" }];
        await show();
        const files = [
            new File(["a"], "a.bin"),
            new File(["b"], "b.bin"),
            new File(["c"], "c.bin")
        ];
        await act(async () => {
            fireEvent.drop(screen.getByRole("region"), {
                dataTransfer: { types: ["Files"], files }
            });
        });
        expect(fake.uploads).toEqual(["a.bin", "b.bin", "c.bin"]);
        expect(screen.getByRole("alert").textContent).toMatch(/2 files of 3 could not be uploaded/);
    });

    it("refuses a dropped folder in words and uploads the files beside it", async () => {
        fake.session = { folderKeys: new Map() };
        await show();
        const file = new File(["x"], "loose.txt");
        const items = [
            {
                kind: "file",
                webkitGetAsEntry: () => ({ isDirectory: true }),
                getAsFile: () => new File([], "Photos")
            },
            {
                kind: "file",
                webkitGetAsEntry: () => ({ isDirectory: false }),
                getAsFile: () => file
            }
        ];
        await act(async () => {
            fireEvent.drop(screen.getByRole("region"), {
                dataTransfer: { types: ["Files"], files: [], items }
            });
        });
        expect(fake.uploads).toEqual(["loose.txt"]);
        expect(screen.getByRole("alert").textContent).toMatch(/Folders cannot be uploaded here/);
    });

    it("answers a drop made while another step is running", async () => {
        fake.session = { folderKeys: new Map() };
        await show();
        let finish = () => undefined as void;
        fake.upload = new Promise<void>((resolve) => (finish = resolve));
        const region = screen.getByRole("region");
        await act(async () => {
            fireEvent.drop(region, {
                dataTransfer: { types: ["Files"], files: [new File(["x"], "one.txt")] }
            });
        });
        await act(async () => {
            fireEvent.drop(region, {
                dataTransfer: { types: ["Files"], files: [new File(["y"], "two.txt")] }
            });
        });
        expect(screen.getByRole("alert").textContent).toMatch(
            /Wait for the current step to finish/
        );
        expect(fake.uploads).toEqual(["one.txt"]);
        await act(async () => finish());
    });

    it("stops a file being decrypted, without an error", async () => {
        fake.session = { folderKeys: new Map() };
        fake.lists.set("root", [entry("d1", "backup.bin", "file")]);
        fake.openWaits = true;
        await show();
        await act(async () => {
            fireEvent.click(screen.getByRole("button", { name: "backup.bin" }));
        });
        expect(screen.getByRole("status").textContent).toMatch(/backup.bin/);
        await act(async () => {
            fireEvent.click(screen.getByRole("button", { name: "Stop" }));
        });
        expect(screen.queryByRole("status")).toBeNull();
        expect(screen.queryByRole("alert")).toBeNull();
    });

    it("says when a folder holds more than one listing shows", async () => {
        fake.session = { folderKeys: new Map() };
        fake.lists.set("root", [entry("d1", "a.txt", "file")]);
        fake.truncated = true;
        await show();
        expect(
            screen.getByText("Only the first 50,000 items in this folder are shown.")
        ).toBeTruthy();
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

    it("does not paint a listing that came back after the view moved to another folder", async () => {
        fake.session = { folderKeys: new Map() };
        fake.lists.set("root", [entry("f1", "Taxes", "folder"), entry("d0", "old.pdf", "file")]);
        fake.lists.set("f1", [entry("d1", "receipt.pdf", "file", "f1")]);
        await show();
        let release = () => undefined as void;
        fake.held.set("root", new Promise<void>((resolve) => (release = resolve)));
        // Back to the top while its listing hangs, then straight into the folder again.
        await act(async () => {
            fireEvent.click(screen.getByRole("button", { name: "Taxes" }));
        });
        await act(async () => {
            fireEvent.click(screen.getByRole("button", { name: "Encrypted files" }));
        });
        await act(async () => {
            fireEvent.click(screen.getByRole("button", { name: "Taxes" }));
        });
        expect(screen.getByText("receipt.pdf")).toBeTruthy();
        await act(async () => release());
        expect(screen.getByText("receipt.pdf")).toBeTruthy();
        expect(screen.queryByText("old.pdf")).toBeNull();
    });

    it("goes back to the top folder when the location is clicked, and to the folder a changed address names", async () => {
        const id = "0193b1d2-0000-7000-8000-0000000000f1";
        fake.session = { folderKeys: new Map() };
        fake.restored = [{ id, name: "Taxes" }];
        fake.lists.set("root", [entry(id, "Taxes", "folder")]);
        const view = (path: string, visit: number) => (
            <MessagesWrapper>
                <EncryptedView write path={path} visit={visit} />
            </MessagesWrapper>
        );
        const { rerender } = render(view(id, 0));
        await act(async () => undefined);
        expect(screen.getByText("Taxes").getAttribute("aria-current")).toBe("page");
        // Same address, the location clicked: the count is what changed.
        rerender(view(id, 1));
        await act(async () => undefined);
        expect(screen.getByText("Encrypted files", { selector: "[aria-current]" })).toBeTruthy();
        rerender(view(`${id}/`, 1));
        await act(async () => undefined);
        expect(screen.getByText("Taxes", { selector: "[aria-current]" })).toBeTruthy();
        rerender(view("", 1));
        await act(async () => undefined);
        expect(screen.getByText("Encrypted files", { selector: "[aria-current]" })).toBeTruthy();
    });

    it("keeps Upload off for the whole upload, even after a file is opened during it", async () => {
        fake.session = { folderKeys: new Map() };
        fake.lists.set("root", [entry("d1", "photo.jpg", "file")]);
        const created = vi.fn(() => "blob:preview");
        const revoked = vi.fn();
        // jsdom has neither; set for this test and taken away at its end.
        Object.assign(URL, { createObjectURL: created, revokeObjectURL: revoked });
        await show();
        let finish = () => undefined as void;
        fake.upload = new Promise<void>((resolve) => (finish = resolve));
        const files = [new File(["x"], "new.txt")];
        await act(async () => {
            fireEvent.drop(screen.getByRole("region"), {
                dataTransfer: { types: ["Files"], files }
            });
        });
        const upload = () => screen.getByRole("button", { name: "Upload" }) as HTMLButtonElement;
        expect(upload().disabled).toBe(true);
        await act(async () => {
            fireEvent.click(screen.getByRole("button", { name: "photo.jpg" }));
        });
        expect(screen.getByTestId("viewer").textContent).toBe("photo.jpg in Encrypted files");
        expect(upload().disabled).toBe(true);
        await act(async () => finish());
        expect(upload().disabled).toBe(false);
        // The preview's bytes are let go with the view, closed or not.
        cleanup();
        expect(revoked).toHaveBeenCalledWith("blob:preview");
        delete (URL as { createObjectURL?: unknown }).createObjectURL;
        delete (URL as { revokeObjectURL?: unknown }).revokeObjectURL;
    });

    it("says a folder is too big to delete at once, not that a file is too large", async () => {
        fake.session = { folderKeys: new Map() };
        fake.lists.set("root", [entry("f1", "Archive", "folder")]);
        fake.deleteResult = { error: "too-big" };
        await show();
        await act(async () => {
            fireEvent.pointerDown(screen.getByRole("button", { name: "Actions for Archive" }), {
                button: 0,
                ctrlKey: false
            });
        });
        await act(async () => {
            fireEvent.click(screen.getByRole("menuitem", { name: "Delete" }));
        });
        await act(async () => {
            fireEvent.click(screen.getByRole("button", { name: "Delete" }));
        });
        expect(screen.getByRole("alert").textContent).toMatch(/too many items to delete at once/);
    });
});
