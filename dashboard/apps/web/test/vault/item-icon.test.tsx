// @vitest-environment jsdom

/**
 * The square beside every vault item.
 *
 * Every kind sits in the same box, so the names beside them start on one edge:
 * identities and the other non-login kinds used to be a bare 16-pixel glyph
 * beside the logins' 28-pixel squares, which broke the column (BUG doc in
 * docs/bugs). And a login names its site's logo through Polaris - `www.brand.example`
 * showed letters because the list only ever asked the site directly, from the
 * browser, behind a switch that was off by default.
 */

import * as core from "@polaris/core";
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyItem, type VaultItem } from "@/app/(app)/vault/vault-model";
import { ITEM_ICON_BOX, ItemIcon, LOGOS_KEY, readLogosChoice } from "@/app/(app)/vault/item-icon";

vi.mock("@/components/presence-store", () => ({ usePresence: () => null }));
vi.mock("@/components/photo-access", () => ({ usePhotoOpenable: () => false }));

afterEach(cleanup);

/** A storage of its own: the runtime's global one is not jsdom's and may be
 *  missing altogether. */
const stored = new Map<string, string>();
Object.defineProperty(window, "localStorage", {
    configurable: true,
    value: {
        getItem: (key: string) => stored.get(key) ?? null,
        setItem: (key: string, value: string) => void stored.set(key, value),
        removeItem: (key: string) => void stored.delete(key),
        clear: () => stored.clear()
    }
});
beforeEach(() => stored.clear());

function item(type: number, change: (draft: VaultItem) => void = () => undefined): VaultItem {
    const draft = emptyItem(type);
    draft.name = "Fixture item";
    change(draft);
    return draft;
}

/** One item of every kind the list draws, logins in each of their states. */
const KINDS: Record<string, VaultItem> = {
    "login with a site": item(core.CIPHER_LOGIN, (draft) => {
        draft.login.uris = [{ uri: "www.brand.example", match: null }];
    }),
    "login with no site": item(core.CIPHER_LOGIN),
    "login on a LAN host": item(core.CIPHER_LOGIN, (draft) => {
        draft.login.uris = [{ uri: "https://nas.lan:5001", match: null }];
    }),
    "login with a shipped mark": item(core.CIPHER_LOGIN, (draft) => {
        draft.login.uris = [{ uri: "https://github.com/login", match: null }];
    }),
    "login with a chosen icon": item(core.CIPHER_LOGIN, (draft) => {
        draft.fields = [{ name: core.ICON_FIELD, value: "AB", type: 0 }];
    }),
    identity: item(core.CIPHER_IDENTITY),
    card: item(core.CIPHER_CARD),
    "secure note": item(core.CIPHER_SECURE_NOTE),
    "SSH key": item(core.CIPHER_SSH_KEY),
    "API key": item(core.CIPHER_SECURE_NOTE, (draft) => {
        draft.fields = [{ name: core.ITEM_KIND_FIELD, value: core.API_KEY_KIND, type: 0 }];
    })
};

function box(container: HTMLElement): HTMLElement {
    const found = container.querySelector<HTMLElement>("[data-item-icon]");
    if (!found) throw new Error("no item square drawn");
    return found;
}

describe("the item square", () => {
    for (const size of ["row", "header"] as const) {
        it(`is the same box for every kind, as a ${size}`, () => {
            for (const [kind, value] of Object.entries(KINDS)) {
                const { container } = render(<ItemIcon item={value} logos size={size} />);
                const square = box(container);
                for (const token of ITEM_ICON_BOX[size].split(" ")) {
                    expect(square.classList.contains(token), `${kind}: ${token}`).toBe(true);
                }
                expect(square.classList.contains("shrink-0"), kind).toBe(true);
                // Nothing inside is laid out beside the box: it is the only
                // element the row places.
                expect(square.parentElement, kind).toBe(container);
                cleanup();
            }
        });
    }

    it("asks Polaris for a login's logo, never the site itself", () => {
        const { container } = render(<ItemIcon item={KINDS["login with a site"]!} logos />);
        expect(container.querySelector("img")?.getAttribute("src")).toBe(
            "/api/site-logo/www.brand.example"
        );
    });

    it("asks for nothing when logos are off, or for a LAN host", () => {
        const off = render(<ItemIcon item={KINDS["login with a site"]!} logos={false} />);
        expect(off.container.querySelector("img")).toBeNull();
        cleanup();
        const lan = render(<ItemIcon item={KINDS["login on a LAN host"]!} logos />);
        expect(lan.container.querySelector("img")).toBeNull();
    });

    it("draws the logo from a later website when the first is a bare address", () => {
        const login = item(core.CIPHER_LOGIN, (draft) => {
            draft.login.uris = [
                { uri: "https://203.0.113.10/", match: null },
                { uri: "https://example.onpolaris.app/", match: null }
            ];
        });
        const { container } = render(<ItemIcon item={login} logos />);
        expect(container.querySelector("img")?.getAttribute("src")).toBe(
            "/api/site-logo/example.onpolaris.app"
        );
    });

    it("draws letters, never an empty box, for a login with only a bare address", () => {
        const login = item(core.CIPHER_LOGIN, (draft) => {
            draft.login.uris = [{ uri: "https://203.0.113.10/", match: null }];
        });
        const { container } = render(<ItemIcon item={login} logos />);
        expect(container.querySelector("img")).toBeNull();
        expect(box(container).textContent?.trim()).not.toBe("");
    });
});

describe("the logo choice", () => {
    it("is on unless somebody turned it off", () => {
        expect(readLogosChoice()).toBe(true);
        window.localStorage.setItem(LOGOS_KEY, "on");
        expect(readLogosChoice()).toBe(true);
        window.localStorage.setItem(LOGOS_KEY, "off");
        expect(readLogosChoice()).toBe(false);
    });
});
