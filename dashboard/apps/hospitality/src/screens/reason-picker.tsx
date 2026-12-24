"use client";

/**
 * Why something comes off a check: the venue's reasons as big buttons, one tap
 * each, and a field for anything else. A venue that never wrote its own list
 * gets the built-in one in the screen's language.
 */

import { TOUCH } from "./touch";
import { useHospitalityT } from "./i18n";
import { Button, Input } from "@polaris/ui";
import type { VenueView } from "../lib/catalog";

const VOID_DEFAULTS = [
    "reasons.void.mistake",
    "reasons.void.changedMind",
    "reasons.void.wrongItem",
    "reasons.void.tooLong",
    "reasons.void.kitchen"
] as const;
const COMP_DEFAULTS = [
    "reasons.comp.complaint",
    "reasons.comp.tooLong",
    "reasons.comp.regular",
    "reasons.comp.birthday",
    "reasons.comp.staff"
] as const;
const WALKOUT_DEFAULTS = [
    "reasons.walkout.left",
    "reasons.walkout.cardFailed",
    "reasons.walkout.disputed",
    "reasons.walkout.unknown"
] as const;
const REMAKE_DEFAULTS = [
    "reasons.remake.sentBack",
    "reasons.remake.dropped",
    "reasons.remake.wrong",
    "reasons.remake.cold"
] as const;
const DRAWER_DEFAULTS = [
    "reasons.drawer.change",
    "reasons.drawer.checkNote",
    "reasons.drawer.correction",
    "reasons.drawer.count"
] as const;
const CORRECTION_DEFAULTS = [
    "reasons.correction.wrongTable",
    "reasons.correction.wrongMethod",
    "reasons.correction.wrongAmount",
    "reasons.correction.twice",
    "reasons.correction.complaint",
    "reasons.correction.addMore"
] as const;

/** The reasons a venue offers to void ("void"), to comp and discount ("comp"), and for a walk-out, a remake, a no sale and a correction at the checkout (built in only). */
export function useReasons(
    venue: Pick<Partial<VenueView>, "voidReasons" | "compReasons"> | null | undefined,
    kind: "void" | "comp" | "walkout" | "remake" | "drawer" | "correction"
): string[] {
    const t = useHospitalityT();
    if (kind === "drawer") return DRAWER_DEFAULTS.map((key) => t(key));
    if (kind === "correction") return CORRECTION_DEFAULTS.map((key) => t(key));
    if (kind === "walkout") return WALKOUT_DEFAULTS.map((key) => t(key));
    if (kind === "remake") return REMAKE_DEFAULTS.map((key) => t(key));
    const own = kind === "void" ? venue?.voidReasons : venue?.compReasons;
    if (own && own.length > 0) return own;
    return (kind === "void" ? VOID_DEFAULTS : COMP_DEFAULTS).map((key) => t(key));
}

export function ReasonPicker(props: {
    reasons: readonly string[];
    value: string;
    onChange: (value: string) => void;
    label: string;
    max?: number;
    autoFocus?: boolean;
}) {
    const t = useHospitalityT();
    return (
        <fieldset className="flex min-w-0 flex-col gap-2">
            <legend className="mb-1 text-sm font-medium">{props.label} *</legend>
            <div className="flex min-w-0 flex-wrap gap-2">
                {props.reasons.map((r) => (
                    <Button
                        key={r}
                        type="button"
                        className={TOUCH}
                        variant={props.value === r ? "primary" : "outline"}
                        aria-pressed={props.value === r}
                        onClick={() => props.onChange(r)}
                    >
                        <span className="max-w-48 truncate" title={r}>
                            {r}
                        </span>
                    </Button>
                ))}
            </div>
            <Input
                value={props.reasons.includes(props.value) ? "" : props.value}
                maxLength={props.max ?? 120}
                onChange={(e) => props.onChange(e.target.value)}
                placeholder={t("reasons.other")}
                aria-label={t("reasons.other")}
                autoFocus={props.autoFocus && props.reasons.length === 0}
            />
        </fieldset>
    );
}
