// @vitest-environment jsdom

/**
 * A house with one sound system of six speakers saw six accounts: each speaker
 * is its own connection. Connections of one make are one row that opens onto
 * each of them.
 */

import "@/components/app-host/client";
import { MessagesWrapper } from "../../setup/i18n";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import {
    AccountsTable,
    groupAccounts,
    groupSummary
} from "../../../../places/src/screens/devices/accounts-table";
import type { DeviceAccountView } from "../../../../places/src/lib/device-accounts";

function account(id: string, connection: string, extra: Partial<DeviceAccountView> = {}) {
    return {
        id,
        connection,
        connectionLabel: connection,
        brand: connection,
        label: id,
        status: "ok",
        statusNote: "",
        lastSyncedAt: "2026-12-28T13:57:00.000Z",
        options: {},
        deviceCount: 1,
        ...extra
    } as unknown as DeviceAccountView;
}

const speakers = ["Sound Suite", "Sound Suite1", "Sound Suite2"].map((id) =>
    account(id, "lg-speaker")
);

afterEach(cleanup);

describe("grouping the accounts", () => {
    it("puts a make's connections in one row where its first one stood", () => {
        const gree = account("Gree", "gree");
        const local = (connection: string) => connection === "lg-speaker";
        const items = groupAccounts([gree, ...speakers], local);
        expect(items.map((item) => item.kind)).toEqual(["one", "group"]);
        const group = items[1]!;
        expect(group.kind === "group" && group.accounts.map((one) => one.id)).toEqual([
            "Sound Suite",
            "Sound Suite1",
            "Sound Suite2"
        ]);
        expect(groupAccounts([gree], local).map((item) => item.kind)).toEqual(["one"]);
        // Two accounts at a maker's cloud are two accounts, each its own row.
        const clouds = [account("Home", "nuki-web"), account("Office", "nuki-web")];
        expect(groupAccounts(clouds, local).map((item) => item.kind)).toEqual(["one", "one"]);
    });

    it("shows the state that most needs somebody, every device and the latest read", () => {
        const summary = groupSummary([
            speakers[0]!,
            account("Far", "lg-speaker", {
                status: "unreachable",
                deviceCount: 2,
                lastSyncedAt: "2026-12-28T14:10:00.000Z"
            })
        ]);
        expect(summary).toEqual({
            state: "unreachable",
            devices: 3,
            lastSyncedAt: "2026-12-28T14:10:00.000Z"
        });
    });

    it("draws the group closed and opens it onto each connection", () => {
        render(
            <MessagesWrapper>
                <AccountsTable
                    accounts={[account("Gree", "gree"), ...speakers]}
                    canManage
                    shownAccountId={null}
                    onShowDevices={() => {}}
                    onReconnect={() => {}}
                    onConnect={() => {}}
                    onLink={() => {}}
                    onAdjust={() => {}}
                    onDisconnect={() => {}}
                />
            </MessagesWrapper>
        );
        expect(screen.getByText("3 connections")).toBeTruthy();
        expect(screen.queryByText("Sound Suite1")).toBeNull();
        const toggle = screen
            .getAllByRole("button")
            // The filters are buttons with aria-expanded too: the group's names its count.
            .find((button) => button.getAttribute("title")?.endsWith("3 connections"))!;
        expect(toggle.getAttribute("aria-expanded")).toBe("false");
        fireEvent.click(toggle);
        expect(screen.getByText("Sound Suite1")).toBeTruthy();
        expect(toggle.getAttribute("aria-expanded")).toBe("true");
    });
});
