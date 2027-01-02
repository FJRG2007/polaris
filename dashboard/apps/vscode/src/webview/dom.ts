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
