"use client";

/** What is on the wheel, for the host to change, keep on this device and load. */

import { z } from "zod";
import { useState } from "react";
import { useArcadeT } from "../../i18n";
import { Plus, Trash2 } from "lucide-react";
import { useLanguage } from "../mini-common";
import { Button, Input, SegmentedControl } from "@polaris/ui";
import { PRESET_IDS, PRESETS } from "../../../lib/party/wheel/presets";
import { WHEEL_MODES, type WheelMode } from "../../../lib/party/wheel/options";
import {
    MAX_LABEL,
    MAX_SEGMENTS,
    MAX_WEIGHT,
    savedWheelSchema,
    segmentsSchema,
    type SavedWheel,
    type Segment
} from "../../../lib/party/wheel/segments";

export const SAVED_KEY = "polaris.arcade.wheels";
const MAX_SAVED = 20;

/** The wheels kept on this device; anything unreadable is left out. */
export function readSaved(): SavedWheel[] {
    try {
        const list = z.array(z.unknown()).parse(JSON.parse(localStorage.getItem(SAVED_KEY) ?? "[]"));
        return list.flatMap((each) => {
            const wheel = savedWheelSchema.safeParse(each);
            return wheel.success ? [wheel.data] : [];
        });
    } catch {
        return [];
    }
}

function writeSaved(wheels: readonly SavedWheel[]): boolean {
    try {
        localStorage.setItem(SAVED_KEY, JSON.stringify(wheels.slice(0, MAX_SAVED)));
        return true;
    } catch {
        return false;
    }
}

export function Editor({
    segments,
    mode,
    onApply
}: {
    segments: readonly Segment[];
    mode: WheelMode;
    onApply: (segments: Segment[], mode: WheelMode) => void;
}) {
    const t = useArcadeT();
    const language = useLanguage();
    const [rows, setRows] = useState<readonly Segment[]>(segments);
    const [how, setHow] = useState(mode);
    const [name, setName] = useState("");
    const [saved, setSaved] = useState(readSaved);
    const [failed, setFailed] = useState(false);
    const parsed = segmentsSchema.safeParse(rows.filter((row) => row.label.trim()));
    const change = (index: number, part: Partial<Segment>) =>
        setRows(rows.map((row, each) => (each === index ? { ...row, ...part } : row)));
    const keep = (next: SavedWheel[]) => {
        const done = writeSaved(next);
        setFailed(!done);
        if (done) setSaved(readSaved());
    };
    return (
        <section
            aria-label={t("party.wheel.edit")}
            className="flex w-full min-w-0 max-w-md flex-col gap-3 rounded-lg border border-border p-3"
        >
            <div className="flex min-w-0 flex-wrap gap-1">
                {PRESET_IDS.map((preset) => (
                    <Button
                        key={preset}
                        size="sm"
                        variant="outline"
                        data-preset={preset}
                        onClick={() =>
                            setRows(
                                PRESETS[language][preset].map((label) => ({ label, weight: 1 }))
                            )
                        }
                    >
                        {t(`party.wheel.presets.${preset}`)}
                    </Button>
                ))}
            </div>
            <ul className="flex max-h-64 min-w-0 flex-col gap-2 overflow-y-auto">
                {rows.map((row, index) => (
                    <li key={index} className="flex min-w-0 items-center gap-2">
                        <Input
                            value={row.label}
                            maxLength={MAX_LABEL}
                            aria-label={t("party.wheel.label", { number: index + 1 })}
                            className="min-w-0 flex-1"
                            onChange={(event) => change(index, { label: event.target.value })}
                        />
                        <Input
                            type="number"
                            inputMode="numeric"
                            min={1}
                            max={MAX_WEIGHT}
                            value={row.weight}
                            aria-label={t("party.wheel.weight", { number: index + 1 })}
                            className="w-16 shrink-0"
                            onChange={(event) => {
                                const typed = Math.round(Number(event.target.value)) || 1;
                                change(index, {
                                    weight: Math.min(MAX_WEIGHT, Math.max(1, typed))
                                });
                            }}
                        />
                        <Button
                            size="sm"
                            variant="ghost"
                            aria-label={t("party.remove", { name: row.label })}
                            onClick={() => setRows(rows.filter((_, each) => each !== index))}
                        >
                            <Trash2 className="h-4 w-4" aria-hidden />
                        </Button>
                    </li>
                ))}
            </ul>
            <Button
                size="sm"
                variant="outline"
                disabled={rows.length >= MAX_SEGMENTS}
                onClick={() => setRows([...rows, { label: "", weight: 1 }])}
            >
                <Plus className="h-4 w-4" aria-hidden />
                {t("party.wheel.add")}
            </Button>
            <SegmentedControl
                value={how}
                onValueChange={(value) => setHow(value as WheelMode)}
                options={WHEEL_MODES.map((each) => ({
                    value: each,
                    label: t(`party.house.values.wheel.mode.${each}`)
                }))}
            />
            <Button
                data-action="apply"
                disabled={!parsed.success}
                onClick={() => parsed.success && onApply(parsed.data, how)}
            >
                {t("party.wheel.apply")}
            </Button>
            <div className="flex min-w-0 flex-wrap items-center gap-2">
                <Input
                    value={name}
                    maxLength={40}
                    placeholder={t("party.wheel.name")}
                    aria-label={t("party.wheel.name")}
                    className="min-w-0 flex-1"
                    onChange={(event) => setName(event.target.value)}
                />
                <Button
                    variant="outline"
                    data-action="save"
                    disabled={!parsed.success || !name.trim()}
                    onClick={() => {
                        if (!parsed.success) return;
                        const wheel = { name: name.trim(), segments: parsed.data, mode: how };
                        keep([wheel, ...saved.filter((each) => each.name !== wheel.name)]);
                        setName("");
                    }}
                >
                    {t("party.wheel.save")}
                </Button>
            </div>
            <p role="alert" className="text-sm text-danger empty:hidden">
                {failed && t("party.wheel.saveFailed")}
            </p>
            {saved.length > 0 && (
                <ul aria-label={t("party.wheel.saved")} className="flex min-w-0 flex-col gap-1">
                    {saved.map((wheel) => (
                        <li key={wheel.name} className="flex min-w-0 items-center gap-2">
                            <Button
                                size="sm"
                                variant="outline"
                                className="min-w-0 flex-1"
                                onClick={() => {
                                    setRows(wheel.segments);
                                    setHow(wheel.mode);
                                }}
                            >
                                <span className="truncate" title={wheel.name}>{wheel.name}</span>
                            </Button>
                            <Button
                                size="sm"
                                variant="ghost"
                                aria-label={t("party.remove", { name: wheel.name })}
                                onClick={() =>
                                    keep(saved.filter((each) => each.name !== wheel.name))
                                }
                            >
                                <Trash2 className="h-4 w-4" aria-hidden />
                            </Button>
                        </li>
                    ))}
                </ul>
            )}
        </section>
    );
}
