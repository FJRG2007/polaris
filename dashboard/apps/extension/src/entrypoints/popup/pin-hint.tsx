import { useWords } from "./words";
import type { WordKey } from "@/lib/words";
import { useEffect, useState } from "react";
import { chromiumBrowser } from "@/lib/browser-name";
import {
    followPinned,
    pinStepsFor,
    readPinned,
    showPinHint,
    type PinSteps,
    type ToolbarActionApi
} from "@/lib/toolbar-pin";

/** Closed for good on this browser: somebody who chose not to pin is not asked
 *  again every time the popup opens. */
const DISMISSED_KEY = "pinHintDismissed";

async function readDismissed(): Promise<boolean> {
    const stored = await browser.storage.local.get(DISMISSED_KEY);
    return stored[DISMISSED_KEY] === true;
}

const STEP_WORDS: Record<PinSteps, WordKey> = {
    chromium: "popup.pin.stepsChromium",
    edge: "popup.pin.stepsEdge",
    firefox: "popup.pin.stepsFirefox"
};

/** The toolbar API of this build: `action` on manifest v3, `browserAction` on v2. */
function toolbarApi(): ToolbarActionApi | undefined {
    const api = browser as unknown as { action?: ToolbarActionApi; browserAction?: ToolbarActionApi };
    return api.action ?? api.browserAction;
}

function stepsHere(): PinSteps {
    const brands =
        (navigator as { userAgentData?: { brands?: { brand: string }[] } }).userAgentData?.brands ?? [];
    return pinStepsFor(import.meta.env.BROWSER, chromiumBrowser(brands, navigator.userAgent));
}

/** How to pin Polaris, shown while it is not on the toolbar (`lib/toolbar-pin.ts`). */
export function PinHint(): React.JSX.Element | null {
    const [pinned, setPinned] = useState<boolean | null>(null);
    const [dismissed, setDismissed] = useState(true);

    useEffect(() => {
        const api = toolbarApi();
        let live = true;
        void Promise.all([readPinned(api), readDismissed().catch(() => false)]).then(
            ([now, closed]) => {
                if (!live) return;
                setPinned(now);
                setDismissed(closed);
            }
        );
        const stop = followPinned(api, setPinned, (read) => {
            window.addEventListener("focus", read);
            return () => window.removeEventListener("focus", read);
        });
        return () => {
            live = false;
            stop();
        };
    }, []);

    return (
        <PinHintCard
            shown={showPinHint(pinned, dismissed)}
            steps={stepsHere()}
            onDismiss={() => {
                setDismissed(true);
                void browser.storage.local.set({ [DISMISSED_KEY]: true }).catch(() => undefined);
            }}
        />
    );
}

/** The card itself, drawn from what it is handed so a test can draw it. */
export function PinHintCard({
    shown,
    steps,
    onDismiss
}: {
    shown: boolean;
    steps: PinSteps;
    onDismiss: () => void;
}): React.JSX.Element | null {
    const t = useWords();
    if (!shown) return null;
    return (
        <div className="notice small notice-update pin-hint" role="status">
            <div className="notice-body">
                <p className="pin-hint-title">{t("popup.pin.title")}</p>
                <p>{t(STEP_WORDS[steps])}</p>
            </div>
            <button
                className="ghost notice-dismiss"
                aria-label={t("popup.pin.dismiss")}
                title={t("popup.pin.dismiss")}
                onClick={onDismiss}
            >
                {"×"}
            </button>
        </div>
    );
}
