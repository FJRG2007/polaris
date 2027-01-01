/** Building elements. Every text is set as text: nothing here parses HTML. */

import type { FromView } from "../view/protocol";

declare function acquireVsCodeApi(): { postMessage(message: FromView): void };

export const vscode = acquireVsCodeApi();
export const send = (message: FromView): void => vscode.postMessage(message);

type Child = Node | string | null | false | undefined;
type Props = { class?: string; label?: string; onClick?: () => void; disabled?: boolean; role?: string };

export function el<K extends keyof HTMLElementTagNameMap>(
    tag: K,
    props: Props = {},
    ...children: Child[]
): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag);
    if (props.class) node.className = props.class;
    if (props.label) node.setAttribute("aria-label", props.label);
    if (props.role) node.setAttribute("role", props.role);
    if (props.onClick) node.addEventListener("click", props.onClick);
    if (props.disabled) (node as HTMLElement & { disabled: boolean }).disabled = true;
    node.append(...children.filter((child): child is Node | string => Boolean(child)));
    return node;
}

export function button(text: string, onClick: () => void, extra: Props = {}): HTMLButtonElement {
    const node = el("button", { ...extra, onClick }, text);
    node.type = "button";
    return node;
}

export interface Segment {
    readonly code: boolean;
    readonly text: string;
    /** The fence's info string. */
    readonly info: string;
}

/** Text cut at its fenced code blocks; an unclosed fence runs to the end. */
export function segments(text: string): Segment[] {
    const out: Segment[] = [];
    let open: { fence: string; info: string } | null = null;
    let lines: string[] = [];
    const flush = (code: boolean, info: string) => {
        const joined = lines.join("\n");
        if (code || joined.trim()) out.push({ code, text: joined, info });
        lines = [];
    };
    for (const line of text.split("\n")) {
        const fence = /^\s{0,3}(`{3,}|~{3,})(.*)$/.exec(line);
        if (!open && fence) {
            flush(false, "");
            open = { fence: fence[1]!, info: fence[2]!.trim() };
        } else if (open && fence && fence[1]!.startsWith(open.fence) && !fence[2]!.trim()) {
            flush(true, open.info);
            open = null;
        } else lines.push(line);
    }
    flush(open !== null, open?.info ?? "");
    return out;
}
