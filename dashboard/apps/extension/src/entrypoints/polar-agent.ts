/**
 * Polar's hands inside one tab it opened, or the tab in front once the person
 * allowed its site: injected by the worker (`lib/polar-browser.ts`) into that
 * tab only, never registered on any site.
 *
 * It answers the worker and nobody else - a message from a page or another
 * content script carries a tab, the worker's does not - and it draws the bar
 * that says Polar is using this tab, with Take over and Stop. While the person
 * has the tab, what they type is marked so it is never read. The work itself is `lib/page-agent.ts`.
 *
 * Callback-form listener (`sendResponse` + `return true`): a promise returned
 * from `onMessage` is dropped by Chrome (see the WXT note in the repository).
 */

import * as agent from "@/lib/page-agent";
import type { AgentOp, AgentReply } from "@/lib/polar-browser-ops";

const MARK = "__polarisPolarAgent";

export default defineUnlistedScript({
    main() {
        const scope = globalThis as unknown as Record<string, boolean | undefined>;
        if (window.top !== window || scope[MARK]) return;
        scope[MARK] = true;
        const refs = new agent.RefTable();
        let bar: HTMLElement | null = null;
        let label: HTMLElement | null = null;
        let takeButton: HTMLButtonElement | null = null;
        let words = { text: "", taken: "", take: "", give: "" };
        let held = false;
        /** Boxes the person typed in while they had the tab. */
        const edited = new Set<HTMLElement>();

        const tell = (message: Record<string, unknown>) =>
            void browser.runtime.sendMessage(message).catch(() => undefined);

        /** Marks what the person typed as never to be read, and hands the
         *  values to the worker so they are taken out of the page's text too. */
        const flush = () => {
            const values: string[] = [];
            for (const box of edited) {
                const field = box as HTMLInputElement & { __polarisFilled?: string };
                const value = field.isContentEditable ? field.innerText : field.value;
                field.__polarisFilled ??= "value";
                if (value) values.push(value.slice(0, 4_000));
            }
            if (values.length) tell({ kind: "polarBrowserTyped", values });
        };

        const paint = () => {
            if (label) label.textContent = held ? words.taken : words.text;
            if (takeButton) takeButton.textContent = held ? words.give : words.take;
        };

        const remove = () => {
            bar?.remove();
            bar = null;
        };

        const stopPolar = () => {
            tell({ kind: "polarBrowserStop" });
            held = false;
            remove();
        };

        const showBar = (op: Extract<AgentOp, { op: "banner" }>) => {
            words = op;
            held = op.held;
            if (bar?.isConnected) return paint();
            bar = document.createElement("div");
            bar.style.cssText = "all:initial";
            const shadow = bar.attachShadow({ mode: "closed" });
            const box = document.createElement("div");
            box.style.cssText =
                "position:fixed;top:8px;left:50%;transform:translateX(-50%);z-index:2147483647;display:flex;flex-wrap:wrap;gap:8px;align-items:center;justify-content:center;width:max-content;max-width:calc(100vw - 32px);padding:6px 8px 6px 12px;border-radius:18px;background:#4c1d95;color:#fff;font:500 13px/1.4 system-ui,sans-serif;box-shadow:0 4px 16px rgba(0,0,0,.25)";
            label = document.createElement("span");
            label.setAttribute("role", "status");
            label.style.cssText =
                "min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap";
            const button = (solid: boolean, press: () => void) => {
                const made = document.createElement("button");
                made.type = "button";
                made.style.cssText = `flex-shrink:0;border:1px solid #fff;border-radius:999px;padding:3px 10px;background:${solid ? "#fff" : "transparent"};color:${solid ? "#4c1d95" : "#fff"};font:600 12px system-ui,sans-serif;cursor:pointer`;
                made.addEventListener("click", (event) => {
                    if (event.isTrusted) press();
                });
                return made;
            };
            takeButton = button(false, () => {
                if (held) {
                    flush();
                    edited.clear();
                }
                held = !held;
                tell({ kind: held ? "polarBrowserTakeOver" : "polarBrowserGiveBack" });
                paint();
            });
            const stopButton = button(true, stopPolar);
            stopButton.textContent = op.stop;
            box.append(label, takeButton, stopButton);
            shadow.append(box);
            document.documentElement.append(bar);
            paint();
        };

        window.addEventListener(
            "input",
            (event) => {
                const target = event.composedPath()[0];
                if (!held || !event.isTrusted || !(target instanceof HTMLElement)) return;
                edited.add(target);
            },
            true
        );
        // Before a page can act on what was typed, and before it goes away.
        window.addEventListener("change", () => held && flush(), true);
        window.addEventListener("pagehide", () => held && flush(), true);
        window.addEventListener(
            "keydown",
            (event) => {
                if (!event.isTrusted) return;
                if (held && event.key === "Enter") flush();
                // Esc stops Polar while it is at work here; a person who has
                // the tab keeps their Esc.
                else if (!held && bar?.isConnected && event.key === "Escape") stopPolar();
            },
            true
        );

        /** Draws where an action lands. */
        const outline = (ref: string) => {
            const target = refs.lookup(ref);
            if (!target) return;
            const rect = target.getBoundingClientRect();
            const mark = document.createElement("div");
            mark.style.cssText = `all:initial;position:fixed;pointer-events:none;z-index:2147483646;box-sizing:border-box;border:2px solid #7c3aed;border-radius:4px;background:rgba(124,58,237,.14);left:${rect.left - 2}px;top:${rect.top - 2}px;width:${rect.width + 4}px;height:${rect.height + 4}px`;
            document.documentElement.append(mark);
            setTimeout(() => mark.remove(), 900);
        };

        const run = (op: AgentOp): AgentReply => {
            if (op.op === "click" || op.op === "type" || op.op === "hover" || op.op === "select")
                outline(op.ref);
            switch (op.op) {
                case "banner":
                    showBar(op);
                    return { ok: true };
                case "unbanner":
                    remove();
                    return { ok: true };
                case "snapshot":
                    return { ok: true, elements: agent.snapshot(document, refs, op.query) };
                case "read": {
                    const read = agent.readText(document, op.selector);
                    if (!read)
                        return {
                            ok: false,
                            refusal: "failed",
                            detail: "nothing matches that selector"
                        };
                    return { ok: true, ...read };
                }
                case "click":
                    return agent.clickRef(refs, op.ref);
                case "type":
                    return agent.typeRef(refs, op.ref, op.text, op.submit);
                case "key":
                    return agent.pressKeys(document, op.keys);
                case "scroll":
                    return agent.scrollPage(document, refs, op.direction, op.amount, op.ref);
                case "hover":
                    return agent.hoverRef(refs, op.ref);
                case "select":
                    return agent.selectRef(refs, op.ref, op.value);
                case "risk":
                    return { ok: true, ...agent.riskOf(document, refs, op.of) };
            }
        };

        browser.runtime.onMessage.addListener((raw, sender, sendResponse): boolean => {
            if (sender.id !== browser.runtime.id || sender.tab) return false;
            const message = raw as { polarAgent?: AgentOp } | null;
            if (!message?.polarAgent) return false;
            try {
                sendResponse({
                    ...run(message.polarAgent),
                    title: document.title,
                    url: location.href
                });
            } catch {
                sendResponse({ ok: false, refusal: "failed" });
            }
            return true;
        });
    }
});
