/**
 * The sidebar's script. The composer and the tab bar are made once, so typing,
 * focus and the caret survive every redraw; only the lists are rebuilt.
 */

import type { ViewStrings } from "../view/strings";
import { segments } from "../view/segments";
import { button, el, send, vscode } from "./dom";
import type { ChatMessage, OpenSession, ToView, ViewState } from "../view/protocol";

const s = JSON.parse(document.body.dataset.strings ?? "{}") as ViewStrings;
let state: ViewState | null = null;

const noticeText = el("span", { class: "grow" });
const notice = el(
    "div",
    { class: "notice bar", role: "alert" },
    noticeText,
    button(s.retry, () => send({ type: "reload" }))
);
const signedOut = el("section", { class: "signed-out" }, el("p", {}, s.signedOut), button(s.signIn, () => send({ type: "signIn" }), { class: "primary" }));

const tabs = (["chat", "code"] as const).map((tab) => {
    const node = button(tab === "chat" ? s.chat : s.code, () => send({ type: "tab", tab }), { role: "tab" });
    node.id = `tab-${tab}`;
    node.setAttribute("aria-controls", `panel-${tab}`);
    return node;
});
const tabBar = el("div", { class: "tabs", role: "tablist", label: s.tabs }, ...tabs);
tabBar.addEventListener("keydown", (event) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    const next = state?.tab === "chat" ? "code" : "chat";
    send({ type: "tab", tab: next });
    tabs[next === "chat" ? 0 : 1]!.focus();
});

/** A text box that sends on Enter and keeps Shift+Enter for a new line. */
function composer(placeholder: string, submit: string, onSend: (text: string) => void) {
    const box = el("textarea", { label: placeholder });
    box.placeholder = placeholder;
    box.rows = 3;
    const go = () => {
        if (!box.value.trim()) return;
        onSend(box.value);
        box.value = "";
    };
    box.addEventListener("keydown", (event) => {
        if (event.defaultPrevented || event.key !== "Enter" || event.shiftKey || event.isComposing) return;
        event.preventDefault();
        go();
    });
    const action = button(submit, go, { class: "primary" });
    return { box, action };
}

// Chat
const modelPick = el("select", { label: s.model });
modelPick.addEventListener("change", () => send({ type: "model", id: modelPick.value }));
const log = el("div", { class: "log", role: "log", label: s.messages });
const chips = el("ul", { class: "chips" });
const suggestions = el("ul", { class: "suggestions", role: "listbox", label: s.suggestions });
const chat = composer(s.placeholder, s.send, (text) => send({ type: "send", text }));
const stop = button(s.stop, () => send({ type: "stop" }));
let picked = 0;

/** The `@word` the caret is at, if it is at one. */
function mention(): { start: number; query: string } | null {
    const before = chat.box.value.slice(0, chat.box.selectionStart);
    const match = /(?:^|\s)@([^\s@]*)$/.exec(before);
    return match ? { start: before.length - match[1]!.length - 1, query: match[1]! } : null;
}
function highlight(): void {
    [...suggestions.children].forEach((row, index) => {
        row.id = `suggestion-${index}`;
        row.setAttribute("aria-selected", String(index === picked));
    });
    if (suggestions.children.length > 0) chat.box.setAttribute("aria-activedescendant", `suggestion-${picked}`);
    else chat.box.removeAttribute("aria-activedescendant");
}
function choose(path: string): void {
    const at = mention();
    if (at) chat.box.setRangeText("", at.start, chat.box.selectionStart, "end");
    suggestions.replaceChildren();
    highlight();
    send({ type: "pick", path });
    chat.box.focus();
}
function showFiles(files: string[]): void {
    picked = 0;
    suggestions.replaceChildren(
        ...(mention() ? files : []).map((file, index) => {
            const row = el("li", { role: "option", onClick: () => choose(file) }, file);
            row.setAttribute("aria-selected", String(index === 0));
            return row;
        })
    );
    highlight();
}
chat.box.addEventListener("input", () => {
    const at = mention();
    if (at) send({ type: "complete", query: at.query });
    else suggestions.replaceChildren();
});
// Before the composer's own Enter, so a picked file is not sent as text.
chat.box.addEventListener(
    "keydown",
    (event) => {
        const rows = [...suggestions.children];
        if (rows.length === 0) return;
        if (event.key === "Escape") suggestions.replaceChildren();
        else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            picked = (picked + (event.key === "ArrowDown" ? 1 : rows.length - 1)) % rows.length;
            highlight();
            rows[picked]!.scrollIntoView({ block: "nearest" });
        } else if (event.key === "Enter" || event.key === "Tab") choose(rows[picked]!.textContent ?? "");
        else return;
        highlight();
        event.preventDefault();
        event.stopImmediatePropagation();
    },
    true
);

