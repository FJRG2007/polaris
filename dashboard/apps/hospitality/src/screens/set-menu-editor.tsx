"use client";

/**
 * A set menu's courses, edited inside the product dialog: each course is a
 * card with its name, the kitchen course its dishes fire in, how many the
 * guest chooses, whether it can be skipped, and the dishes it offers - picked
 * from the menu with a searched list, each with an optional supplement.
 */

import { randomUuid } from "@polaris/core/random-uuid";
import { DayChips } from "./product-extras";
import { TOUCH, TOUCH_ROW } from "./touch";
import { useHospitalityT } from "./i18n";
import { Minus, Plus, Trash2 } from "lucide-react";
import { Button, Checkbox, Input, Select, cn } from "@polaris/ui";
import { COURSE_KEYS } from "../model/courses";
import {
    MAX_SET_COURSES,
    MAX_SET_DISHES,
    MAX_SET_PICKS,
    type SetCourseDraft,
    type SetDraftCheck
} from "../model/set-menus";

/** A dish the editor can offer: a product of the menu that is not itself a set menu. */
export interface OfferableDish {
    readonly id: string;
    readonly name: string;
}

export function SetMenuEditor(props: {
    value: readonly SetCourseDraft[];
    check: SetDraftCheck;
    /** The dishes of the menu, set menus and the one being edited left out. */
    dishes: readonly OfferableDish[];
    onChange: (next: SetCourseDraft[]) => void;
}) {
    const t = useHospitalityT();
    const courses = props.value;
    const set = (index: number, next: SetCourseDraft) =>
        props.onChange(courses.map((c, i) => (i === index ? next : c)));
    const nameOf = new Map(props.dishes.map((d) => [d.id, d.name]));
    return (
        <fieldset className="flex min-w-0 flex-col gap-3">
            <legend className="mb-1 text-sm font-medium">{t("setMenu.courses")}</legend>
            <p className="text-xs text-muted-foreground">{t("setMenu.hint")}</p>
            {courses.length === 0 ? (
                <p className="text-sm text-danger-ink">{t("setMenu.problems.none")}</p>
            ) : null}
            {courses.map((course, index) => (
                <CourseCard
                    key={course.id}
                    course={course}
                    check={props.check.courses[index] ?? { course: null, supplements: [] }}
                    dishes={props.dishes}
                    nameOf={nameOf}
                    onChange={(next) => set(index, next)}
                    onRemove={() => props.onChange(courses.filter((_, i) => i !== index))}
                />
            ))}
            <Button
                type="button"
                variant="outline"
                className={cn("self-start", TOUCH)}
                disabled={courses.length >= MAX_SET_COURSES}
                onClick={() =>
                    props.onChange([
                        ...courses,
                        {
                            id: randomUuid(),
                            name: "",
                            course: Math.min(courses.length + 1, 3),
                            picks: 1,
                            required: true,
                            options: []
                        }
                    ])
                }
            >
                <Plus aria-hidden /> {t("setMenu.addCourse")}
            </Button>
        </fieldset>
    );
}

