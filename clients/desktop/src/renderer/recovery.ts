/**
 * The screen the app lays over a Polaris page that failed. It only draws what
 * the main process says, words included, and hands each press back.
 */

import { byId, dressMark, say } from "./dom";
import type { RecoveryAction, RecoveryState } from "@/main/manage-requests";

const api = window.polarisLocal.recovery;
const failure = byId<HTMLParagraphElement>("failure");

dressMark(window.polarisLocal.season);

let failedWords = "";

async function press(action: RecoveryAction): Promise<void> {
    say(failure, null);
    const outcome = await api.act(action).catch(() => ({ ok: false as const, error: failedWords }));
    if (!outcome.ok) say(failure, outcome.error);
}

for (const kind of ["reload", "wait", "browser", "manage", "plugins", "report"] as const) {
    byId(kind).addEventListener("click", () => void press({ kind }));
}

function draw(state: RecoveryState): void {
    failedWords = state.words.failed;
    byId("title").textContent = state.title;
    byId("detail").textContent = state.detail;
    say(byId("note"), state.note || null);
    for (const kind of ["reload", "wait", "browser", "manage", "plugins", "report"] as const) byId(kind).textContent = state.words[kind];
    byId("wait").hidden = !state.canWait;
    byId("report-note").textContent = state.words.reportNote;
    byId("switch-title").textContent = state.words.switchTo;
    byId("others").hidden = state.servers.length === 0;
    byId("hosts").replaceChildren(
        ...state.servers.map((server) => {
            const button = document.createElement("button");
            button.type = "button";
            button.textContent = server.label;
            button.addEventListener("click", () => void press({ kind: "switch", origin: server.origin }));
            return button;
        })
    );
}

async function refresh(): Promise<void> {
    const state = await api.state().catch(() => null);
    if (state) draw(state);
}

api.onChanged(() => void refresh());
void refresh();