const chatPanel = el(
    "section",
    { class: "panel", role: "tabpanel" },
    el("div", { class: "bar" }, modelPick, button(s.newChat, () => send({ type: "newChat" }))),
    log,
    el(
        "div",
        { class: "composer" },
        chips,
        suggestions,
        chat.box,
        el("div", { class: "bar" }, button(s.addContext, () => send({ type: "addContext" })), chat.action, stop)
    )
);
chatPanel.id = "panel-chat";
chatPanel.setAttribute("aria-labelledby", "tab-chat");
// Files dragged from the explorer arrive as a list of addresses (with Shift held).
chatPanel.addEventListener("dragover", (event) => event.preventDefault());
chatPanel.addEventListener("drop", (event) => {
    event.preventDefault();
    const uris = (event.dataTransfer?.getData("text/uri-list") ?? "").split(/\r?\n/).filter((line) => line && !line.startsWith("#"));
    if (uris.length > 0) send({ type: "drop", uris: uris.slice(0, 20) });
});

function body(text: string): Node[] {
    return segments(text).map((part) => {
        if (!part.code) return el("p", {}, part.text);
        const lang = part.info.split(/\s+/)[0] ?? "";
        return el(
            "figure",
            {},
            el(
                "figcaption",
                {},
                el("span", {}, part.info),
                button(s.copy, () => send({ type: "copy", text: part.text })),
                button(s.insert, () => send({ type: "insert", text: part.text })),
                button(s.openFile, () => send({ type: "open", text: part.text, lang }))
            ),
            el("pre", { class: "code" }, el("code", {}, part.text))
        );
    });
}

const fileStatus = { pending: s.pending, accepted: s.accepted, rejected: s.rejected, refused: s.refused };

function proposals(message: ChatMessage): Node | null {
    const files = message.files ?? [];
    if (files.length === 0) return null;
    const open = files.some((file) => file.status === "pending");
    return el(
        "section",
        { class: "proposals", label: s.proposed },
        el("h3", {}, s.proposed),
        el(
            "ul",
            {},
            ...files.map((file) =>
                el(
                    "li",
                    {},
                    el("span", { class: "grow" }, file.path),
                    el("span", { class: "muted" }, fileStatus[file.status]),
                    button(s.review, () => send({ type: "review", id: message.id, path: file.path })),
                    file.status === "pending" &&
                        button(s.accept, () => send({ type: "decide", id: message.id, path: file.path, accept: true })),
                    file.status === "pending" &&
                        button(s.reject, () => send({ type: "decide", id: message.id, path: file.path, accept: false }))
                )
            )
        ),
        open &&
            el(
                "div",
                { class: "bar" },
                button(s.acceptAll, () => send({ type: "decide", id: message.id, path: null, accept: true }), { class: "primary" }),
                button(s.rejectAll, () => send({ type: "decide", id: message.id, path: null, accept: false }))
            )
    );
}

const bubbles = new Map<string, HTMLElement>();
/** What the log was last drawn from: redrawing the same would be read out again. */
let drawn = "";

function bubble(message: ChatMessage, last: boolean, streaming: boolean): HTMLElement {
    const content = el("div", { class: "content" }, ...body(message.text));
    bubbles.set(message.id, content);
    const answered = message.role === "assistant" && !(last && streaming);
    return el(
        "article",
        { class: message.role },
        el("h2", {}, message.role === "user" ? s.you : s.polar),
        message.attached && el("p", { class: "muted" }, message.attached.join(", ")),
        content,
        last && streaming && !message.text && el("p", { class: "muted", role: "status" }, s.answering),
        message.error && el("p", { class: "notice" }, message.error),
        proposals(message),
        answered &&
            el(
                "div",
                { class: "bar" },
                message.text && button(s.copy, () => send({ type: "copy", text: message.text })),
                last && button(s.retry, () => send({ type: "retry" }))
            )
    );
}

