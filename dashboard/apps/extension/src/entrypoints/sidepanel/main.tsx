import "./panel.css";
import "../popup/style.css";
import { Panel } from "./panel";
import { createRoot } from "react-dom/client";
import { listenForTitles } from "@polaris/ui/title-tooltips";
import { WordsProvider } from "../popup/words";
import { ACCOUNT_LOCALE, currentLocale } from "@/lib/locale-store";

// Polaris's own tooltip for every title, never the browser's box (styled in popup/style.css).
listenForTitles(document, { className: "polaris-tooltip" });

// The same language and colors as the popup: the panel is the popup's frame
// around Polaris's own Polar.
const root = document.getElementById("root");
if (root) {
    void currentLocale().then((locale) =>
        createRoot(root).render(
            <WordsProvider initial={locale} follow={(onChange) => ACCOUNT_LOCALE.watch(onChange)}>
                <Panel />
            </WordsProvider>
        )
    );
}
