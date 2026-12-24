"use client";

/**
 * The actions one control runs, as an ordered list: each step is picked from
 * the same action picker as ever, moved by dragging its grip or with its arrow
 * buttons (never drag alone), removed, and given a wait before it. What it
 * saves is the core's stored value (`actionStepsValue`), so a control with one
 * action is saved the way it always was.
 */

import type { DeviceActionOption } from "./plugin-actions";
import { useEffect, useMemo, useState, type DragEvent } from "react";
import { Button, cn, Input, settingType } from "@polaris/ui";
import { useStepRules } from "./plugin-actions";
import { ActionPicker, usePluginWords } from "./action-picker";
import { ArrowDown, ArrowUp, GripVertical, X } from "lucide-react";
import { actionStepsOf, type PluginSettingValue } from "@polaris/core/device-plugins";
import {
    appendBlock,
    appendStep,
    clampWait,
    listable,
    MAX_STEPS,
    MAX_WAIT_MS,
    moveStep,
    removeStep,
    setStepAction,
    setStepWait
} from "./action-steps";

/** What a row being dragged carries; a drop reads it from the component's own state, this only lets the drag start. */
const ROW_TYPE = "application/x-polaris-action-step";

/** The wait before a step, in seconds as people think of it, kept as typed until it is a whole number of milliseconds. */
function WaitInput({
    ms,
    label,
    onCommit
}: {
    ms: number;
    label: string;
    onCommit: (ms: number) => void;
}) {
    const shown = ms === 0 ? "" : String(ms / 1000);
    const [text, setText] = useState(shown);
    // A change that did not come from typing here (a step moved, or the app answering) is shown.
    useEffect(() => {
        setText((typed) =>
            clampWait(Number(typed.replace(",", ".")) * 1000) === ms ? typed : shown
        );
    }, [ms, shown]);
    return (
        <Input
            type="number"
            inputMode="decimal"
            min={0}
            max={MAX_WAIT_MS / 1000}
            step={0.1}
            value={text}
            placeholder="0"
            aria-label={label}
            title={label}
            className="w-20 shrink-0"
            onChange={(event) => {
                setText(event.target.value);
                const seconds = Number(event.target.value.replace(",", "."));
                if (event.target.value === "" || (Number.isFinite(seconds) && seconds >= 0))
                    onCommit(clampWait(seconds * 1000));
            }}
            onBlur={() => setText(shown)}
        />
    );
}

export function ActionStepsEditor({
    value,
    extra,
    label,
    className,
    onChange
}: {
    value: PluginSettingValue;
    extra: readonly DeviceActionOption[];
    label: string;
    className?: string;
    onChange: (value: PluginSettingValue) => void;
}) {
    const say = usePluginWords();
    const steps = actionStepsOf(value);
    const [from, setFrom] = useState<number | null>(null);
    const [over, setOver] = useState<number | null>(null);
    const several = steps.length > 1;
    const rules = useStepRules();
    const blocked = appendBlock(value, rules);
    const joinable = useMemo(
        () => extra.filter((option) => listable(option.value, rules)),
        [extra, rules]
    );

    const endDrag = () => {
        setFrom(null);
        setOver(null);
    };
    const rowDrag = (index: number) => ({
        onDragOver: (event: DragEvent) => {
            if (from === null) return;
            event.preventDefault();
            event.dataTransfer.dropEffect = "move";
            setOver(index);
        },
        onDrop: (event: DragEvent) => {
            if (from === null) return;
            event.preventDefault();
            onChange(moveStep(value, from, index));
            endDrag();
        }
    });

    const add = blocked ? (
        <p className={cn(settingType.small, "text-foreground-subtle")}>
            {say(`steps.${blocked}`, { count: MAX_STEPS })}
        </p>
    ) : (
        <ActionPicker
            value={null}
            extra={steps.length > 0 ? joinable : extra}
            label={say("steps.add")}
            placeholder={say("steps.add")}
            onChange={(picked) => {
                const next = picked === null ? null : appendStep(value, picked, rules);
                if (next !== null) onChange(next);
            }}
        />
    );

    return (
        <div
            role="group"
            aria-label={label}
            className={cn("flex min-w-0 flex-col gap-2", className)}
        >
            {steps.length > 0 ? (
                <ol className="flex min-w-0 flex-col gap-2">
                    {steps.map((step, index) => (
                        <li
                            key={index}
                            {...rowDrag(index)}
                            className={cn(
                                "flex min-w-0 flex-wrap items-center gap-2 rounded-md",
                                over === index &&
                                    from !== index &&
                                    "bg-primary/10 ring-1 ring-primary",
                                from === index && "opacity-50"
                            )}
                        >
                            {several ? (
                                <>
                                    <span
                                        aria-hidden
                                        draggable
                                        title={say("steps.drag")}
                                        className="flex shrink-0 cursor-grab touch-none items-center text-muted-foreground active:cursor-grabbing"
                                        onDragStart={(event) => {
                                            event.dataTransfer.effectAllowed = "move";
                                            // Firefox starts a drag only once something is set.
                                            event.dataTransfer.setData(ROW_TYPE, String(index));
                                            setFrom(index);
                                        }}
                                        onDragEnd={endDrag}
                                    >
                                        <GripVertical className="size-4" />
                                    </span>
                                    <span
                                        aria-hidden
                                        className={cn(
                                            settingType.small,
                                            "w-4 shrink-0 text-center text-foreground-subtle"
                                        )}
                                    >
                                        {index + 1}
                                    </span>
                                </>
                            ) : null}
                            <div className="min-w-0 flex-1 basis-40">
                                <ActionPicker
                                    value={step.action}
                                    extra={several ? joinable : extra}
                                    label={say("steps.step", { index: index + 1 })}
                                    onChange={(picked) =>
                                        onChange(
                                            picked === null
                                                ? removeStep(value, index)
                                                : setStepAction(value, index, picked)
                                        )
                                    }
                                />
                            </div>
                            {index > 0 ? (
                                <WaitInput
                                    ms={step.delay ?? 0}
                                    label={say("steps.wait", { index: index + 1 })}
                                    onCommit={(ms) => onChange(setStepWait(value, index, ms))}
                                />
                            ) : null}
                            {several ? (
                                <>
                                    <Button
                                        variant="ghost"
                                        size="icon"
                                        aria-label={say("steps.up", { index: index + 1 })}
                                        disabled={index === 0}
                                        onClick={() => onChange(moveStep(value, index, index - 1))}
                                    >
                                        <ArrowUp className="size-4 shrink-0" />
                                    </Button>
                                    <Button
                                        variant="ghost"
                                        size="icon"
                                        aria-label={say("steps.down", { index: index + 1 })}
                                        disabled={index === steps.length - 1}
                                        onClick={() => onChange(moveStep(value, index, index + 1))}
                                    >
                                        <ArrowDown className="size-4 shrink-0" />
                                    </Button>
                                </>
                            ) : null}
                            <Button
                                variant="ghost"
                                size="icon"
                                aria-label={say("steps.remove", { index: index + 1 })}
                                onClick={() => onChange(removeStep(value, index))}
                            >
                                <X className="size-4 shrink-0" />
                            </Button>
                        </li>
                    ))}
                </ol>
            ) : null}
            {add}
        </div>
    );
}