// Code
const codePanel = el("section", { class: "panel", role: "tabpanel" });
codePanel.id = "panel-code";
codePanel.setAttribute("aria-labelledby", "tab-code");
const start = composer(s.startPlaceholder, s.start, (text) => send({ type: "start", text }));
const say = composer(s.sayPlaceholder, s.send, (text) => send({ type: "say", text }));
const groups = { needsYou: s.needsYou, working: s.working, done: s.done };

const listHead = el(
    "div",
    { class: "composer" },
    start.box,
    el("div", { class: "bar" }, start.action, button(s.refresh, () => send({ type: "sessions" })))
);
const list = el("div", { class: "log" });

function drawList(next: ViewState): void {
    const rows = next.sessions;
    list.replaceChildren(
        ...(rows === null
            ? // A list that failed says why above; it is not still loading.
              next.notice
                ? []
                : [el("p", { class: "muted", role: "status" }, s.loading)]
            : rows.length === 0
              ? [el("p", { class: "muted" }, s.noSessions)]
              : (Object.keys(groups) as (keyof typeof groups)[]).flatMap((group) => {
                    const inGroup = rows.filter((row) => row.group === group);
                    return inGroup.length === 0
                        ? []
                        : [
                              el("h2", {}, groups[group]),
                              el(
                                  "ul",
                                  { class: "sessions" },
                                  ...inGroup.map((row) =>
                                      el(
                                          "li",
                                          {},
                                          el(
                                              "button",
                                              { onClick: () => send({ type: "openSession", id: row.id }) },
                                              el("span", { class: "title" }, row.title),
                                              el("span", { class: "muted" }, row.where)
                                          )
                                      )
                                  )
                              )
                          ];
                }))
    );
}

// The question is kept while its request is the same, so a redraw cannot clear what was picked.
const asking = el("section", { class: "asking", label: s.asking });
let asked = "";
function drawPermission(open: OpenSession): void {
    const request = open.permission;
    if ((request?.id ?? "") === asked) return;
    asked = request?.id ?? "";
    asking.replaceChildren();
    if (!request) return;
    const answer = (choice: "allow" | "deny" | "always", answers?: Record<string, string>) =>
        send({ type: "answer", requestId: request.id, choice, ...(answers ? { answers } : {}) });
    asking.append(el("h2", {}, s.asking));
    if (request.kind === "question") {
        const fields = request.questions.map((question) => {
            const inputs = question.options.map((option) => {
                const input = el("input", {});
                input.type = question.multiSelect ? "checkbox" : "radio";
                input.name = question.question;
                input.value = option;
                return el("label", {}, input, option);
            });
            return el("fieldset", {}, el("legend", {}, question.question), ...inputs);
        });
        const submit = () => {
            const answers: Record<string, string> = {};
            request.questions.forEach((question, index) => {
                const chosen = [...fields[index]!.querySelectorAll<HTMLInputElement>("input:checked")].map((input) => input.value);
                if (chosen.length > 0) answers[question.question] = chosen.join(", ");
            });
            if (Object.keys(answers).length === request.questions.length) answer("allow", answers);
        };
        asking.append(...fields, el("div", { class: "bar" }, button(s.answer, submit, { class: "primary" }), button(s.deny, () => answer("deny"))));
        return;
    }
    asking.append(
        el("p", {}, request.tool),
        el("pre", {}, request.detail),
        el(
            "div",
            { class: "bar" },
            button(s.allow, () => answer("allow"), { class: "primary" }),
            request.kind === "permission" && button(s.allowAlways, () => answer("always")),
            button(s.deny, () => answer("deny"))
        )
    );
}

const title = el("h2", { class: "grow" });
const transcript = el("div", { class: "log", role: "log", label: s.transcript });
const changes = el("div", { class: "changes" });
const over = el("p", { class: "muted" }, s.over);
const stopSession = button(s.stopSession, () => send({ type: "stopSession" }));
const sessionFoot = el("div", { class: "composer" }, say.box, el("div", { class: "bar" }, say.action, stopSession));
const session = [
    el(
        "div",
        { class: "bar" },
        button(s.back, () => send({ type: "back" })),
        button(s.browse, () => send({ type: "browse" })),
        button(s.changes, () => send({ type: "changes" }))
    ),
    title,
    changes,
    transcript,
    asking,
    over,
    sessionFoot
];
let shown: "list" | "session" | "" = "";