function CourseCard(props: {
    course: SetCourseDraft;
    check: SetDraftCheck["courses"][number];
    dishes: readonly OfferableDish[];
    nameOf: ReadonlyMap<string, string>;
    onChange: (next: SetCourseDraft) => void;
    onRemove: () => void;
}) {
    const t = useHospitalityT();
    const c = props.course;
    const ceiling = Math.max(1, Math.min(c.options.length, MAX_SET_PICKS));
    const picks = Math.min(Math.max(c.picks, 1), ceiling);
    const offered = new Set(c.options.map((o) => o.productId));
    const addable = props.dishes
        .filter((d) => !offered.has(d.id))
        .map((d) => ({ value: d.id, label: d.name }));
    const nameId = `set-course-${c.id}`;
    return (
        <section
            className="flex min-w-0 flex-col gap-3 rounded-lg border border-border p-3"
            aria-labelledby={nameId}
        >
            <div className="flex min-w-0 items-end gap-2">
                <label className="flex min-w-0 flex-1 flex-col gap-1 text-sm">
                    <span
                        id={nameId}
                        className="font-medium"
                    >{`${t("setMenu.courseName")} *`}</span>
                    <Input
                        value={c.name}
                        maxLength={60}
                        aria-invalid={props.check.course === "name" || undefined}
                        onChange={(e) => props.onChange({ ...c, name: e.target.value })}
                    />
                </label>
                <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className={cn("shrink-0", TOUCH)}
                    aria-label={t("setMenu.removeCourse", {
                        name: c.name || t("setMenu.courseName")
                    })}
                    onClick={props.onRemove}
                >
                    <Trash2 aria-hidden />
                </Button>
            </div>
            {props.check.course === "name" ? (
                <p className="text-sm text-danger-ink">{t("setMenu.problems.name")}</p>
            ) : null}
            <div className="flex min-w-0 flex-wrap items-end gap-x-4 gap-y-2">
                <label className="flex w-40 min-w-0 flex-col gap-1 text-sm">
                    <span className="font-medium">{t("setMenu.firesAs")}</span>
                    <Select
                        aria-label={t("setMenu.firesAs")}
                        value={String(Math.min(c.course, 3))}
                        onValueChange={(v) => props.onChange({ ...c, course: Number(v) })}
                        options={COURSE_KEYS.map((k) => ({
                            value: k,
                            label: t(`order.courses.${k}`)
                        }))}
                    />
                </label>
                <div
                    className="flex items-center gap-2 text-sm"
                    role="group"
                    aria-label={t("setMenu.picks")}
                >
                    <span>{t("setMenu.picks")}</span>
                    <Button
                        type="button"
                        variant="outline"
                        size="icon"
                        className={TOUCH}
                        aria-label={t("setMenu.fewer")}
                        disabled={picks <= 1}
                        onClick={() => props.onChange({ ...c, picks: picks - 1 })}
                    >
                        <Minus aria-hidden />
                    </Button>
                    <output
                        className="min-w-6 text-center font-semibold tabular-nums"
                        aria-live="polite"
                    >
                        {picks}
                    </output>
                    <Button
                        type="button"
                        variant="outline"
                        size="icon"
                        className={TOUCH}
                        aria-label={t("setMenu.more")}
                        disabled={picks >= ceiling}
                        onClick={() => props.onChange({ ...c, picks: picks + 1 })}
                    >
                        <Plus aria-hidden />
                    </Button>
                </div>
                <label className={`flex min-h-8 items-center gap-2 text-sm ${TOUCH_ROW}`}>
                    <Checkbox
                        checked={!c.required}
                        onChange={(e) => props.onChange({ ...c, required: !e.target.checked })}
                    />
                    {t("setMenu.optional")}
                </label>
            </div>
            <ul className="flex min-w-0 flex-col gap-2" aria-label={t("setMenu.dishes")}>
                {c.options.map((o, index) => {
                    const name = props.nameOf.get(o.productId);
                    const bad = props.check.supplements[index] ?? false;
                    return (
                        <li key={o.productId} className="flex min-w-0 flex-col gap-1">
                            <div className="flex min-w-0 items-center gap-2">
                                <span
                                    className={cn(
                                        "min-w-0 flex-1 truncate text-sm",
                                        !name && "text-muted-foreground"
                                    )}
                                    title={name ?? t("setMenu.dishGone")}
                                >
                                    {name ?? t("setMenu.dishGone")}
                                </span>
                                <Input
                                    className="w-24 shrink-0 text-end tabular-nums"
                                    value={o.supplement}
                                    inputMode="decimal"
                                    placeholder="+0,00"
                                    aria-label={`${t("setMenu.supplement")}: ${name ?? t("setMenu.dishGone")}`}
                                    aria-invalid={bad || undefined}
                                    onChange={(e) =>
                                        props.onChange({
                                            ...c,
                                            options: c.options.map((x, i) =>
                                                i === index
                                                    ? { ...x, supplement: e.target.value }
                                                    : x
                                            )
                                        })
                                    }
                                />
                                <Button
                                    type="button"
                                    variant="ghost"
                                    size="icon"
                                    className={cn("shrink-0", TOUCH)}
                                    aria-label={t("setMenu.removeDish", {
                                        name: name ?? t("setMenu.dishGone")
                                    })}
                                    onClick={() =>
                                        props.onChange({
                                            ...c,
                                            options: c.options.filter((_, i) => i !== index)
                                        })
                                    }
                                >
                                    <Trash2 aria-hidden />
                                </Button>
                            </div>
                            {bad ? (
                                <p className="text-sm text-danger-ink">
                                    {t("setMenu.problems.supplement")}
                                </p>
                            ) : null}
                            {/* A menu that changes dishes by day: none chosen is every day. */}
                            <DayChips
                                value={o.days ?? []}
                                label={`${t("menuKinds.dishDays")}: ${name ?? t("setMenu.dishGone")}`}
                                onChange={(days) =>
                                    props.onChange({
                                        ...c,
                                        options: c.options.map((x, i) =>
                                            i === index ? { ...x, days } : x
                                        )
                                    })
                                }
                            />
                        </li>
                    );
                })}
            </ul>
            {props.check.course === "options" ? (
                <p className="text-sm text-danger-ink">{t("setMenu.problems.options")}</p>
            ) : null}
            {/* The whole menu can be thousands of products: a searched list, never a row of buttons. */}
            <Select
                aria-label={t("setMenu.addDish")}
                placeholder={t("setMenu.addDish")}
                value=""
                disabled={c.options.length >= MAX_SET_DISHES || addable.length === 0}
                onValueChange={(id) =>
                    id &&
                    props.onChange({
                        ...c,
                        options: [...c.options, { productId: id, supplement: "" }]
                    })
                }
                options={addable}
            />
            <p className="text-xs text-muted-foreground">{t("setMenu.supplementHint")}</p>
        </section>
    );
}
