"use client";

/**
 * The dialogs the order panel opens: a product's options and the kitchen note
 * of a line, and moving a table - all of it, which joins the order already on
 * the table it goes to, or only some items (splitting the table).
 */

import { randomUuid } from "@polaris/core/random-uuid";
import { TOUCH, TOUCH_TALL } from "./touch";
import { useRef, useState } from "react";
import { useHospitalityT, unwrap } from "./i18n";
import type { ProductView } from "../lib/catalog";
import type { OrderView, RoomView } from "../lib/orders";
import { ArrowRightLeft, Check, Delete, Minus, Plus } from "lucide-react";
import { centsOf, digitsOf, pressKey } from "../model/open-price";
import {
    OTHER_TEXT_MAX,
    chooseModifiers,
    countOf,
    openGroups,
    optionPrice,
    otherText,
    stepModifier,
    toggleModifier,
    type ChoiceContext,
    type ModifierChoiceGroup
} from "../model/modifiers";
import { QUICK_NOTES, hasQuickNote, toggleQuickNote } from "../model/quick-notes";
import { moveOrderAction, splitOrderAction } from "../actions/orders";
import { previewMoveAction } from "../actions/pricing";
import type { MovePreview } from "../lib/pricing";
import {
    Button,
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    Input,
    cn,
    useToast
} from "@polaris/ui";

/**
 * A product's options and the note: Add stays off until every required group
 * is chosen. A group that opens after an option shows once it is chosen; an
 * option that can be chosen again has - and +; a sold-out one cannot be
 * tapped. `groups` and `context` are the till's (screens/extras-till): the
 * product's own and shared groups, priced where the check is. An "Other"
 * option, once chosen, asks for its words underneath, and Add waits for them.
 */
