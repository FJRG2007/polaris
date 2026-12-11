// @vitest-environment jsdom
/**
 * The product image field sits inside the product form. Its buttons must not
 * be the form's submit: "Choose image" used to save and close the product
 * before the picker could open, so no file could ever be attached.
 *
 * "Choose image" opens the image dialog (BUG-0120): the bundled photos first,
 * web results through Polaris's own image proxy, then this device. A tile whose
 * image fails is dropped, and whatever is chosen is stored by Polaris.
 */

import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const picked = vi.hoisted(() => ({ choose: vi.fn(async () => [] as File[]), cropped: vi.fn() }));

vi.mock("@polaris/app-host/client", () => ({
    hostUi: {
        filePicker: { useChooseFiles: () => [picked.choose, null] },
        imageCropper: { ImageCropDialog: (props: { file: Blob }) => <div role="dialog">crop {props.file.type}</div> }
    }
}));
vi.mock("@polaris-app/hospitality/src/screens/i18n", () => ({ useHospitalityT: () => (key: string) => key }));
vi.mock("@polaris/ui", async (load) => {
    const real = await load<Record<string, unknown>>();
    const Plain = (props: { children?: ReactNode }) => <div>{props.children}</div>;
    return {
        ...real,
        useToast: () => ({ show: vi.fn() }),
        Dialog: (props: { open?: boolean; children?: ReactNode }) => (props.open ? <div role="dialog">{props.children}</div> : null),
        DialogContent: Plain,
        DialogHeader: Plain,
        DialogTitle: Plain
    };
});

const { PictureField } = await import("@polaris-app/hospitality/src/screens/picture-field");

const STORED = "/api/hospitality/images?i=local:00000000-0000-0000-0000-000000000000";
const WEBP = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]);
const requests: { url: string; method: string; body?: unknown }[] = [];
let webAnswer: () => Response = () => Response.json({ results: [], more: false });

beforeEach(() => {
    requests.length = 0;
    webAnswer = () => Response.json({ results: [], more: false });
    vi.stubGlobal(
        "fetch",
        vi.fn(async (input: string, init?: { method?: string; body?: unknown }) => {
            const url = String(input);
            requests.push({ url, method: init?.method ?? "GET", body: init?.body });
            if (url.endsWith("manifest.json")) return Response.json({ images: { cana: { author: "Someone", license: "CC BY-SA 4.0" } } });
            if (url.startsWith("/api/picker/web-images?")) return webAnswer();
            if (url.startsWith("/api/hospitality/images")) return Response.json({ url: STORED });
            return new Response(WEBP, { status: 200, headers: { "content-type": "image/webp" } });
        })
    );
});

afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
});

async function openDialog(query = "") {
    const changed = vi.fn();
    render(
        <form onSubmit={(event) => event.preventDefault()}>
            <PictureField value="" onChange={changed} query={query} />
        </form>
    );
    fireEvent.click(screen.getByRole("button", { name: /picture.choose/ }));
    await screen.findByRole("dialog");
    return changed;
}

describe("hospitality image field in a form", () => {
    it("opens the image dialog without submitting the product form, and the device button the shared picker", async () => {
        const submitted = vi.fn((event: { preventDefault: () => void }) => event.preventDefault());
        picked.choose.mockResolvedValueOnce([new File([new Uint8Array([1])], "dish.png", { type: "image/png" })]);
        render(
            <form onSubmit={submitted}>
                <PictureField value="" onChange={() => undefined} />
            </form>
        );
        fireEvent.click(screen.getByRole("button", { name: /picture.choose/ }));
        expect(submitted).not.toHaveBeenCalled();
        fireEvent.click(await screen.findByRole("button", { name: /picture.device/ }));
        expect(submitted).not.toHaveBeenCalled();
        expect(picked.choose).toHaveBeenCalledWith(expect.objectContaining({ accept: expect.stringContaining("image/png") }));
        await waitFor(() => expect(screen.getByRole("dialog").textContent).toContain("crop image/png"));
    });

    it("removes the image without submitting the form", () => {
        const submitted = vi.fn((event: { preventDefault: () => void }) => event.preventDefault());
        const changed = vi.fn();
        render(
            <form onSubmit={submitted}>
                <PictureField value="/api/hospitality/images?i=local:x" onChange={changed} />
            </form>
        );
        fireEvent.click(screen.getByRole("button", { name: /picture.remove/ }));
        expect(submitted).not.toHaveBeenCalled();
        expect(changed).toHaveBeenCalledWith("");
    });
});

