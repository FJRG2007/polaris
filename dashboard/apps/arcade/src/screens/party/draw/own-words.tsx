"use client";

/** The words the host adds to draw, in the lobby of a drawing game. */

import { useState } from "react";
import { X } from "lucide-react";
import { useArcadeT } from "../../i18n";
import { Button, Input } from "@polaris/ui";
import type { MatchProps } from "../match-view";
import { drawWordSchema } from "../../../lib/party/schema";
import { MAX_CUSTOM_WORDS } from "../../../lib/party/draw/options";

export function OwnWords({ view, send }: Pick<MatchProps, "view" | "send">) {
    const t = useArcadeT();
    const [typed, setTyped] = useState("");
    const [invalid, setInvalid] = useState(false);
    const draw = view.draw!;
    if (!draw.own)
        return draw.ownCount ? (
            <p className="text-sm text-muted-foreground">
                {t("party.drawing.ownCount", { count: draw.ownCount })}
            </p>
        ) : null;
    const words = draw.own;
    const add = (event: React.FormEvent) => {
        event.preventDefault();
        const entries = typed.split(",").filter((each) => each.trim());
        const parsed = entries.map((each) => drawWordSchema.safeParse(each));
        const good = parsed.flatMap((each) => (each.success ? [each.data] : []));
        setInvalid(good.length < entries.length);
        setTyped(entries.filter((_, index) => !parsed[index]!.success).join(","));
        if (good.length)
            void send({
                type: "words",
                words: [...new Set([...words, ...good])].slice(0, MAX_CUSTOM_WORDS)
            });
    };
    return (
        <div className="flex w-full min-w-0 max-w-md flex-col items-center gap-2">
            <form onSubmit={add} className="flex w-full min-w-0 items-center gap-2">
                <Input
                    className="min-w-0 flex-1"
                    value={typed}
                    maxLength={300}
                    onChange={(event) => setTyped(event.target.value)}
                    aria-label={t("party.drawing.ownLabel")}
                    placeholder={t("party.drawing.ownLabel")}
                />
                <Button type="submit" variant="outline" aria-disabled={!typed.trim()}>
                    {t("party.drawing.ownAdd")}
                </Button>
            </form>
            <p role="alert" className="text-sm text-danger">
                {invalid && t("party.drawing.ownInvalid")}
            </p>
            <ul className="flex max-h-32 max-w-full flex-wrap justify-center gap-1 overflow-y-auto">
                {words.map((word) => (
                    <li key={word} className="min-w-0 max-w-full">
                        <Button
                            variant="outline"
                            size="sm"
                            className="max-w-full"
                            aria-label={t("party.remove", { name: word })}
                            onClick={() =>
                                void send({
                                    type: "words",
                                    words: words.filter((each) => each !== word)
                                })
                            }
                        >
                            <span className="truncate" title={word}>{word}</span>
                            <X className="h-3 w-3 shrink-0" aria-hidden />
                        </Button>
                    </li>
                ))}
            </ul>
        </div>
    );
}
