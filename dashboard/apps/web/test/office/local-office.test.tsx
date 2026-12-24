// @vitest-environment jsdom

/**
 * A file on this computer, opened, edited and saved without being uploaded.
 *
 * Driven through the screen: what has to hold is that a save lands in the same
 * file, that a browser which cannot write says so and downloads instead, that
 * a file changed by another program is not written over, and that nothing is
 * sent to the server on the way.
 */

import { MessagesWrapper } from "../setup/i18n";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const push = vi.fn();
vi.mock("next/navigation", () => ({
    useRouter: () => ({ push, replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }),
    usePathname: () => "/office/local"
}));

import { LocalOffice } from "@/app/(app)/office/local/local-office";
import { canWriteBack, openSession, type LocalHandle } from "@/lib/office/local-files";

/** What each tab address holds, since jsdom has no blob fetching. */
const blobs = new Map<string, Blob>();
const requests: string[] = [];

/** A file on a pretend disk: what was written to it, and when it changed. */
function disk(name: string, text: string) {
    const state = { text, modified: 1, writes: 0 };
    const handle = {
        kind: "file",
        name,
        getFile: async () => new File([state.text], name, { lastModified: state.modified }),
        queryPermission: async () => "granted",
        requestPermission: async () => "granted",
        isSameEntry: async () => false,
        createWritable: async () => {
            let held: Blob | null = null;
            return {
                write: async (body: Blob) => void (held = body),
                close: async () => {
                    state.text = await held!.text();
                    state.modified += 1;
                    state.writes += 1;
                },
                abort: async () => undefined
            };
        }
    } as unknown as LocalHandle;
    return { state, handle };
}

beforeEach(() => {
    let made = 0;
    URL.createObjectURL = (blob: Blob | MediaSource) => {
        made += 1;
        blobs.set(`blob:${made}`, blob as Blob);
        return `blob:${made}`;
    };
    URL.revokeObjectURL = (url: string) => void blobs.delete(url);
    vi.stubGlobal("fetch", async (url: string) => {
        requests.push(String(url));
        const held = blobs.get(String(url));
        return held ? new Response(await held.arrayBuffer()) : new Response(null, { status: 404 });
    });
});

afterEach(() => {
    cleanup();
    requests.length = 0;
    blobs.clear();
    vi.unstubAllGlobals();
    delete (window as { showOpenFilePicker?: unknown }).showOpenFilePicker;
});

const mount = () => render(<LocalOffice owner="u1" />, { wrapper: MessagesWrapper });

