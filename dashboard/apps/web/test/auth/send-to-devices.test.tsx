// @vitest-environment jsdom

/** The button under a sign-in code: what it asks for, sends and shows. */

import { MessagesWrapper } from "../setup/i18n";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const sendCodeByEmailAction = vi.fn(async (_code: string, _email: string) => ({
    ok: true as const,
    matchNumber: 42
}));
const sendCodeToMyDevicesAction = vi.fn(async (_code: string) => ({ ok: true as const, matchNumber: 57 }));
vi.mock("../../src/app/oauth/login/send-code-actions", () => ({
    sendCodeByEmailAction,
    sendCodeToMyDevicesAction
}));

const { SendToDevices } = await import("../../src/app/oauth/login/send-to-devices");

function Panel({ signedIn }: { signedIn: boolean }) {
    const [email, setEmail] = useState("");
    return <SendToDevices deviceCode="device-secret" signedIn={signedIn} email={email} onEmailChange={setEmail} />;
}

const show = (signedIn: boolean) =>
    render(
        <MessagesWrapper>
            <Panel signedIn={signedIn} />
        </MessagesWrapper>
    );

const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

describe("send it to my devices", () => {
    it("asks for an email, refuses a bad one, then shows the number to pick", async () => {
        show(false);
        press("Send it to my devices");
        const field = screen.getByRole("textbox");
        fireEvent.change(field, { target: { value: "somebody" } });
        press("Send");
        expect(screen.getByRole("alert").textContent).toBe("Enter a valid email.");
        expect(sendCodeByEmailAction).not.toHaveBeenCalled();
        fireEvent.change(field, { target: { value: "Somebody@Example.com" } });
        press("Send");
        expect(await screen.findByText("42")).toBeTruthy();
        expect(sendCodeByEmailAction).toHaveBeenCalledTimes(1);
    });

    it("asks for nothing when the screen already knows the account", async () => {
        show(true);
        press("Send it to my devices");
        expect(await screen.findByText("57")).toBeTruthy();
        expect(screen.queryByRole("textbox")).toBeNull();
    });
});
