/**
 * Bringing the account's chat key to a browser through the screens a person
 * uses: a recovery kit made on a browser that holds it, and the code typed on
 * one that does not.
 */

import { expect } from "vitest";
import type { Page } from "playwright";
import * as session from "./session";

/** How long a key may take to reach a browser once the code is typed. */
const KEY_BUDGET_MS = 60_000;

/** A recovery kit made on a browser that holds the key; answers the code it shows once. */
export async function createRecoveryKit(page: Page): Promise<string> {
    await page.goto("/account/security");
    await page
        .getByRole("button", { name: session.securityText("recoveryKit.create"), exact: true })
        .first()
        .click();
    const dialog = page.getByRole("dialog", {
        name: session.securityText("recoveryKit.shownTitle")
    });
    await dialog.waitFor({ state: "visible", timeout: 30_000 });
    const lines = (await dialog.innerText()).split("\n").map((entry) => entry.trim());
    const code = lines.find(
        (entry) => /^[0-9A-Z]+(-[0-9A-Z]+)+$/.test(entry) && entry.replace(/-/g, "").length === 32
    );
    expect(code, "the recovery code in the kit").toBeTruthy();
    await dialog
        .getByRole("button", { name: session.securityText("recoveryKit.done"), exact: true })
        .click();
    return code!;
}

/**
 * Bring the account's key to a browser with the recovery code, from the
 * conversation itself (BUG-0295): the missing-key line's Unlock opens the
 * dialog in place, and nothing navigates away from the chat.
 */
export async function restoreWithCode(page: Page, channel: string, code: string): Promise<void> {
    await session.openChat(page, channel);
    // Unlock when nothing else can bring the key; "Use another way" beside the
    // wait while the account has another session (a lost device counts until
    // it is signed out).
    const notice = page.getByRole("status");
    const unlock = notice.getByRole("button", {
        name: session.text("chatKeyNotice.unlock"),
        exact: true
    });
    const otherWay = notice.getByRole("button", {
        name: session.text("chatKeyNotice.otherWay"),
        exact: true
    });
    await unlock.or(otherWay).first().click();
    const dialog = page.getByRole("dialog", { name: session.text("chatKeyNotice.unlockTitle") });
    const toCode = dialog.getByRole("button", {
        name: session.text("chatKeyNotice.useCode"),
        exact: true
    });
    const field = dialog.getByLabel(session.text("chatKeyNotice.codeLabel"));
    // The account may have a password lock too, which is offered first.
    await field.or(toCode).first().waitFor({ state: "visible", timeout: KEY_BUDGET_MS });
    if (await toCode.count()) await toCode.click();
    await field.fill(code);
    await dialog
        .getByRole("button", { name: session.text("chatKeyNotice.unlock"), exact: true })
        .click();
    await dialog.waitFor({ state: "hidden", timeout: KEY_BUDGET_MS });
    expect(new URL(page.url()).pathname, "the unlock stays in the conversation").toContain("/chat");
}