export function LineDialog(props: {
    product: ProductView;
    groups?: readonly ModifierChoiceGroup[];
    context?: ChoiceContext;
    modifierIds: string[];
    /** The words typed before for "Other" options, by option id. */
    modifierTexts?: Readonly<Record<string, string>>;
    note: string;
    money: (cents: number) => string;
    onClose: () => void;
    onConfirm: (modifierIds: string[], note: string, modifierTexts: Record<string, string>) => void;
}) {
    const t = useHospitalityT();
    const [ids, setIds] = useState(props.modifierIds);
    const [texts, setTexts] = useState<Record<string, string>>(() => ({ ...props.modifierTexts }));
    const [note, setNote] = useState(props.note);
    const groups = props.groups ?? props.product.modifiers;
    const context = props.context;
    const choice = chooseModifiers(groups, ids, context, texts);
    // Only the words of an "Other" still chosen travel with the line.
    const chosenTexts = () => {
        const out: Record<string, string> = {};
        for (const group of groups)
            for (const option of group.options)
                if (option.other && ids.includes(option.id) && otherText(texts[option.id]))
                    out[option.id] = otherText(texts[option.id]);
        return out;
    };
    const open = openGroups(groups, ids);
    return (
        <Dialog open onOpenChange={(open) => !open && props.onClose()}>
            {/* A phone gives the options the whole screen, the step between the product and the order on a handheld. */}
            <DialogContent phone="full" className="flex flex-col overflow-hidden sm:max-w-lg">
                <DialogHeader>
                    <DialogTitle className="truncate" title={props.product.name}>
                        {props.product.name}
                    </DialogTitle>
                </DialogHeader>
                <div className="-mx-1 flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain px-1 pb-1">
                    {open.map((group) => {
                        const count = ids.filter((id) =>
                            group.options.some((o) => o.id === id)
                        ).length;
                        const free = Math.max(0, (group.free ?? 0) - count);
                        return (
                            <fieldset key={group.id} className="flex min-w-0 flex-col gap-2">
                                <legend className="flex w-full min-w-0 items-baseline gap-2">
                                    <span
                                        className="min-w-0 truncate font-medium"
                                        title={group.name}
                                    >
                                        {group.name}
                                    </span>
                                    <span
                                        className={cn(
                                            "shrink-0 text-xs",
                                            count < group.min
                                                ? "text-amber-700 dark:text-amber-400"
                                                : "text-muted-foreground"
                                        )}
                                    >
                                        {group.min > 0
                                            ? t("order.pick", { count: group.min })
                                            : t("order.upTo", { count: group.max })}
                                    </span>
                                    {free > 0 ? (
                                        <span className="shrink-0 text-xs text-muted-foreground">
                                            {t("extras.freeLeft", { count: free })}
                                        </span>
                                    ) : null}
                                </legend>
                                <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                                    {group.options.map((option) => {
                                        const times = countOf(ids, option.id);
                                        const on = times > 0;
                                        const gone = context?.soldOut?.has(option.id) === true;
                                        const price = optionPrice(option, context);
                                        const label = option.remove
                                            ? t("extras.without", { name: option.name })
                                            : option.name;
                                        return (
                                            <div
                                                key={option.id}
                                                className="flex min-w-0 flex-col gap-1"
                                            >
                                                <Button
                                                    variant={on ? "primary" : "outline"}
                                                    aria-pressed={on}
                                                    aria-disabled={gone && !on}
                                                    className={cn(
                                                        `h-auto min-w-0 flex-col items-start py-1.5 ${TOUCH}`,
                                                        gone && !on && "opacity-50"
                                                    )}
                                                    onClick={() =>
                                                        setIds(
                                                            toggleModifier(
                                                                groups,
                                                                ids,
                                                                option.id,
                                                                context
                                                            )
                                                        )
                                                    }
                                                >
                                                    <span
                                                        className="w-full truncate text-start"
                                                        title={label}
                                                    >
                                                        {times > 1 ? `${times}x ${label}` : label}
                                                    </span>
                                                    {gone ? (
                                                        <span className="text-xs">
                                                            {t("extras.soldOut")}
                                                        </span>
                                                    ) : price !== 0 ? (
                                                        <span className="text-xs tabular-nums">
                                                            {price > 0 ? "+" : ""}
                                                            {props.money(price)}
                                                        </span>
                                                    ) : null}
                                                </Button>
                                                {group.repeat && on ? (
                                                    <div className="flex items-center justify-between gap-1">
                                                        <Button
                                                            variant="ghost"
                                                            size="icon"
                                                            className={TOUCH}
                                                            aria-label={t("order.less")}
                                                            onClick={() =>
                                                                setIds(
                                                                    stepModifier(
                                                                        groups,
                                                                        ids,
                                                                        option.id,
                                                                        -1,
                                                                        context
                                                                    )
                                                                )
                                                            }
                                                        >
                                                            <Minus aria-hidden />
                                                        </Button>
                                                        <output className="text-sm font-semibold tabular-nums">
                                                            {times}
                                                        </output>
                                                        <Button
                                                            variant="ghost"
                                                            size="icon"
                                                            className={TOUCH}
                                                            aria-label={t("order.more")}
                                                            disabled={count >= group.max}
                                                            onClick={() =>
                                                                setIds(
                                                                    stepModifier(
                                                                        groups,
                                                                        ids,
                                                                        option.id,
                                                                        1,
                                                                        context
                                                                    )
                                                                )
                                                            }
                                                        >
                                                            <Plus aria-hidden />
                                                        </Button>
                                                    </div>
                                                ) : null}
                                                {option.other && on ? (
                                                    <Input
                                                        value={texts[option.id] ?? ""}
                                                        maxLength={OTHER_TEXT_MAX}
                                                        autoFocus={!texts[option.id]}
                                                        onChange={(e) =>
                                                            setTexts((current) => ({
                                                                ...current,
                                                                [option.id]: e.target.value
                                                            }))
                                                        }
                                                        placeholder={t("extras.otherAsk")}
                                                        aria-label={t("extras.otherText", {
                                                            name: option.name
                                                        })}
                                                        aria-invalid={
                                                            !choice.ok &&
                                                            choice.missingText === option.id
                                                                ? true
                                                                : undefined
                                                        }
                                                    />
                                                ) : null}
                                            </div>
                                        );
                                    })}
                                </div>
                                {!choice.ok &&
                                choice.missingText &&
                                group.options.some((o) => o.id === choice.missingText) ? (
                                    <p className="text-xs text-amber-700 dark:text-amber-400">
                                        {t("extras.otherMissing")}
                                    </p>
                                ) : null}
                            </fieldset>
                        );
                    })}
                    <Input
                        value={note}
                        maxLength={200}
                        onChange={(e) => setNote(e.target.value)}
                        placeholder={t("order.note")}
                        aria-label={t("order.note")}
                    />
                    <div
                        className="flex min-w-0 flex-wrap gap-1.5"
                        role="group"
                        aria-label={t("order.quickNotes")}
                    >
                        {QUICK_NOTES.map((key) => {
                            const text = t(`order.quickNote.${key}`);
                            const on = hasQuickNote(note, text);
                            return (
                                <Button
                                    key={key}
                                    className={TOUCH}
                                    size="sm"
                                    variant={on ? "primary" : "outline"}
                                    aria-pressed={on}
                                    onClick={() =>
                                        setNote((current) => toggleQuickNote(current, text))
                                    }
                                >
                                    {text}
                                </Button>
                            );
                        })}
                    </div>
                </div>
                <Button
                    className={`mt-4 shrink-0 ${TOUCH}`}
                    data-primary-action
                    disabled={!choice.ok}
                    onClick={() => choice.ok && props.onConfirm(ids, note.trim(), chosenTexts())}
                >
                    <Check aria-hidden /> {t("order.add")}
                </Button>
            </DialogContent>
        </Dialog>
    );
}