describe("a file on this computer", () => {
    it("saves back into the same file with Ctrl+S, keeping its line endings", async () => {
        const { state, handle } = disk("notes.txt", "one\r\ntwo");
        (window as { showOpenFilePicker?: unknown }).showOpenFilePicker = async () => [handle];
        mount();

        await userEvent.click(screen.getByRole("button", { name: "Open from this computer" }));
        await userEvent.click(await screen.findByRole("button", { name: /edit/i }));
        const box = screen.getByRole("textbox");
        fireEvent.change(box, { target: { value: "one\ntwo\nthree" } });
        expect(screen.getByText("Unsaved changes")).toBeTruthy();

        fireEvent.keyDown(window, { key: "s", ctrlKey: true });
        await waitFor(() => expect(state.writes).toBe(1));
        expect(state.text).toBe("one\r\ntwo\r\nthree");
        expect(requests.every((url) => url.startsWith("blob:"))).toBe(true);
    });

    it("asks before the Back button leaves unsaved changes", async () => {
        const { handle } = disk("a.txt", "one");
        (window as { showOpenFilePicker?: unknown }).showOpenFilePicker = async () => [handle];
        mount();
        await userEvent.click(screen.getByRole("button", { name: "Open from this computer" }));
        await userEvent.click(await screen.findByRole("button", { name: /edit/i }));
        const back = vi.spyOn(window.history, "go");
        fireEvent.change(screen.getByRole("textbox"), { target: { value: "two" } });

        window.history.back();
        expect(await screen.findByText("Discard unsaved changes?")).toBeTruthy();
        // Staying keeps the file and what was typed, with the guard back for the next press.
        await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
        expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toContain("two");
        window.history.back();
        await userEvent.click(await screen.findByRole("button", { name: "Discard" }));
        expect(back).toHaveBeenCalledWith(-2);
        back.mockRestore();
    });

    it("saves to Polaris on the personal shelf without naming an organization", async () => {
        const { handle } = disk("a.txt", "one");
        (window as { showOpenFilePicker?: unknown }).showOpenFilePicker = async () => [handle];
        const posted: FormData[] = [];
        const read = globalThis.fetch;
        vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
            if (url !== "/api/office/import") return read(url, init);
            posted.push(init?.body as FormData);
            return Response.json({ error: "no" }, { status: 400 });
        });
        mount();
        await userEvent.click(screen.getByRole("button", { name: "Open from this computer" }));
        await userEvent.click(await screen.findByRole("button", { name: "Save to Polaris" }));
        await vi.waitFor(() => expect(posted).toHaveLength(1));
        expect(posted[0]!.has("orgId")).toBe(false);
    });

    it("takes its history entry out again once the changes are saved", async () => {
        const { handle } = disk("a.txt", "one");
        (window as { showOpenFilePicker?: unknown }).showOpenFilePicker = async () => [handle];
        mount();
        await userEvent.click(screen.getByRole("button", { name: "Open from this computer" }));
        await userEvent.click(await screen.findByRole("button", { name: /edit/i }));
        const back = vi.spyOn(window.history, "back");
        fireEvent.change(screen.getByRole("textbox"), { target: { value: "two" } });
        expect(back).not.toHaveBeenCalled();
        fireEvent.keyDown(screen.getByRole("textbox"), { key: "s", ctrlKey: true });
        await vi.waitFor(() => expect(back).toHaveBeenCalledTimes(1));
        back.mockRestore();
    });

    it("says when the browser cannot write, and saves by downloading", async () => {
        const clicked = vi
            .spyOn(HTMLAnchorElement.prototype, "click")
            .mockImplementation(() => undefined);
        expect(canWriteBack()).toBe(false);
        const { container } = mount();
        expect(await screen.findByText(/Save downloads a copy/)).toBeTruthy();

        const input = container.querySelector('input[type="file"]')!;
        await userEvent.upload(input as HTMLInputElement, new File(["hello"], "a.txt"));
        await userEvent.click(await screen.findByRole("button", { name: /edit/i }));
        fireEvent.change(screen.getByRole("textbox"), { target: { value: "hello there" } });
        fireEvent.keyDown(window, { key: "s", ctrlKey: true });
        await waitFor(() => expect(clicked).toHaveBeenCalled());
        expect(requests.every((url) => url.startsWith("blob:"))).toBe(true);
        clicked.mockRestore();
    });

    it("does not write over a file another program changed", async () => {
        const { state, handle } = disk("a.txt", "mine");
        const session = openSession({ file: await handle.getFile(), handle }, () => undefined);
        state.modified = 9;
        expect(await session.write(new Blob(["x"]))).toBe("changedOnDisk");
        expect(state.writes).toBe(0);
    });

    it("says access was refused rather than failing silently", async () => {
        const { handle } = disk("a.txt", "mine");
        handle.queryPermission = async () => "prompt";
        handle.requestPermission = async () => "denied";
        const session = openSession({ file: await handle.getFile(), handle }, () => undefined);
        expect(await session.prepare()).toBe("denied");
    });

    it("opens a file dropped on the screen, and refuses one nothing reads", async () => {
        const { handle } = disk("dropped.txt", "here");
        mount();
        const drop = (name: string, held: LocalHandle | null) =>
            fireEvent.drop(window, {
                dataTransfer: {
                    types: ["Files"],
                    items: [
                        {
                            kind: "file",
                            getAsFile: () => new File(["x"], name),
                            getAsFileSystemHandle: async () => held
                        }
                    ]
                }
            });
        drop("dropped.txt", handle);
        expect(await screen.findByRole("heading", { name: "dropped.txt" })).toBeTruthy();
        drop("old.ppt", null);
        await waitFor(() =>
            expect(screen.getByRole("heading", { name: "dropped.txt" })).toBeTruthy()
        );
    });
});
