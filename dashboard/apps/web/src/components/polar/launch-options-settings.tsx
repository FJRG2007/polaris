"use client";

/**
 * A person's own arguments and variables for each coding tool. A secret is
 * typed once and never shown again: left blank, the saved one is kept.
 */

import { useState } from "react";
import * as ui from "@polaris/ui";
import * as core from "@polaris/core";
import { Plus, Trash2 } from "lucide-react";
import { sendAction } from "@/lib/poll-fetch";
import * as options from "@/lib/agents/launch-options";
import { useTranslations } from "@/components/i18n/i18n-provider";

interface Row {
    readonly key: number;
    name: string;
    value: string;
    secret: boolean;
    /** A secret already saved: blank keeps it. */
    saved: boolean;
}

let rowKey = 0;

function rowsOf(view: options.LaunchOptionsView | undefined): Row[] {
    return (view?.variables ?? []).map((one) => ({
        key: ++rowKey,
        name: one.name,
        value: one.value ?? "",
        secret: one.secret,
        saved: one.secret
    }));
}

export function LaunchOptionsSettings({
    tools,
    initial,
    readOnly
}: {
    tools: readonly string[];
    initial: readonly options.LaunchOptionsView[];
    readOnly: boolean;
}) {
    const t = useTranslations("polar");
    const toast = ui.useToast();
    const [stored, setStored] = useState(initial);
    const [cli, setCli] = useState(tools[0] ?? "");
    const of = (id: string, list = stored) => list.find((one) => one.cli === id);
    const [args, setArgs] = useState(() => of(cli)?.args ?? "");
    const [rows, setRows] = useState<Row[]>(() => rowsOf(of(cli)));
    const [busy, setBusy] = useState(false);
    if (!cli) return null;

    const pick = (next: string) => {
        setCli(next);
        setArgs(of(next)?.args ?? "");
        setRows(rowsOf(of(next)));
    };
    const change = (key: number, patch: Partial<Row>) =>
        setRows((current) => current.map((row) => (row.key === key ? { ...row, ...patch } : row)));

    const problem = options.argumentsProblem(args);
    const input = {
        cli,
        args: args.trim(),
        variables: rows.map((row) => ({
            name: row.name.trim(),
            value: row.saved && row.value === "" ? null : row.value,
            secret: row.secret
        }))
    };
    const valid = options.launchOptionsSchema.safeParse(input).success;
    const badName = (name: string) =>
        name.trim() !== "" && !options.launchVariableSchema.shape.name.safeParse(name).success;

    const save = async () => {
        if (!valid || busy) return;
        setBusy(true);
        const answer = await sendAction<{ options?: options.LaunchOptionsView }>(
            "/api/polar/code/launch-options",
            input
        ).catch(() => null);
        setBusy(false);
        const saved = answer?.options;
        if (!saved) {
            toast.show({ title: t("settings.launch.failed") });
            return;
        }
        const next = [...stored.filter((one) => one.cli !== saved.cli), saved];
        setStored(next);
        setArgs(saved.args);
        setRows(rowsOf(saved));
        toast.show({ title: t("settings.launch.saved") });
    };

    return (
        <section className="flex flex-col gap-2">
            <div className="min-w-0">
                <h2 className="text-sm font-medium text-foreground">{t("settings.launch.title")}</h2>
                <p className="text-xs text-muted-foreground">{t("settings.launch.intro")}</p>
            </div>
            <form
                className="flex min-w-0 flex-col gap-3 rounded-md border border-border p-3"
                onSubmit={(event) => {
                    event.preventDefault();
                    void save();
                }}
            >
                <ui.Select
                    value={cli}
                    onValueChange={pick}
                    aria-label={t("settings.launch.tool")}
                    options={tools.map((id) => ({
                        value: id,
                        label: core.agentCliById(id)?.label ?? id
                    }))}
                    className="w-full sm:w-60"
                />
                <label className="flex min-w-0 flex-col gap-1 text-xs text-muted-foreground">
                    {t("settings.launch.args")}
                    <ui.Input
                        value={args}
                        maxLength={options.LAUNCH_ARGS_MAX}
                        disabled={readOnly}
                        placeholder="--verbose"
                        aria-invalid={problem !== null}
                        onChange={(event) => setArgs(event.target.value)}
                        className="min-w-0 font-mono"
                    />
                </label>
                {problem ? (
                    <p role="alert" className="break-all text-xs text-danger-ink">
                        {t(`settings.launch.problems.${problem.kind}`, {
                            argument: problem.argument
                        })}
                    </p>
                ) : null}
                {rows.map((row) => (
                    <div key={row.key} className="flex min-w-0 flex-wrap items-center gap-2">
                        <ui.Input
                            value={row.name}
                            disabled={readOnly || row.saved}
                            aria-label={t("settings.launch.name")}
                            placeholder={t("settings.launch.name")}
                            aria-invalid={badName(row.name)}
                            onChange={(event) => change(row.key, { name: event.target.value })}
                            className="w-full min-w-0 font-mono sm:w-48"
                        />
                        <ui.Input
                            type={row.secret ? "password" : "text"}
                            autoComplete="off"
                            value={row.value}
                            disabled={readOnly}
                            aria-label={t("settings.launch.value")}
                            placeholder={t(
                                row.saved ? "settings.launch.kept" : "settings.launch.value"
                            )}
                            onChange={(event) => change(row.key, { value: event.target.value })}
                            className="min-w-0 flex-1 font-mono"
                        />
                        <label className="flex min-h-6 items-center gap-1.5 text-xs text-muted-foreground">
                            <ui.Checkbox
                                checked={row.secret}
                                // A saved secret cannot be turned back into a value to read.
                                disabled={readOnly || row.saved}
                                onChange={(event) =>
                                    change(row.key, { secret: event.target.checked })
                                }
                            />
                            {t("settings.launch.secret")}
                        </label>
                        <ui.Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            disabled={readOnly}
                            aria-label={t("settings.launch.remove", { name: row.name })}
                            onClick={() =>
                                setRows((current) => current.filter((one) => one.key !== row.key))
                            }
                        >
                            <Trash2 className="size-4" aria-hidden />
                        </ui.Button>
                    </div>
                ))}
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <ui.Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        disabled={readOnly || rows.length >= options.LAUNCH_VARIABLES_MOST}
                        onClick={() =>
                            setRows((current) => [
                                ...current,
                                { key: ++rowKey, name: "", value: "", secret: false, saved: false }
                            ])
                        }
                    >
                        <Plus className="size-4" aria-hidden />
                        {t("settings.launch.add")}
                    </ui.Button>
                    <ui.Button type="submit" size="sm" disabled={readOnly || busy || !valid}>
                        {t("settings.launch.save")}
                    </ui.Button>
                </div>
            </form>
        </section>
    );
}
