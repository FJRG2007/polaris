"use client";

/**
 * "Rewind" on a message of a Code session: what happens to the files is the
 * person's choice. Polaris's own agent can also rewind its conversation; any
 * other agent only has its files put back, and the dialog says it still
 * remembers what was said.
 */

import { useCallback, useState } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { Button, Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@polaris/ui";

/** `conversation` keeps the files, `code` keeps the conversation. */
export type RewindChoice = "conversation" | "both" | "code";

const CONVERSATION_CHOICES: readonly RewindChoice[] = ["conversation", "both", "code"];

export function useRewindDialog() {
    const t = useTranslations("polar");
    const tc = useTranslations("common");
    const [asked, setAsked] = useState<{
        conversation: boolean;
        answer: (choice: RewindChoice | null) => void;
    } | null>(null);

    /** `conversation`: whether the agent's own conversation can be rewound. */
    const ask = useCallback(
        (conversation: boolean) =>
            new Promise<RewindChoice | null>((resolve) => {
                setAsked({ conversation, answer: resolve });
            }),
        []
    );
    const settle = (choice: RewindChoice | null) => {
        asked?.answer(choice);
        setAsked(null);
    };
    const choices: readonly RewindChoice[] = asked?.conversation ? CONVERSATION_CHOICES : ["code"];

    const element = (
        <Dialog open={asked !== null} onOpenChange={(open) => !open && settle(null)}>
            <DialogContent className="max-w-sm">
                <DialogHeader>
                    <DialogTitle>{t("code.rewind.title")}</DialogTitle>
                    <DialogDescription>
                        {t(asked?.conversation ? "code.rewind.choose" : "code.rewind.remembers")}
                    </DialogDescription>
                </DialogHeader>
                <div className="flex flex-col gap-2">
                    {choices.map((choice) => (
                        <Button
                            key={choice}
                            variant="outline"
                            className="h-auto justify-start whitespace-normal py-2 text-start"
                            onClick={() => settle(choice)}
                        >
                            {t(`code.rewind.choice.${choice}`)}
                        </Button>
                    ))}
                    <Button variant="ghost" onClick={() => settle(null)}>
                        {tc("actions.cancel")}
                    </Button>
                </div>
            </DialogContent>
        </Dialog>
    );
    return [ask, element] as const;
}
