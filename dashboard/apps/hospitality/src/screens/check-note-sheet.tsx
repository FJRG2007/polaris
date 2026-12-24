"use client";

/**
 * A note on the whole check, in a panel beside it (the whole screen on a
 * phone): the text, and who it is for - the kitchen, the bar, or both. It is
 * printed on the next tickets of the stations it is for and shown on their
 * kitchen screen (model/check-note). Emptied, it is taken off.
 */

import { TOUCH } from "./touch";
import { useState } from "react";
import { useHospitalityT } from "./i18n";
import { Check, Trash2 } from "lucide-react";
import { NOTE_TARGETS, type NoteTarget } from "../model/check-note";
import { Button, Dialog, DialogDescription, DialogHeader, DialogTitle, SheetContent, Textarea, cn } from "@polaris/ui";

export interface CheckNote {
    readonly note: string;
    readonly target: NoteTarget;
}

/** The same cap the server keeps (model/order-schemas `orderNoteInput`). */
const NOTE_MAX = 200;

export function CheckNoteSheet(props: { initial: CheckNote; onClose: () => void; onSave: (note: CheckNote) => void }) {
    const t = useHospitalityT();
    const [note, setNote] = useState(props.initial.note);
    const [target, setTarget] = useState<NoteTarget>(props.initial.target);
    const save = (text: string) => {
        const trimmed = text.trim().slice(0, NOTE_MAX);
        props.onSave({ note: trimmed, target: trimmed ? target : "all" });
    };
    return (
        <Dialog open onOpenChange={(open) => !open && props.onClose()}>
            <SheetContent className="gap-4 p-4 sm:p-4 sm:w-[26rem]">
                <DialogHeader className="min-w-0 pe-8">
                    <DialogTitle>{t("checkNote.title")}</DialogTitle>
                    <DialogDescription>{t("checkNote.hint")}</DialogDescription>
                </DialogHeader>
                <div className="-mx-1 flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-1 pb-1">
                    <Textarea
                        value={note}
                        maxLength={NOTE_MAX}
                        rows={3}
                        onChange={(e) => setNote(e.target.value)}
                        placeholder={t("checkNote.placeholder")}
                        aria-label={t("checkNote.label")}
                        className="min-h-20 resize-none"
                    />
                    <fieldset className="flex min-w-0 flex-col gap-2">
                        <legend className="mb-2 text-sm font-medium">{t("checkNote.for")}</legend>
                        <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label={t("checkNote.for")}>
                            {NOTE_TARGETS.map((key) => {
                                const on = target === key;
                                return (
                                    <Button
                                        key={key}
                                        role="radio"
                                        aria-checked={on}
                                        variant="outline"
                                        className={cn("min-w-0", TOUCH, on && "border-foreground bg-foreground text-background hover:border-foreground hover:bg-foreground/90")}
                                        onClick={() => setTarget(key)}
                                    >
                                        <span className="truncate">{t(`checkNote.targets.${key}`)}</span>
                                    </Button>
                                );
                            })}
                        </div>
                    </fieldset>
                </div>
                <div className="flex min-w-0 shrink-0 flex-wrap gap-2">
                    {props.initial.note ? (
                        <Button variant="outline" className={cn("flex-[1_1_8rem]", TOUCH)} onClick={() => save("")}>
                            <Trash2 aria-hidden /> {t("checkNote.clear")}
                        </Button>
                    ) : null}
                    <Button className={cn("flex-[1_1_8rem]", TOUCH)} data-primary-action onClick={() => save(note)}>
                        <Check aria-hidden /> {t("checkNote.done")}
                    </Button>
                </div>
            </SheetContent>
        </Dialog>
    );
}
