// @vitest-environment jsdom
/** Opened for one thing by name: it is picked when it is the only one so called, and
 *  whoever opened it is told when it is protected already. */

import { MessagesWrapper } from "../setup/i18n";
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";

const list = (...names: string[]) =>
    names.map((name, index) => ({ kind: "virtual-machine", selector: `virtual-machine:${index}`, name, target: {} }));
let candidates = list();
vi.mock("@/lib/read-json", () => ({ readJson: async () => ({ ok: true, value: { candidates } }) }));
vi.mock("@/app/(app)/apps/backups/actions", () => ({ protectAction: vi.fn() }));

const { ProtectDialog } = await import("@/app/(app)/apps/backups/protect-dialog");
afterEach(cleanup);

function open(named?: string) {
    const onAlready = vi.fn();
    render(
        <MessagesWrapper>
            <ProtectDialog plans={[]} destinations={[]} named={named} onAlready={onAlready} onClose={() => {}} onProtected={async () => {}} />
        </MessagesWrapper>
    );
    return onAlready;
}
const picked = () => screen.getAllByRole("checkbox").filter((box) => box.getAttribute("aria-checked") === "true" || (box as HTMLInputElement).checked).length;

it("picks what it was opened for", async () => {
    candidates = list("web-1", "web-2");
    const onAlready = open("web-1");
    await screen.findByText("web-1");
    await waitFor(() => expect(picked()).toBe(1));
    expect(onAlready).not.toHaveBeenCalled();
});

it("picks nothing between two of one name, nor when opened for nothing", async () => {
    candidates = list("web-1", "web-1");
    open("web-1");
    await screen.findAllByText("web-1");
    expect(picked()).toBe(0);
    cleanup();
    expect(open()).not.toHaveBeenCalled();
});

it("says when it is protected already", async () => {
    candidates = list("web-2");
    const onAlready = open("web-1");
    await waitFor(() => expect(onAlready).toHaveBeenCalledTimes(1));
});
