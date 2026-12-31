"use client";

/** The names of those taking turns at a quiz on one device. */

import { useState } from "react";
import { Plus } from "lucide-react";
import { useArcadeT } from "../i18n";
import { Button, Input } from "@polaris/ui";
import { MAX_LOCAL_PLAYERS, nicknameSchema, normalizeNickname } from "../../lib/party/schema";

export function LocalPlayers({
    onStart,
    onCancel,
    needed = 1
}: {
    /** The fewest that may start. */
    needed?: number;
    onStart: (names: string[]) => void;
    onCancel: () => void;
}) {
    const t = useArcadeT();
    // Names start filled in, so a gamepad can start without typing
    const numbered = (number: number) => t("party.playerNumber", { number });
    const [names, setNames] = useState(() =>
        Array.from({ length: Math.max(2, needed) }, (_, index) => numbered(index + 1))
    );
    const clean = names.map(normalizeNickname);
    const unique = new Set(clean.map((name) => name.toLocaleLowerCase())).size === clean.length;
    const valid = unique && names.length >= needed && names.every((name) => nicknameSchema.safeParse(name).success);
    return (
        <form
            className="flex w-full max-w-sm flex-col gap-3"
            onSubmit={(event) => {
                event.preventDefault();
                if (valid) onStart(clean);
            }}
        >
            <h2 className="font-semibold">{t("party.localPlayers")}</h2>
            {names.map((name, index) => (
                <Input
                    key={index}
                    value={name}
                    maxLength={20}
                    aria-label={`${t("party.playerName")} ${index + 1}`}
                    onChange={(event) =>
                        setNames(names.map((each, i) => (i === index ? event.target.value : each)))
                    }
                />
            ))}
            {names.length < MAX_LOCAL_PLAYERS && (
                <Button
                    type="button"
                    variant="outline"
                    onClick={() => setNames([...names, numbered(names.length + 1)])}
                >
                    <Plus className="h-4 w-4" aria-hidden />
                    {t("party.addPlayer")}
                </Button>
            )}
            <p role="alert" className="text-sm text-danger">
                {!unique && t("party.nameTaken")}
            </p>
            <div className="flex flex-wrap gap-2">
                <Button type="submit" disabled={!valid}>
                    {t("party.start")}
                </Button>
                <Button type="button" variant="ghost" data-back onClick={onCancel}>
                    {t("party.cancel")}
                </Button>
            </div>
        </form>
    );
}