describe("the image dialog", () => {
    it("filters the bundled photos as you type, with no request, all served from the app's bundle", async () => {
        await openDialog();
        const library = screen.getByTestId("library-results");
        expect(library.querySelectorAll("img").length).toBeGreaterThan(20);
        for (const img of library.querySelectorAll("img")) {
            expect(img.getAttribute("src")).toMatch(/^\/api\/app-bundles\/hospitality\/current\/assets\/library\/[a-z-]+\.webp$/);
        }
        const before = requests.length;
        fireEvent.change(screen.getByRole("searchbox"), { target: { value: "croquetas" } });
        expect(screen.getByTestId("library-results").querySelectorAll("img")).toHaveLength(1);
        expect(requests.slice(before).some((one) => one.url.includes("/assets/library/"))).toBe(false);
    });

    it("drops a photo whose image fails to load, instead of a broken square", async () => {
        await openDialog("croquetas");
        fireEvent.error(screen.getByTestId("library-results").querySelector("img")!);
        expect(screen.queryByTestId("library-results")).toBeNull();
        expect(screen.getByText("picture.libraryNone")).toBeTruthy();
    });

    it("stores a chosen bundled photo with Polaris and keeps the address it gives", async () => {
        const changed = await openDialog("croquetas");
        fireEvent.click(screen.getByRole("button", { name: "library.items.croquetas" }));
        await waitFor(() => expect(changed).toHaveBeenCalledWith(STORED));
        const post = requests.find((one) => one.method === "POST");
        expect(post?.url).toBe("/api/hospitality/images");
        expect((post?.body as Blob).type).toBe("image/webp");
    });

    it("searches the web through the image proxy, hides a result that fails, and crops a chosen one", async () => {
        webAnswer = () =>
            Response.json({
                results: [
                    { id: "wc:1", title: "Croquetas", credit: { license: "CC BY 2.0", creator: "A" } },
                    { id: "wc:2", title: "Broken", credit: { license: "CC0 1.0", creator: "B" } }
                ],
                more: false
            });
        await openDialog("croquetas");
        await waitFor(() => expect(screen.getByTestId("web-results").querySelectorAll("img")).toHaveLength(2), { timeout: 2000 });
        const imgs = [...screen.getByTestId("web-results").querySelectorAll("img")];
        for (const img of imgs) expect(img.getAttribute("src")).toMatch(/^\/api\/picker\/web-images\/image\?id=wc%3A\d&size=thumb$/);
        expect(requests.some((one) => one.url === "/api/picker/web-images?q=croquetas&page=1&safe=1")).toBe(true);
        fireEvent.error(imgs[1]!);
        await waitFor(() => expect(screen.getByTestId("web-results").querySelectorAll("img")).toHaveLength(1));
        fireEvent.click(screen.getByRole("button", { name: /Croquetas - CC BY 2.0/ }));
        await waitFor(() => expect(screen.getByRole("dialog").textContent).toContain("crop image/webp"));
        expect(requests.some((one) => one.url === "/api/picker/web-images/image?id=wc%3A1&size=full")).toBe(true);
    });

    it("says when web search fails and offers to retry", async () => {
        webAnswer = () => new Response(null, { status: 503 });
        await openDialog("croquetas");
        expect(await screen.findByText("picture.webFailed", {}, { timeout: 2000 })).toBeTruthy();
        expect(screen.getByRole("button", { name: "picture.retry" })).toBeTruthy();
    });
});
