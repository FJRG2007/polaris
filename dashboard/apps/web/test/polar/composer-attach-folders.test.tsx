// @vitest-environment jsdom

/**
 * Polar's "+" has one way to attach from this computer, as ChatGPT's "Add
 * photos & files" is: its picker takes files and whole folders, and a folder
 * chosen there reaches the composer exactly as the old separate "Add folder"
 * handed it over - every file in it, each with its path inside the folder.
 */

import { MessagesWrapper } from "../setup/i18n";
import userEvent from "@testing-library/user-event";
import { ComposerPlusMenu } from "@/components/polar/composer-plus-menu";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { FilePickerDialog } from "@/components/file-picker/file-picker-dialog";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const proto = HTMLInputElement.prototype as unknown as Record<string, unknown>;
const native = "webkitdirectory" in proto;

beforeAll(() => {
    // jsdom does not implement folder inputs; every desktop browser does.
    if (!native) Object.defineProperty(proto, "webkitdirectory", { configurable: true, value: false, writable: true });
});

afterAll(() => {
    if (!native) delete proto.webkitdirectory;
});

afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
});

function stubDrive(): void {
    vi.stubGlobal(
        "fetch",
        vi.fn(async () => new Response(JSON.stringify({ sources: [], connectors: [] }), { headers: { "content-type": "application/json" } }))
    );
}

/** Files as a browser hands them from a chosen folder. */
function folderFiles(): File[] {
    return ["notes/a.md", "notes/sub/b.txt"].map((path) => {
        const file = new File(["x"], path.split("/").at(-1) ?? path, { type: "text/plain" });
        Object.defineProperty(file, "webkitRelativePath", { value: path });
        return file;
    });
}

function folderInput(): HTMLInputElement {
    return document.querySelector("input[data-picker-folder]") as HTMLInputElement;
}

describe("the picker's folders", () => {
    it("offers a folder only to a screen that asks for one", () => {
        stubDrive();
        render(<FilePickerDialog multiple onPick={() => {}} onClose={() => {}} />, { wrapper: MessagesWrapper });
        expect(screen.queryByRole("button", { name: "Choose a folder" })).toBeNull();
        expect(folderInput()).toBeNull();
    });

    it("hands back every file in the chosen folder with its path", async () => {
        stubDrive();
        const onPick = vi.fn();
        render(<FilePickerDialog multiple folders onPick={onPick} onClose={() => {}} />, { wrapper: MessagesWrapper });
        expect(screen.getByRole("button", { name: "Choose a folder" })).toBeTruthy();
        expect(folderInput().hasAttribute("webkitdirectory")).toBe(true);
        const files = folderFiles();
        await userEvent.upload(folderInput(), files);
        expect(onPick).toHaveBeenCalledWith(files.map((file) => ({ kind: "upload", file })));
        expect(onPick.mock.calls[0]?.[0].map((one: { file: File }) => one.file.webkitRelativePath)).toEqual(["notes/a.md", "notes/sub/b.txt"]);
    });
});

describe("Polar's Add files or photos", () => {
    const attach = (onFiles: (files: File[]) => void) => ({ accept: [".md", ".txt"], disabled: false, onFiles, onFailed: () => {} });

    it("is the only entry that attaches from this computer", async () => {
        stubDrive();
        render(<ComposerPlusMenu attach={attach(() => {})} slashable onSlash={() => {}} />, { wrapper: MessagesWrapper });
        screen.getByRole("button", { name: "Add files, commands and more" }).focus();
        await userEvent.keyboard("{Enter}");
        expect(await screen.findByRole("menuitem", { name: /Add files or photos/ })).toBeTruthy();
        expect(screen.queryByRole("menuitem", { name: /folder/i })).toBeNull();
        expect(document.querySelector("input[type=file]")).toBeNull();
    });

    it("takes a folder from its picker as the old Add folder did", async () => {
        stubDrive();
        const onFiles = vi.fn();
        render(<ComposerPlusMenu attach={attach(onFiles)} attachId="attach" slashable onSlash={() => {}} />, { wrapper: MessagesWrapper });
        // What Ctrl+U and the menu entry both open.
        await userEvent.click(document.querySelector("[data-polar-attach]") as HTMLElement);
        await screen.findByRole("button", { name: "Choose a folder" });
        const files = folderFiles();
        await userEvent.upload(folderInput(), files);
        // The old flow handed the composer the input's files as they came.
        await waitFor(() => expect(onFiles).toHaveBeenCalledWith(files));
    });
});
