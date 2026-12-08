"use client";

/**
 * Kitchen notes for one item of the round not sent yet, in a panel beside the
 * check (the whole screen on a phone): the note typed or tapped from the
 * common ones, the course it goes out with, and "send later", which keeps it
 * on the check until its course is fired by hand. The kitchen ticket and the
 * kitchen screen group by the course and print the note.
 */

import { TOUCH } from "./touch";
import { useState } from "react";
import { useHospitalityT } from "./i18n";
import { Check, Clock } from "lucide-react";
import { COURSE_KEYS } from "../model/courses";
import { QUICK_NOTES, hasQuickNote, toggleQuickNote } from "../model/quick-notes";
import { Button, Dialog, DialogDescription, DialogHeader, DialogTitle, SheetContent, Textarea, cn } from "@polaris/ui";

export interface KitchenNotes {
    readonly note: string;
    readonly course: number;
    readonly held: boolean;
}

/** The line note's cap: the same one the server keeps (model/order-schemas). */
const NOTE_MAX = 200;

export function KitchenNotesSheet(props: {
    name: string;
    initial: KitchenNotes;
    /** A set menu: its dishes keep the courses the menu gives them, so only the note is asked. */
    setMenu?: boolean;
    onClose: () => void;
    onSave: (notes: KitchenNotes) => void;
}) {
    const t = useHospitalityT();
    const [note, setNote] = useState(props.initial.note);
    const [course, setCourse] = useState(props.initial.course);
    const [held, setHeld] = useState(props.initial.held);
    const save = () => props.onSave({ note: note.trim().slice(0, NOTE_MAX), course, held: props.setMenu ? false : held });
    return (
        <Dialog open onOpenChange={(open) => !open && props.onClose()}>
            <SheetContent className="gap-4 p-4 sm:p-4 sm:w-[26rem]">
                <DialogHeader className="min-w-0 pe-8">
                    <DialogTitle className="truncate" title={props.name}>{t("kitchenNotes.title", { name: props.name })}</DialogTitle>
                    <DialogDescription>{t("kitchenNotes.hint")}</DialogDescription>
                </DialogHeader>
                <div className="-mx-1 flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-1 pb-1">
                    <Textarea
                        value={note}
                        maxLength={NOTE_MAX}
                        rows={3}
                        onChange={(e) => setNote(e.target.value)}
                        placeholder={t("order.note")}
                        aria-label={t("order.note")}
                        className="min-h-20 resize-none"
                    />
                    <div className="flex min-w-0 flex-wrap gap-1.5" role="group" aria-label={t("order.quickNotes")}>
                        {QUICK_NOTES.map((key) => {
                            const text = t(`order.quickNote.${key}`);
                            const on = hasQuickNote(note, text);
                            return (
                                <Button key={key} className={TOUCH} size="sm" variant={on ? "primary" : "outline"} aria-pressed={on} onClick={() => setNote((current) => toggleQuickNote(current, text))}>
                                    {text}
                                </Button>
                            );
                        })}
                    </div>
                    {props.setMenu ? null : (
                        <>
                            <fieldset className="flex min-w-0 flex-col gap-2">
                                <legend className="mb-2 text-sm font-medium">{t("order.course")}</legend>
                                <div className="grid grid-cols-2 gap-2 min-[380px]:grid-cols-4" role="radiogroup" aria-label={t("order.course")}>
                                    {COURSE_KEYS.map((key) => {
                                        const value = Number(key);
                                        const on = course === value;
                                        return (
                                            <Button
                                                key={key}
                                                role="radio"
                                                aria-checked={on}
                                                variant="outline"
                                                className={cn("min-w-0", TOUCH, on && "border-foreground bg-foreground text-background hover:border-foreground hover:bg-foreground/90")}
                                                onClick={() => setCourse(value)}
                                            >
                                                <span className="truncate">{t(`order.courses.${key}`)}</span>
                                            </Button>
                                        );
                                    })}
                                </div>
                            </fieldset>
                            <Button
                                variant="outline"
                                aria-pressed={held}
                                className={cn("h-auto min-w-0 justify-start gap-3 py-2 text-start", TOUCH, held && "border-foreground bg-foreground text-background hover:border-foreground hover:bg-foreground/90")}
                                onClick={() => setHeld(!held)}
                            >
                                <Clock className="shrink-0" aria-hidden />
                                <span className="flex min-w-0 flex-col">
                                    <span className="font-medium">{t("kitchenNotes.hold")}</span>
                                    <span className={cn("whitespace-normal text-xs", held ? "text-background" : "text-muted-foreground")}>{t("kitchenNotes.holdHint")}</span>
                                </span>
                            </Button>
                        </>
                    )}
                </div>
                <Button className={cn("shrink-0", TOUCH)} data-primary-action onClick={save}>
                    <Check aria-hidden /> {t("kitchenNotes.done")}
                </Button>
            </SheetContent>
        </Dialog>
    );
}
