"use client";

/**
 * The programs a knob controls, in one list inside that knob's settings: the
 * ones the device finds by itself, the ones put there by hand, and the running
 * ones that can be added with one click, with a search over all of them. It
 * reads and writes the device's single `programs` setting, so what an install
 * already saved keeps working.
 */

import { Plus, RotateCcw, X } from "lucide-react";
import { useState, type KeyboardEvent } from "react";
import { useProgramIcons, type PluginLive } from "@/lib/device-plugins-client";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { Badge, Button, cn, Input, settingType, Skeleton } from "@polaris/ui";
import * as engine from "./device-programs";

type Say = (key: string, values?: Record<string, string | number>) => string;

interface Row {
    readonly name: string;
    readonly kind: engine.Member["kind"] | "running";
    readonly playing: boolean;
    readonly running: boolean;
    readonly category: engine.RunningProgram["category"];
}

interface KnobProgramsProps {
    readonly scope: engine.Scope;
    /** The `programs` setting as saved. */
    readonly text: string;
    /** What the device shows now; null before it shows anything. */
    readonly live: PluginLive | null;
    /** The setting's own limit on its length. */
    readonly limit?: number;
    readonly onChange: (text: string) => void;
}

function matches(row: Row, query: string): boolean {
    const wanted = query.trim().toLowerCase();
    if (!wanted) return true;
    return (
        row.name.toLowerCase().includes(wanted) ||
        (engine.compact(wanted) !== "" && engine.compact(row.name).includes(engine.compact(wanted)))
    );
}

