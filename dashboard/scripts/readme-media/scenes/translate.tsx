/** Translate: text between languages on this Polaris, with what was translated before. */

import { Chrome } from "../runtime/chrome";
import { ago, id } from "../fixtures/people";
import { defineScene, type SceneContext } from "../runtime/scene";
import type { HistoryEntry } from "../../../apps/translate/src/lib/history";
import { TranslateScreen } from "../../../apps/translate/src/screens/translate-screen";

function history(ctx: SceneContext): HistoryEntry[] {
    const entry = (
        n: number,
        sourceText: string,
        targetText: string,
        fromLang: string,
        toLang: string,
        minutesAgo: number
    ): HistoryEntry => ({
        id: id("translation", n),
        sourceText,
        targetText,
        fromLang,
        toLang,
        engine: "libretranslate",
        createdAt: ago(ctx.now, minutesAgo)
    });
    return [
        entry(1, "The order ships on Monday.", "El pedido sale el lunes.", "en", "es", 8),
        entry(2, "Merci pour votre réponse rapide.", "Thank you for your quick reply.", "fr", "en", 50),
        entry(3, "Wo ist der nächste Bahnhof?", "Where is the nearest train station?", "de", "en", 60 * 5),
        entry(4, "La reunión pasa al jueves.", "The meeting moves to Thursday.", "es", "en", 60 * 26)
    ];
}

export const translate = defineScene({
    id: "translate",
    app: "translate",
    path: "/translate",
    actions: (ctx) => ({
        historyAction: () => ({ ok: true, entries: history(ctx) }),
        glossariesAction: () => ({ ok: true, glossaries: [], keep: [] })
    }),
    api: () => ({
        // The engines this Polaris offers: its own translation server.
        "GET /api/translate": () => ({
            engines: ["libretranslate"],
            browser: false,
            local: false,
            defaultTarget: "en",
            order: ["libretranslate"],
            charLimit: 5000,
            reads: { images: true, audio: true }
        })
    }),
    // The page `/translate` draws: the app's own screen.
    render: () => (
        <Chrome>
            <TranslateScreen manager />
        </Chrome>
    )
});
