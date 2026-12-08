// @vitest-environment jsdom
/**
 * The hidden field the phone keyboard types into sends what was typed to the
 * remote computer: new text as text, a deletion as Backspace, the keys a phone
 * keyboard cannot type as text passed straight through, and a paste as text.
 */

import { createRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { SENTINEL } from "@polaris-app/remote-desktops/src/screens/phone-keyboard";
import { PhoneKeyboardField } from "@polaris-app/remote-desktops/src/screens/phone-session";
import type { Engine } from "@polaris-app/remote-desktops/src/screens/engines";

function setup() {
    const sendText = vi.fn();
    const sendKey = vi.fn();
    const engine = { current: { sendText, sendKey } as unknown as Engine };
    const field = createRef<HTMLTextAreaElement>();
    render(<PhoneKeyboardField field={field} engine={engine} label="Typing field" />);
    const input = screen.getByLabelText("Typing field") as HTMLTextAreaElement;
    return { input, sendText, sendKey };
}

afterEach(cleanup);

describe("PhoneKeyboardField", () => {
    it("sends typed text and a deletion as Backspace", () => {
        const { input, sendText, sendKey } = setup();
        fireEvent.input(input, { target: { value: `${SENTINEL}hi` } });
        expect(sendText).toHaveBeenCalledWith("hi");
        fireEvent.input(input, { target: { value: `${SENTINEL}h` } });
        expect(sendKey).toHaveBeenCalledWith({ code: "Backspace", down: true });
        expect(sendKey).toHaveBeenCalledWith({ code: "Backspace", down: false });
    });

    it("keeps deleting on the remote computer once the field is empty", () => {
        const { input, sendKey } = setup();
        fireEvent.input(input, { target: { value: SENTINEL.slice(1) } });
        expect(sendKey).toHaveBeenCalledTimes(2);
        expect(input.value).toBe(SENTINEL);
    });

    it("passes Enter and the arrows through as keys", () => {
        const { input, sendKey, sendText } = setup();
        fireEvent.keyDown(input, { key: "Enter", code: "Enter" });
        fireEvent.keyDown(input, { key: "ArrowLeft", code: "ArrowLeft" });
        fireEvent.keyDown(input, { key: "a", code: "KeyA" });
        expect(sendKey.mock.calls.map(([key]) => key.code)).toEqual(["Enter", "Enter", "ArrowLeft", "ArrowLeft"]);
        expect(sendText).not.toHaveBeenCalled();
    });

    it("sends a paste as text", () => {
        const { input, sendText } = setup();
        fireEvent.paste(input, { clipboardData: { getData: () => "copied here" } });
        expect(sendText).toHaveBeenCalledWith("copied here");
    });
});
