// @vitest-environment jsdom

/**
 * The Add interface and Add peer dialogs refuse a repeat the way every other
 * add dialog does: named as it is typed, Save disabled, and "Show it" closes
 * the dialog onto the existing row instead of silently letting a duplicate
 * through to the router.
 */

import { MessagesWrapper } from "../../setup/i18n";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { WireguardInterface, WireguardPeer } from "@/lib/router/equipment/wireguard";
import { InterfaceDialog, PeerDialog } from "@/app/(app)/router/equipment/wireguard-dialogs";

afterEach(() => cleanup());

const WG0: WireguardInterface = {
    name: "wg0",
    port: 51820,
    publicKey: "key0",
    running: true,
    disabled: false,
    address: "10.99.0.1/24",
    portOpen: true,
    peers: []
};

const PHONE: WireguardPeer = {
    id: "peer-1",
    interface: "wg0",
    label: "Phone",
    publicKey: "abc123publickey",
    allowedAddress: ["10.99.0.2/32"],
    endpoint: null,
    keepalive: 25,
    handshakeAgo: null,
    connected: false,
    rx: 0,
    tx: 0,
    disabled: false,
    own: true
};

function openInterfaceDialog(
    listed: readonly WireguardInterface[] = [],
    onShow: (existing: WireguardInterface) => void = () => {}
) {
    render(
        <InterfaceDialog
            routerId="router-1"
            listed={listed}
            busy={false}
            onClose={() => {}}
            onShow={onShow}
            onCloseAutoFocus={() => {}}
            onSave={() => {}}
        />,
        { wrapper: MessagesWrapper }
    );
    return screen.getByRole("dialog");
}

function openPeerDialog(
    listed: readonly WireguardPeer[] = [],
    onShow: (existing: WireguardPeer) => void = () => {}
) {
    render(
        <PeerDialog
            routerId="router-1"
            iface="wg0"
            listed={listed}
            busy={false}
            onClose={() => {}}
            onShow={onShow}
            onCloseAutoFocus={() => {}}
            onSave={() => {}}
        />,
        { wrapper: MessagesWrapper }
    );
    return screen.getByRole("dialog");
}

describe("InterfaceDialog", () => {
    it("names the interface already on the router as its name is typed, and disables Create", () => {
        const dialog = openInterfaceDialog([WG0]);
        // A free port, so only the name is checked here.
        fireEvent.change(within(dialog).getByLabelText("Port *"), { target: { value: "51821" } });
        fireEvent.change(within(dialog).getByLabelText("Name *"), { target: { value: " wg0 " } });
        expect(within(dialog).getAllByText("Already on your list as wg0.")).toHaveLength(1);
        expect(
            within(dialog).getByRole("button", { name: "Create" }).getAttribute("aria-disabled")
        ).toBe("true");
        // A different name is free, but the port still matches wg0's.
        fireEvent.change(within(dialog).getByLabelText("Port *"), { target: { value: "51820" } });
        fireEvent.change(within(dialog).getByLabelText("Name *"), { target: { value: "wg1" } });
        expect(within(dialog).getAllByText("Already on your list as wg0.")).toHaveLength(1);
        fireEvent.change(within(dialog).getByLabelText("Port *"), { target: { value: "51822" } });
        expect(within(dialog).queryByText("Already on your list as wg0.")).toBeNull();
    });

    it("closes onto the existing interface when Show it is pressed", () => {
        const onShow = vi.fn();
        const dialog = openInterfaceDialog([WG0], onShow);
        fireEvent.change(within(dialog).getByLabelText("Port *"), { target: { value: "51821" } });
        fireEvent.change(within(dialog).getByLabelText("Name *"), { target: { value: "wg0" } });
        fireEvent.click(within(dialog).getByRole("button", { name: "Show it" }));
        expect(onShow).toHaveBeenCalledWith(WG0);
    });

    it("lets a free name and port through with nothing flagged", () => {
        const dialog = openInterfaceDialog([WG0]);
        fireEvent.change(within(dialog).getByLabelText("Name *"), { target: { value: "wg1" } });
        fireEvent.change(within(dialog).getByLabelText("Port *"), { target: { value: "51821" } });
        expect(within(dialog).queryByRole("alert")).toBeNull();
        expect(
            within(dialog).getByRole("button", { name: "Create" }).getAttribute("aria-disabled")
        ).toBe("false");
    });
});

describe("PeerDialog", () => {
    it("names the peer whose public key is already on the interface, and disables Save", () => {
        const dialog = openPeerDialog([PHONE]);
        fireEvent.change(within(dialog).getByLabelText("Name *"), { target: { value: "Again" } });
        fireEvent.change(within(dialog).getByLabelText("Public key *"), {
            target: { value: " abc123publickey " }
        });
        expect(within(dialog).getByText("Already on your list as Phone.")).toBeTruthy();
        expect(
            within(dialog).getByRole("button", { name: "Save" }).getAttribute("aria-disabled")
        ).toBe("true");
    });

    it("closes onto the existing peer when Show it is pressed, and never calls onSave", () => {
        const onShow = vi.fn();
        const onSave = vi.fn();
        render(
            <PeerDialog
                routerId="router-1"
                iface="wg0"
                listed={[PHONE]}
                busy={false}
                onClose={() => {}}
                onShow={onShow}
                onCloseAutoFocus={() => {}}
                onSave={onSave}
            />,
            { wrapper: MessagesWrapper }
        );
        const dialog = screen.getByRole("dialog");
        fireEvent.change(within(dialog).getByLabelText("Name *"), { target: { value: "Again" } });
        fireEvent.change(within(dialog).getByLabelText("Public key *"), {
            target: { value: "abc123publickey" }
        });
        fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
        expect(onSave).not.toHaveBeenCalled();
        fireEvent.click(within(dialog).getByRole("button", { name: "Show it" }));
        expect(onShow).toHaveBeenCalledWith(PHONE);
    });
});