/**
 * The amount of a product priced at sale ("Varios"), on a keypad big enough
 * for a wet hand; a keyboard types into it too (digits, Backspace, Enter).
 * Add stays off until there is an amount.
 */
export function OpenPriceDialog(props: {
    product: ProductView;
    /** The amount typed before, when it is being changed. */
    price?: number;
    money: (cents: number) => string;
    onClose: () => void;
    onConfirm: (cents: number) => void;
}) {
    const t = useHospitalityT();
    const [digits, setDigits] = useState(() => digitsOf(props.price));
    const cents = centsOf(digits);
    const press = (key: string) => setDigits((d) => pressKey(d, key));
    const confirm = () => cents > 0 && props.onConfirm(cents);
    return (
        <Dialog open onOpenChange={(open) => !open && props.onClose()}>
            <DialogContent
                className="flex flex-col sm:max-w-sm"
                onKeyDown={(event) => {
                    if (/^\d$/.test(event.key)) press(event.key);
                    else if (event.key === "Backspace") press("back");
                    else if (event.key === "Enter") confirm();
                    else return;
                    event.preventDefault();
                }}
            >
                <DialogHeader>
                    <DialogTitle className="truncate" title={props.product.name}>
                        {props.product.name}
                    </DialogTitle>
                </DialogHeader>
                <p className="text-sm text-muted-foreground">{t("order.openPriceAsk")}</p>
                <output
                    className="block rounded-md border bg-muted/40 px-3 py-2 text-end text-3xl font-semibold tabular-nums"
                    aria-live="polite"
                    aria-label={t("order.openPriceAmount")}
                >
                    {props.money(cents)}
                </output>
                <div
                    className="mt-3 grid grid-cols-3 gap-2"
                    role="group"
                    aria-label={t("order.openPriceAsk")}
                >
                    {["1", "2", "3", "4", "5", "6", "7", "8", "9", "00", "0"].map((key) => (
                        <Button
                            key={key}
                            type="button"
                            variant="outline"
                            size="lg"
                            className={`text-xl ${TOUCH_TALL}`}
                            onClick={() => press(key)}
                        >
                            {key}
                        </Button>
                    ))}
                    <Button
                        type="button"
                        variant="ghost"
                        size="lg"
                        className={TOUCH_TALL}
                        aria-label={t("staff.erase")}
                        disabled={digits === ""}
                        onClick={() => press("back")}
                    >
                        <Delete aria-hidden />
                    </Button>
                </div>
                <Button
                    className={`mt-4 shrink-0 ${TOUCH}`}
                    data-primary-action
                    disabled={cents <= 0}
                    aria-disabled={cents <= 0}
                    onClick={confirm}
                >
                    <Check aria-hidden /> {t("order.add")}
                </Button>
            </DialogContent>
        </Dialog>
    );
}

/**
 * Moving a table. "All" moves the order (onto the order already open there, if
 * any); otherwise the quantities chosen go across and the rest stays.
 */