export function KnobPrograms({ scope, text, live, limit, onChange }: KnobProgramsProps) {
    const t = useTranslations("account");
    const say: Say = (key, values) =>
        (t as unknown as (key: string, values?: Record<string, string | number>) => string)(
            `plugins.replica.programs.${key}`,
            values
        );
    const [query, setQuery] = useState("");
    const [typed, setTyped] = useState("");
    const [refused, setRefused] = useState(false);

    const rules = engine.parseRules(text);
    const running: readonly engine.RunningProgram[] = live?.programs ?? [];
    const listed = engine.members(rules, running, scope);
    const rows: Row[] = [
        ...listed.map((member): Row => ({
            ...member,
            category:
                running.find(
                    (program) => engine.compact(program.name) === engine.compact(member.name)
                )?.category ?? null
        })),
        ...engine.suggestions(listed, running).map((program): Row => ({
            name: program.name,
            kind: "running",
            playing: program.playing,
            running: true,
            category: program.category
        }))
    ];
    const shown = rows.filter((row) => matches(row, query));
    const icons = useProgramIcons(rows.map((row) => row.name));
    const inList = listed.filter((member) => member.kind !== "excluded").length;

    const save = (next: ReturnType<typeof engine.parseRules>) => {
        if (!engine.fits(next, limit)) {
            setRefused(true);
            return;
        }
        setRefused(false);
        onChange(engine.serializeRules(next));
    };

    const add = (name: string, category: engine.RunningProgram["category"]) =>
        save(engine.addTo(rules, scope, { name, category }));
    const leave = (row: Row) =>
        save(
            engine.removeFrom(rules, scope, {
                name: row.name,
                kind: row.kind === "added" ? "added" : "automatic"
            })
        );

    const addTyped = () => {
        const name = engine.cleanName(typed);
        if (!name) return;
        add(name, null);
        setTyped("");
    };

    const loading = live === null;
    const unknown = live !== null && live.programs === undefined;
    const searchKeys = (event: KeyboardEvent<HTMLInputElement>) => {
        if (event.key === "Escape" && query !== "") {
            event.preventDefault();
            event.stopPropagation();
            setQuery("");
        }
    };

    const badge = (row: Row) => {
        if (row.kind === "excluded") return <Badge variant="danger">{say("excluded")}</Badge>;
        if (row.playing) return <Badge variant="success">{say("playing")}</Badge>;
        if (row.kind === "running") return <Badge>{say("running")}</Badge>;
        if (row.running) return <Badge variant="primary">{say("added")}</Badge>;
        return <Badge variant="neutral">{say("saved")}</Badge>;
    };

    return (
        <section className="flex min-w-0 flex-col gap-2" aria-label={say("title")}>
            <div className="min-w-0">
                <p className={cn(settingType.title, "truncate font-medium")}>{say("title")}</p>
                <p className={settingType.hint}>
                    {say(scope.kind === "knob" ? "hintKnob" : "hintCategory")}
                </p>
            </div>
            <Input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={searchKeys}
                placeholder={say("search")}
                aria-label={say("search")}
            />
            {loading ? (
                <div className="flex flex-col gap-1.5" aria-busy="true" aria-label={say("loading")}>
                    <Skeleton className="h-9 w-full" />
                    <Skeleton className="h-9 w-full" />
                </div>
            ) : (
                <ul
                    className="flex max-h-72 min-w-0 flex-col gap-1 overflow-y-auto overscroll-contain"
                    aria-label={say("list", { count: inList })}
                >
                    {shown.map((row) => (
                        <li
                            key={`${row.kind}:${engine.compact(row.name)}`}
                            className="flex min-w-0 items-center gap-2 rounded-md border border-border px-2 py-1.5"
                        >
                            {icons.get(row.name) ? (
                                // eslint-disable-next-line @next/next/no-img-element -- a data URL the desktop app read from the program
                                <img
                                    src={icons.get(row.name)}
                                    alt=""
                                    aria-hidden
                                    className="size-7 shrink-0 rounded object-contain"
                                />
                            ) : (
                                <span
                                    aria-hidden
                                    className={cn(
                                        settingType.small,
                                        "flex size-7 shrink-0 items-center justify-center rounded bg-muted font-medium text-muted-foreground"
                                    )}
                                >
                                    {engine.initial(row.name)}
                                </span>
                            )}
                            <span
                                className={cn(
                                    settingType.body,
                                    "min-w-0 flex-1 truncate",
                                    row.kind === "excluded" && "text-muted-foreground line-through"
                                )}
                                title={row.name}
                            >
                                {row.name}
                            </span>
                            {row.kind === "automatic" ? (
                                <Badge variant="neutral">{say("automatic")}</Badge>
                            ) : null}
                            {badge(row)}
                            {row.kind === "running" ? (
                                <Button
                                    type="button"
                                    variant="outline"
                                    size="sm"
                                    onClick={() => add(row.name, row.category)}
                                    aria-label={say("addNamed", { name: row.name })}
                                >
                                    <Plus className="size-3.5" aria-hidden />
                                    {say("add")}
                                </Button>
                            ) : row.kind === "excluded" ? (
                                <Button
                                    type="button"
                                    variant="outline"
                                    size="sm"
                                    onClick={() => save(engine.restoreTo(rules, scope, row.name))}
                                    aria-label={say("restoreNamed", { name: row.name })}
                                >
                                    <RotateCcw className="size-3.5" aria-hidden />
                                    {say("restore")}
                                </Button>
                            ) : (
                                <Button
                                    type="button"
                                    variant="outline"
                                    size="sm"
                                    onClick={() => leave(row)}
                                    aria-label={say(
                                        scope.kind === "knob" || row.kind === "added"
                                            ? "removeNamed"
                                            : "excludeNamed",
                                        { name: row.name }
                                    )}
                                >
                                    <X className="size-3.5" aria-hidden />
                                    {say(
                                        scope.kind === "knob" || row.kind === "added"
                                            ? "remove"
                                            : "exclude"
                                    )}
                                </Button>
                            )}
                        </li>
                    ))}
                    {shown.length === 0 ? (
                        <li className={cn(settingType.body, "px-1 py-2 text-muted-foreground")}>
                            {query.trim() ? say("noMatch") : say(unknown ? "unknown" : "empty")}
                        </li>
                    ) : null}
                </ul>
            )}
            {unknown ? <p className={settingType.hint}>{say("unknown")}</p> : null}
            {refused ? (
                <p className={cn(settingType.small, "text-danger-ink")} role="alert">
                    {say("full")}
                </p>
            ) : null}
            <div className="flex min-w-0 items-center gap-2">
                <Input
                    value={typed}
                    onChange={(event) => setTyped(event.target.value)}
                    onKeyDown={(event) => {
                        if (event.key === "Enter") {
                            event.preventDefault();
                            addTyped();
                        }
                    }}
                    placeholder={say("typed")}
                    aria-label={say("typed")}
                    className="min-w-0 flex-1"
                />
                <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={engine.cleanName(typed) === ""}
                    onClick={addTyped}
                >
                    {say("add")}
                </Button>
            </div>
            <p className={settingType.hint}>{say("sources")}</p>
        </section>
    );
}
