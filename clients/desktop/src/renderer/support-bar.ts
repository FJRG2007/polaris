/** The indicator over every display while somebody is viewing: who, Pause and Stop. */

import { byId } from "./dom";
import type { HelpView } from "@/shared/support";

let paused = false;

function draw(view: HelpView): void {
    paused = view.phase === "paused";
    const name = view.helper?.name ?? "Someone";
    const who = byId("who");
    who.textContent = paused ? `Paused - ${name}` : view.control ? `${name} is controlling` : `${name} is viewing`;
    byId("pause").textContent = paused ? "Resume" : "Pause";
}

byId("pause").addEventListener("click", () => window.polarisSupport.pause(!paused));
byId("stop").addEventListener("click", () => window.polarisSupport.stop());
window.polarisSupport.onChanged(draw);
void window.polarisSupport.state().then((state) => state && draw(state));
