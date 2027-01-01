"use client";

/** The round so far, closed until asked for. */

import { useState } from "react";
import { useArcadeT } from "../i18n";
import { Button } from "@polaris/ui";
import { History } from "lucide-react";
import { useStickToEnd } from "./use-stick-to-end";
import type { MatchView } from "../../lib/party/engine";

export function HistoryPanel({ view }: { view: MatchView }) {
    const t = useArcadeT();
    const [open, setOpen] = useState(false);
    const list = useStickToEnd<HTMLOListElement>(true, (view.history.at(-1)?.n ?? 0) + Number(open));
    return (
        <div className="flex w-full min-w-0 max-w-xl shrink-0 flex-col items-center gap-1 self-center">
            <Button variant="ghost" size="sm" aria-expanded={open} onClick={() => setOpen(!open)}>
                <History className="h-4 w-4" aria-hidden />
                {t("party.history.title")}
            </Button>
            {open && (
                <ol
                    ref={list}
                    aria-label={t("party.history.title")}
                    className="max-h-40 w-full overflow-y-auto text-sm"
                >
                    {view.history.map((entry) => (
                        <li key={entry.n} className="break-words px-2">
                            {t(`party.history.${entry.key}` as never, {
                                ...entry.values,
                                name: view.players[entry.seat]?.name ?? ""
                            })}
                        </li>
                    ))}
                </ol>
            )}
        </div>
    );
}
