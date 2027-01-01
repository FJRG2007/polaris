// @vitest-environment jsdom
/** While the original is on screen to compare, nothing can be sent: an edit
 *  would carry the original's pixels under the newer version's name. */

import { MessagesWrapper } from "../../setup/i18n";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

const version = (id: string) => ({
    id,
    rootId: "first",
    parentId: null,
    inChat: false,
    kind: "image",
    operation: "generate",
    status: "done",
    provider: "openai",
    model: "m",
    modelName: "M",
    prompt: `picture ${id}`,
    aspect: null,
    seconds: null,
    progress: null,
    failure: null,
    costUsd: null,
    createdAt: new Date(0).toISOString(),
    url: `/media/${id}.png`
});
const api = vi.hoisted(() => ({ post: vi.fn() }));
const detail = { item: version("second"), versions: [version("first"), version("second")] };
const models = {
    models: [
        { provider: "openai", model: "m", name: "M", kind: "image", edits: true, mask: false }
    ],
    settings: {}
};
vi.mock("@/components/polar/media/media-api", async (actual) => ({
    ...(await actual<object>()),
    post: api.post,
    useMediaDetail: () => ({ detail, error: null, reload: () => undefined }),
    useMediaModels: () => ({ data: models, error: null, reload: () => undefined })
}));
vi.mock("@/components/polar/media/marks", async (actual) => ({
    ...(await actual<object>()),
    paintArea: () => undefined,
    drawEdit: (image: HTMLImageElement) => ({ image: image.getAttribute("src") })
}));

const { MediaEditor } = await import("@/components/polar/media/media-editor");

beforeEach(() => {
    api.post.mockReset().mockResolvedValue({ ok: false, code: "failed" });
    HTMLCanvasElement.prototype.getContext = (() => null) as never;
});
afterEach(cleanup);

const box = () => screen.getByRole("textbox", { name: /change/i });
const loaded = () => fireEvent.load(screen.getByRole("img", { name: /picture/ }));

describe("comparing with the original", () => {
    it("sends nothing until the version being edited is drawn again", () => {
        render(<MediaEditor mediaId="second" onClose={() => undefined} />, {
            wrapper: MessagesWrapper
        });
        loaded();
        fireEvent.change(box(), { target: { value: "make it blue" } });
        const compare = screen.getByRole("button", { name: "Original" });
        fireEvent.click(compare);
        loaded();
        fireEvent.keyDown(box(), { key: "Enter" });
        expect(api.post).not.toHaveBeenCalled();
        fireEvent.click(compare);
        fireEvent.keyDown(box(), { key: "Enter" });
        expect(api.post).not.toHaveBeenCalled();
        loaded();
        fireEvent.keyDown(box(), { key: "Enter" });
        expect(api.post).toHaveBeenCalledOnce();
        expect(api.post.mock.calls[0]![0]).toContain("/second/edit");
        expect(api.post.mock.calls[0]![1]).toMatchObject({ image: "/media/second.png" });
    });
});