function drawCode(next: ViewState): void {
    const open = next.open;
    const view = open ? "session" : "list";
    if (view !== shown) {
        codePanel.replaceChildren(...(open ? session : [listHead, list]));
        shown = view;
        asked = "";
        asking.replaceChildren();
    }
    start.action.disabled = next.busy;
    say.action.disabled = next.busy;
    if (!open) return drawList(next);
    title.textContent = `${open.title} (${open.state})`;
    over.hidden = !open.over;
    sessionFoot.hidden = open.over;
    const atEnd = transcript.scrollHeight - transcript.scrollTop - transcript.clientHeight < 40;
    transcript.replaceChildren(
        ...open.items.map((item) =>
            item.who === "tool" || item.who === "system"
                ? el("details", {}, el("summary", {}, item.label || item.who), el("pre", {}, item.body))
                : el("article", { class: item.who }, ...body(item.body))
        )
    );
    if (atEnd) transcript.scrollTop = transcript.scrollHeight;
    drawPermission(open);
    changes.replaceChildren(
        ...(open.changes === null
            ? []
            : open.changes.length === 0
              ? [el("p", { class: "muted" }, s.noChanges)]
              : [
                    el(
                        "ul",
                        {},
                        ...open.changes.map((file) =>
                            el("li", {}, button(`${file.status} ${file.path}`, () => send({ type: "diff", path: file.path })))
                        )
                    )
                ])
    );
}

function draw(next: ViewState): void {
    const first = state === null;
    state = next;
    noticeText.textContent = next.notice;
    notice.hidden = !next.notice;
    signedOut.hidden = next.signedIn;
    tabBar.hidden = !next.signedIn;
    chatPanel.hidden = !next.signedIn || next.tab !== "chat";
    codePanel.hidden = !next.signedIn || next.tab !== "code";
    tabs.forEach((node, index) => {
        const on = next.tab === (index === 0 ? "chat" : "code");
        node.setAttribute("aria-selected", String(on));
        node.tabIndex = on ? 0 : -1;
    });
    const models = next.models.length > 0 ? next.models : [{ id: next.model, name: next.model }];
    modelPick.replaceChildren(
        ...models.map((model) => {
            const option = el("option", {}, model.name);
            option.value = model.id;
            return option;
        })
    );
    modelPick.value = next.model;
    const atEnd = first || log.scrollHeight - log.scrollTop - log.clientHeight < 40;
    const key = JSON.stringify([next.messages, next.streaming]);
    if (key !== drawn) {
        drawn = key;
        bubbles.clear();
        log.replaceChildren(
            ...(next.messages.length === 0
                ? [el("p", { class: "muted" }, s.empty)]
                : next.messages.map((message, index) => bubble(message, index === next.messages.length - 1, next.streaming)))
        );
        if (atEnd) log.scrollTop = log.scrollHeight;
    }
    chips.replaceChildren(
        ...next.chips.map((chip) =>
            el("li", {}, el("span", {}, chip.label), button("x", () => send({ type: "removeChip", id: chip.id }), { label: `${s.remove} ${chip.label}` }))
        )
    );
    chat.action.hidden = next.streaming;
    stop.hidden = !next.streaming;
    drawCode(next);
}

window.addEventListener("message", (event: MessageEvent<ToView>) => {
    const message = event.data;
    if (message.type === "state") draw(message.state);
    else if (message.type === "files") showFiles(message.files);
    else if (state) {
        const target = state.messages.find((entry) => entry.id === message.id);
        const node = bubbles.get(message.id);
        if (!target || !node) return;
        const atEnd = log.scrollHeight - log.scrollTop - log.clientHeight < 40;
        target.text += message.text;
        node.replaceChildren(...body(target.text));
        if (atEnd) log.scrollTop = log.scrollHeight;
    }
});

document.body.append(notice, signedOut, tabBar, chatPanel, codePanel);
vscode.postMessage({ type: "ready" });