export function MoveDialog(props: {
    order: OrderView;
    fromTableId: string;
    rooms: RoomView[];
    busy: ReadonlySet<string>;
    onClose: () => void;
    onMoved: (tableId: string) => void;
    /** Formats cents in the venue's currency, for the price change of a move. */
    money?: (cents: number) => string;
}) {
    const t = useHospitalityT();
    const [review, setReview] = useState<MovePreview | null>(null);
    const toast = useToast();
    // A set menu's dishes go with it: only its own line is offered.
    const lines = props.order.lines.filter(
        (l) => l.status !== "void" && !l.setOf && !props.order.paidLineIds.includes(l.id)
    );
    const [target, setTarget] = useState<string | null>(null);
    const [whole, setWhole] = useState(true);
    const [take, setTake] = useState<Record<string, number>>({});
    const [pending, setPending] = useState(false);
    // Ids made once per dialog: a retried split finds its lines stored and moves nothing twice.
    const ids = useRef({ order: randomUuid(), lines: new Map<string, string>() });
    const lineId = (id: string) => {
        const known = ids.current.lines.get(id);
        if (known) return known;
        const made = randomUuid();
        ids.current.lines.set(id, made);
        return made;
    };
    const chosen = lines.flatMap((l) =>
        (take[l.id] ?? 0) > 0
            ? [{ lineId: l.id, quantity: take[l.id] ?? 0, newLineId: lineId(l.id) }]
            : []
    );
    const ready = target !== null && (whole || chosen.length > 0) && !pending;
    const targetName =
        props.rooms.flatMap((r) => r.tables).find((x) => x.id === target)?.name ?? "";

    const move = (confirmed = false) => {
        if (!ready || !target) return;
        setPending(true);
        // A whole move to an area with other prices shows the difference first (server-computed).
        const check =
            whole && !confirmed
                ? unwrap(
                      () => previewMoveAction({ orderId: props.order.id, tableId: target }),
                      t("errors.saveFailed")
                  ).then((a) => a.preview)
                : Promise.resolve(null);
        check
            .then((preview) => {
                if (preview && preview.changes.length > 0) {
                    setReview(preview);
                    setPending(false);
                    return;
                }
                send(confirmed);
            })
            .catch((caught: Error) => {
                toast.show({ title: t("errors.saveFailed"), body: caught.message });
                setPending(false);
            });
    };
    const send = (confirmed: boolean) => {
        if (!target) return;
        setPending(true);
        const work = whole
            ? unwrap(
                  () =>
                      moveOrderAction({
                          orderId: props.order.id,
                          tableId: target,
                          version: props.order.version,
                          confirmed
                      }),
                  t("errors.saveFailed")
              )
            : unwrap(
                  () =>
                      splitOrderAction({
                          orderId: props.order.id,
                          version: props.order.version,
                          tableId: target,
                          targetOrderId: ids.current.order,
                          lines: chosen
                      }),
                  t("errors.saveFailed")
              );
        work.then(() => {
            toast.show({ title: t("move.done", { table: targetName }) });
            props.onMoved(target);
        })
            .catch((caught: Error) =>
                toast.show({ title: t("errors.saveFailed"), body: caught.message })
            )
            .finally(() => setPending(false));
    };

    const money = props.money ?? ((cents: number) => (cents / 100).toFixed(2));
    if (review) {
        return (
            <Dialog open onOpenChange={(open) => !open && props.onClose()}>
                <DialogContent className="sm:max-w-lg">
                    <DialogHeader>
                        <DialogTitle>{t("move.repriceTitle")}</DialogTitle>
                    </DialogHeader>
                    <div className="flex max-h-[60dvh] min-w-0 flex-col gap-3 overflow-y-auto">
                        <p className="text-sm text-muted-foreground">{t("move.repriceBody")}</p>
                        <ul className="flex flex-col gap-1 text-sm">
                            {review.changes.map((c) => (
                                <li key={c.lineId} className="flex min-w-0 items-center gap-2">
                                    <span className="min-w-0 flex-1 truncate" title={c.name}>
                                        {c.quantity} x {c.name}
                                    </span>
                                    <span className="shrink-0 tabular-nums text-muted-foreground line-through">
                                        {money(c.before)}
                                    </span>
                                    <span className="shrink-0 tabular-nums font-medium">
                                        {money(c.after)}
                                    </span>
                                </li>
                            ))}
                        </ul>
                        {review.keptSent > 0 ? (
                            <p className="text-sm text-muted-foreground">
                                {t("move.sentKeep", { count: review.keptSent })}
                            </p>
                        ) : null}
                        <p className="flex items-center justify-between gap-2 border-t border-border pt-2 font-medium">
                            <span>{t("move.difference")}</span>
                            <span className="tabular-nums">
                                {review.difference > 0 ? "+" : ""}
                                {money(review.difference)}
                            </span>
                        </p>
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                        <Button className={TOUCH} variant="outline" onClick={() => setReview(null)}>
                            {t("actions.cancel")}
                        </Button>
                        <Button className={TOUCH} disabled={pending} onClick={() => send(true)}>
                            <ArrowRightLeft aria-hidden /> {t("move.repriceConfirm")}
                        </Button>
                    </div>
                </DialogContent>
            </Dialog>
        );
    }
    return (
        <Dialog open onOpenChange={(open) => !open && props.onClose()}>
            <DialogContent className="flex flex-col overflow-hidden sm:max-w-lg">
                <DialogHeader>
                    <DialogTitle>{t("move.title")}</DialogTitle>
                </DialogHeader>
                <div className="-mx-1 flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain px-1 pb-1">
                    <div className="grid grid-cols-2 gap-2">
                        <Button
                            className={TOUCH}
                            variant={whole ? "primary" : "outline"}
                            aria-pressed={whole}
                            onClick={() => setWhole(true)}
                        >
                            {t("move.whole")}
                        </Button>
                        <Button
                            className={TOUCH}
                            variant={whole ? "outline" : "primary"}
                            aria-pressed={!whole}
                            onClick={() => setWhole(false)}
                        >
                            {t("move.some")}
                        </Button>
                    </div>
                    {whole ? null : (
                        <ul className="flex flex-col gap-1">
                            {lines.map((l) => {
                                const n = take[l.id] ?? 0;
                                const set = (q: number) =>
                                    setTake({
                                        ...take,
                                        [l.id]: Math.min(Math.max(q, 0), l.quantity)
                                    });
                                return (
                                    <li
                                        key={l.id}
                                        className="flex min-w-0 items-center gap-2 text-sm"
                                    >
                                        <Button
                                            className={TOUCH}
                                            variant="ghost"
                                            size="icon"
                                            aria-label={t("order.less")}
                                            disabled={n === 0}
                                            onClick={() => set(n - 1)}
                                        >
                                            <Minus aria-hidden />
                                        </Button>
                                        <span className="w-12 shrink-0 text-center tabular-nums">
                                            {n}/{l.quantity}
                                        </span>
                                        <Button
                                            className={TOUCH}
                                            variant="ghost"
                                            size="icon"
                                            aria-label={t("order.more")}
                                            disabled={n === l.quantity}
                                            onClick={() => set(n + 1)}
                                        >
                                            <Plus aria-hidden />
                                        </Button>
                                        <span className="min-w-0 flex-1 truncate" title={l.name}>
                                            {l.name}
                                        </span>
                                    </li>
                                );
                            })}
                        </ul>
                    )}
                    {props.rooms.map((room) => (
                        <section key={room.id} className="flex min-w-0 flex-col gap-2">
                            <h3
                                className="truncate text-sm font-medium text-muted-foreground"
                                title={room.name}
                            >
                                {room.name}
                            </h3>
                            <div className="grid grid-cols-4 gap-2 sm:grid-cols-6">
                                {room.tables
                                    .filter((x) => x.id !== props.fromTableId)
                                    .map((x) => (
                                        <Button
                                            key={x.id}
                                            variant={x.id === target ? "primary" : "outline"}
                                            aria-pressed={x.id === target}
                                            className={cn(
                                                "min-w-0",
                                                TOUCH,
                                                props.busy.has(x.id) &&
                                                    x.id !== target &&
                                                    "border-sky-600"
                                            )}
                                            onClick={() => setTarget(x.id)}
                                        >
                                            <span className="truncate" title={x.name}>
                                                {x.name}
                                            </span>
                                        </Button>
                                    ))}
                            </div>
                        </section>
                    ))}
                    {target && props.busy.has(target) ? (
                        <p className="text-sm text-muted-foreground">
                            {t("move.joins", { table: targetName })}
                        </p>
                    ) : null}
                </div>
                <Button
                    className={`mt-4 shrink-0 ${TOUCH}`}
                    data-primary-action
                    disabled={!ready}
                    onClick={() => move()}
                >
                    <ArrowRightLeft aria-hidden /> {t("move.confirm")}
                </Button>
            </DialogContent>
        </Dialog>
    );
}
