// @vitest-environment jsdom
/** The name to type is bold and quoted wherever a sentence puts it. */

import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { withConfirmName } from "../src/components/confirm-name";

afterEach(cleanup);

describe("withConfirmName", () => {
    it("draws the name bold and between quotes, wherever the translation puts it", () => {
        const english = render(
            <p>{withConfirmName((name) => `Type ${name} to confirm`, "Windows Demos")}</p>
        );
        expect(english.container.textContent).toBe('Type "Windows Demos" to confirm');
        expect(english.container.querySelector("strong")?.textContent).toBe('"Windows Demos"');
        cleanup();
        const spanish = render(
            <p>{withConfirmName((name) => `Escribe ${name} para confirmar`, "Windows Demos")}</p>
        );
        expect(spanish.container.querySelector("strong")?.textContent).toBe('"Windows Demos"');
    });

    it("keeps a sentence that does not place the name as it is", () => {
        const plain = render(<p>{withConfirmName(() => "Confirm", "x")}</p>);
        expect(plain.container.textContent).toBe("Confirm");
    });
});
