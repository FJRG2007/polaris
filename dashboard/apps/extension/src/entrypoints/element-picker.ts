/**
 * "Point at it" in the side panel: injected into the tab in front, on a site
 * the person allowed. The picking itself is the picker of Polaris's previews;
 * this hands what it reports to the panel and starts it.
 */

import install from "virtual:element-picker";
import { PICKER_CHANNEL } from "../../../web/src/lib/agents/preview-picker";

const MARK = "__polarisPickerRelay";

export default defineUnlistedScript({
    main() {
        const scope = globalThis as unknown as Record<string, boolean | undefined>;
        if (window.top !== window) return;
        if (!scope[MARK]) {
            scope[MARK] = true;
            install();
            window.addEventListener("message", (event) => {
                const data = event.data as { type?: unknown; action?: unknown } | null;
                if (event.source !== window || data?.type !== PICKER_CHANNEL) return;
                if (data.action !== "picked" && data.action !== "stopped") return;
                void browser.runtime
                    .sendMessage({ kind: "polarPicked", data })
                    .catch(() => undefined);
            });
        }
        window.postMessage({ type: PICKER_CHANNEL, action: "start" }, location.origin);
    }
});
