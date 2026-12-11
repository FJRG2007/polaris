import "./style.css";
import { installIpAccessFetch } from "@/lib/access-link";

// Before anything asks a server: an address reached by an access link gets its credential.
void installIpAccessFetch();
import { App } from "./app";
import { WordsProvider } from "./words";
import { createRoot } from "react-dom/client";
import { listenForTitles } from "@polaris/ui/title-tooltips";
import { ACCOUNT_LOCALE, currentLocale } from "@/lib/locale-store";

// Polaris's own tooltip for every title, never the browser's box (styled in popup/style.css).
listenForTitles(document, { className: "polaris-tooltip" });

// The language first, so the popup opens in it rather than switching under
// somebody's eyes: a storage read, a few milliseconds.
const root = document.getElementById("root");
if (root) {
    void currentLocale().then((locale) =>
        createRoot(root).render(
            <WordsProvider initial={locale} follow={(onChange) => ACCOUNT_LOCALE.watch(onChange)}>
                <App />
            </WordsProvider>
        )
    );
}
