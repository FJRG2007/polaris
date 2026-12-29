/** The Get help window: draws whatever state the main process says the session is in. */

import { byId, say } from "./dom";
import type { HelpView, UnattendedView } from "@/shared/support";

declare global {
    interface Window {
        readonly polarisSupport: {
            state(): Promise<HelpView | null>;
            onChanged(listener: (view: HelpView) => void): void;
            offer(): void;
            sendCode(): void;
            enter(text: string): void;
            allow(mode: "view" | "control"): void;
            deny(): void;
            pause(paused: boolean): void;
            stop(): void;
            screenSettings(): void;
            unattended(): Promise<UnattendedView | null>;
            onUnattended(listener: (view: UnattendedView) => void): void;
            allowUnattended(): void;
            approveUnattended(): void;
            turnOffUnattended(): void;
        };
    }
}

const bridge = window.polarisSupport;
const code = byId<HTMLInputElement>("code");
const connect = byId<HTMLButtonElement>("connect");
let view: HelpView | null = null;

function ready(): void {
    connect.setAttribute("aria-disabled", String(!code.value.trim()));
}

function draw(next: HelpView): void {
    const before = view?.phase;
    const offered = view?.prefill;
    view = next;
    const { phase } = next;
    const name = next.helper?.name ?? "Your helper";
    byId("start").hidden = phase !== "idle" && phase !== "ended";
    byId("waiting").hidden = phase !== "starting" && phase !== "waiting";
    byId("asking").hidden = phase !== "asking";
    byId("running").hidden = phase !== "sharing" && phase !== "paused";
    byId("screen-blocked").hidden = !next.screenBlocked;
    say(byId("message"), next.message);
    // Single use: it is not left in the box for the next time.
    if (phase === "waiting" && before !== "waiting") code.value = "";
    if (next.prefill && (!code.value || next.prefill !== offered)) code.value = next.prefill;
    ready();

    byId("waiting-title").textContent = next.code ? "Read this code to your helper" : phase === "starting" ? "Connecting..." : "Waiting for your helper";
    const shown = byId("shown-code");
    shown.textContent = next.code ?? "";
    shown.hidden = !next.code;
    byId("send-code").hidden = !next.code || phase !== "waiting";
    byId("waiting-note").textContent = next.code
        ? `It works once and expires in ten minutes. Nothing is shared until you allow it${next.instance ? ` (${next.instance})` : ""}.`
        : "Nothing is shared until you allow it.";

    byId("helper-name").textContent = name;
    byId("helper-instance").textContent = next.instance ? `Signed in to ${next.instance}` : "";
    const picture = byId<HTMLImageElement>("picture");
    picture.hidden = !next.helper?.picture;
    if (next.helper?.picture) picture.src = next.helper.picture;
    const control = byId<HTMLInputElement>("mode-control");
    control.disabled = !next.controllable;
    // Every prompt starts on the safe choice.
    if (phase === "asking" && before !== "asking") byId<HTMLInputElement>("mode-view").checked = true;
    byId("mode-hint").textContent = next.controllable
        ? "Control lets them click and type as you. Choose it only if you trust them."
        : "Control is only available on Windows. They can only look.";
    // The safe button is the one the keyboard lands on.
    if (phase === "asking" && before !== "asking") byId("deny").focus();

    byId("running-title").textContent =
        phase === "paused" ? "Paused" : next.control ? `${name} is controlling your computer` : `${name} is viewing your screen`;
    byId("running-note").textContent =
        phase === "paused"
            ? "They see the last picture from before you paused."
            : next.control
              ? "They can see the screen and use your mouse and keyboard. Press Ctrl+Alt+End or Stop to end it."
              : "They can see everything on the screen, but cannot click or type.";
    byId("pause").textContent = phase === "paused" ? "Resume" : "Pause";
}

code.addEventListener("input", ready);
byId<HTMLFormElement>("join").addEventListener("submit", (event) => {
    event.preventDefault();
    const typed = code.value.trim();
    if (!typed) return;
    bridge.enter(typed);
});
byId("offer").addEventListener("click", () => bridge.offer());
byId("send-code").addEventListener("click", () => bridge.sendCode());
byId("cancel").addEventListener("click", () => bridge.stop());
byId("allow").addEventListener("click", () => bridge.allow(byId<HTMLInputElement>("mode-control").checked ? "control" : "view"));
byId("deny").addEventListener("click", () => bridge.deny());
byId("pause").addEventListener("click", () => bridge.pause(view?.phase !== "paused"));
byId("stop").addEventListener("click", () => bridge.stop());
byId("screen-settings").addEventListener("click", () => bridge.screenSettings());

function drawUnattended(next: UnattendedView): void {
    byId("unattended-off").hidden = next.phase !== "off";
    byId("unattended-pairing").hidden = next.phase !== "pairing";
    byId("unattended-on").hidden = next.phase !== "on";
    byId("unattended-key-block").hidden = next.phase === "off";
    byId("pairing-code").textContent = next.code ?? "";
    byId("access-key").textContent = next.accessKey ?? "";
    byId("unattended-owner").textContent = `On for ${next.owner ?? "you"}${next.instance ? ` (${next.instance})` : ""}. It works while this computer is signed in and unlocked.`;
    say(byId("unattended-message"), next.message);
}

byId("unattended-allow").addEventListener("click", () => bridge.allowUnattended());
byId("unattended-approve").addEventListener("click", () => bridge.approveUnattended());
byId("unattended-cancel").addEventListener("click", () => bridge.turnOffUnattended());
byId("unattended-turn-off").addEventListener("click", () => bridge.turnOffUnattended());
bridge.onUnattended(drawUnattended);
void bridge.unattended().then((state) => state && drawUnattended(state));

bridge.onChanged(draw);
void bridge.state().then((state) => state && draw(state));
