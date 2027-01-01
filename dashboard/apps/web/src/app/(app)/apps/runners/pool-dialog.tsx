"use client";

/**
 * Create a runner pool.
 *
 * The form asks the machine what it can do the moment a server is picked, rather
 * than offering every isolation choice and letting the server reject one at the
 * end. That is the difference between "containers are unavailable on this machine,
 * here is why" and a save button that fails after the operator has filled in
 * everything else. The same answer carries what the machine has, so the number of
 * jobs it offers is one the machine can actually carry - a pool sized past it does
 * not fail here, it fails hours later as a build that ran out of memory.
 *
 * The scope is asked the same way (see scope-field): what it comes to is looked up
 * while the rest of the form is being filled in, because a pool pointed at an
 * account is a promise about repositories nobody has listed.
 *
 * It validates against the same schema the action does, so a value the form
 * accepts is never one the server refuses on shape.
 */

import { useRouter } from "next/navigation";
import { ServerPicker } from "@/components/server-picker";
import { ChevronRight, Plus } from "lucide-react";
import { RunsOnSnippet } from "./runs-on-snippet";
import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { knownRunnerText, runnerText } from "@/lib/runners/words";
import type { RunnerHostReadiness } from "@/lib/runners/runner-service";
import { createRunnerPoolAction } from "./actions";
import { resourceDraft, ResourceFields, toResources } from "./resources-fields";
import { EMPTY_SCOPE, ScopeField, toScope, type ScopeState } from "./scope-field";
import {
    Button,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
    DialogTrigger,
    Input,
    Select,
    useResetOnOpen
} from "@polaris/ui";
import {
    createRunnerPoolSchema,
    runnerContainerLimits,
    runnerVmLimits,
    DEFAULT_RUNNER_LABELS,
    VM_DEFAULT_LABEL,
    LOCAL_SERVER_ID,
    MAX_RUNNER_CONCURRENCY,
    normalizeRunnerLabels,
    type RunnerExhaustedAction,
    type RunnerIsolation,
    type RunnerWindow
} from "@polaris/core";
import * as polls from "./runners-polls";

/** The box Polaris runs on: its own server row when it was enrolled, `local`
 *  when Polaris reaches it only through its container engine - so it runs
 *  contained jobs or none. Every other server is read by the picker. */
export interface LocalServer {
    id: string;
    name: string;
    /** No other server to choose. */
    alone: boolean;
}

/** A limit field is empty when there is no limit of that kind, which is not the
 *  same as zero - zero would mean "may never run". */
function optional(value: string): number | null {
    const trimmed = value.trim();
    return trimmed === "" ? null : Number(trimmed);
}

/** The label of a first pool. Its own, not `self-hosted`, so only a workflow that
 *  names this pool reaches it. */
const CI_POOL_LABEL = "polaris-ci";

/** The labels a form filled in by Polaris may swap as the choice changes; one a
 *  person typed is left alone. */
const PROPOSED_LABELS = [CI_POOL_LABEL, VM_DEFAULT_LABEL, DEFAULT_RUNNER_LABELS.join(", ")];

export function PoolDialog({
    local,
    first = false,
    vm = false
}: {
    local: LocalServer;
    /** No pool exists yet: the form opens filled in as a CI pool on this machine,
     *  so what is left to choose is the repository. */
    first?: boolean;
    /** Opens filled in as a virtual-machine pool: what is left is the server and
     *  the repository. */
    vm?: boolean;
}) {
    const t = useTranslations("runners");
    const router = useRouter();
    const [open, setOpen] = useState(false);
    const [name, setName] = useState("");
    const [serverId, setServerId] = useState("");
    const [scope, setScope] = useState<ScopeState>(EMPTY_SCOPE);
    const [scopeCount, setScopeCount] = useState(0);
    const [labels, setLabels] = useState(DEFAULT_RUNNER_LABELS.join(", "));
    const [maxConcurrent, setMaxConcurrent] = useState("1");
    // Once somebody has set this themselves, picking another server stops
    // overwriting it with what that machine is worth.
    const [touchedConcurrency, setTouchedConcurrency] = useState(false);
    const [isolation, setIsolation] = useState<RunnerIsolation>("container");
    const [advanced, setAdvanced] = useState(false);
    const [perTarget, setPerTarget] = useState("");
    const [minutes, setMinutes] = useState("");
    const [window, setWindow] = useState<RunnerWindow>("month");
    const [jobsPerDay, setJobsPerDay] = useState("");
    const [onExhausted, setOnExhausted] = useState<RunnerExhaustedAction>("pause");
    const [readiness, setReadiness] = useState<RunnerHostReadiness | null>(null);
    const [probing, setProbing] = useState(false);
    const [probeError, setProbeError] = useState<string | null>(null);
    const [resources, setResources] = useState(resourceDraft);
    const [error, setError] = useState<string | null>(null);
    useResetOnOpen(open, () => {
        setName("");
        setServerId("");
        setScope(EMPTY_SCOPE);
        setLabels(DEFAULT_RUNNER_LABELS.join(", "));
        setMaxConcurrent("1");
        setTouchedConcurrency(false);
        setIsolation("container");
        setPerTarget("");
        setMinutes("");
        setWindow("month");
        setJobsPerDay("");
        setOnExhausted("pause");
        setProbeError(null);
        setResources(resourceDraft());
        setError(null);
    });
    const [pending, setPending] = useState(false);

    const server = serverId ? { local: serverId === local.id } : null;
    // Normalized the way the schema will, so the summary and the runs-on line show
    // what the pool will actually register with rather than what was typed.
    const poolLabels = normalizeRunnerLabels(labels.split(","));
    // Named after what it serves when nobody bothered: a pool called "acme/website"
    // beats one called "New pool", and it is still theirs to change under Advanced.
    const proposedName =
        name.trim() || scope.repos[0]?.split("/")[1] || scope.owner || t("dialog.defaultName");
    const draft = {
        serverId,
        name: proposedName,
        scope: toScope(scope),
        labels: labels.split(","),
        maxConcurrent,
        isolation,
        resources: toResources(resources),
        limits: {
            perTargetConcurrent: optional(perTarget),
            minutesBudget: optional(minutes),
            minutesWindow: window,
            jobsPerDay: optional(jobsPerDay),
            onExhausted
        }
    };
    const checked = createRunnerPoolSchema.safeParse(draft);
    // The shared schema's sentences in the reader's words; Zod's own English for
    // anything it did not word itself is replaced by a plain "check this".
    const issue = (field: string): string | null => {
        if (checked.success) return null;
        const message = checked.error.issues.find((entry) => entry.path[0] === field)?.message;
        if (message === undefined) return null;
        return knownRunnerText(t, message) ?? t("dialog.checkValue");
    };

    // Ask the machine what it can offer as soon as one is picked. A stale answer is
    // worse than none, so it is cleared while the next one is being fetched.
    useEffect(() => {
        if (!serverId) return;
        let live = true;
        setProbing(true);
        setReadiness(null);
        setProbeError(null);
        void polls.runnerHost(serverId).then((result) => {
            if (!live) return;
            setProbing(false);
            const machine = result.readiness;
            if (result.error || !machine) {
                setProbeError(result.error ?? t("errors.unreachable"));
                return;
            }
            setReadiness(machine);
            if (!machine.containerEngine && machine.reach === "login") {
                setIsolation((current) => (current === "container" ? "workspace" : current));
            }
            // What the machine is worth, not the smallest number that works. A pool
            // created on a 16-processor box and left at one runner is a box doing a
            // sixteenth of what it was offered for, and nobody goes back to change
            // it. Anything the operator typed themselves is left alone, and the
            // ceiling still applies.
            setMaxConcurrent((current) =>
                touchedConcurrency || Number(current) > machine.recommended
                    ? String(Math.min(Number(current) || 1, machine.recommended))
                    : String(Math.max(1, machine.recommended))
            );
        });
        return () => {
            live = false;
        };
    }, [serverId]);

    const onPreview = useCallback((result: { count: number }) => setScopeCount(result.count), []);

    const containersAvailable =
        readiness !== null && readiness.platform === "linux" && readiness.containerEngine;
    // The local box has no login to give a job a directory under, so a clean
    // workspace is not one of its options rather than a worse one.
    const workspaceAvailable = readiness === null || readiness.reach === "login";
    const isolationOptions = [
        {
            value: "container",
            label: t("dialog.isolation.container"),
            disabled: !containersAvailable
        },
        {
            value: "vm",
            label: t("dialog.isolation.vm"),
            disabled: readiness !== null && readiness.vm !== "ready"
        },
        {
            value: "workspace",
            label: t("dialog.isolation.workspace"),
            disabled: !workspaceAvailable
        }
    ];
    const worth = readiness === null ? null : isolation === "vm" ? readiness.vmRecommended : readiness.recommended;
    const ceiling = worth ?? MAX_RUNNER_CONCURRENCY;
    const overCapacity = worth !== null && Number(maxConcurrent) > worth;
    // Why this server cannot do virtual machines, said as soon as it has answered.
    const vmRefusal =
        isolation !== "vm" || readiness === null
            ? null
            : readiness.vm !== "ready"
              ? t(`vm.${readiness.vm}`)
              : readiness.vmRecommended < 1
                ? t("vm.tooSmall")
                : null;
    // More repositories than slots is normal and is what the queue exists for, but
    // it is worth saying once rather than leaving somebody to notice.
    const spread = scopeCount > Number(maxConcurrent || 1);

    function reset() {
        setName(first ? "ci" : "");
        // One server and nothing to choose: pick it, so the machine is probed while
        // the rest of the form is still being filled in.
        // Never the machine Polaris runs on for virtual machines, which it cannot do.
        setServerId(!vm && (first || local.alone) ? local.id : "");
        setScope(EMPTY_SCOPE);
        setScopeCount(0);
        setLabels(vm ? VM_DEFAULT_LABEL : first ? CI_POOL_LABEL : DEFAULT_RUNNER_LABELS.join(", "));
        setMaxConcurrent("1");
        setTouchedConcurrency(false);
        setIsolation(vm ? "vm" : "container");
        setAdvanced(false);
        setPerTarget("");
        setMinutes("");
        setWindow("month");
        setJobsPerDay("");
        setOnExhausted("pause");
        setReadiness(null);
        setProbeError(null);
        setResources(resourceDraft());
        setError(null);
    }

    /** What is folded away, in one line, so nobody has to open it to find out
     *  whether anything in there needs their attention. */
    function advancedSummary(): string {
        const parts = [
            poolLabels.join(", ") || t("dialog.summary.noLabels"),
            t("dialog.summary.atOnce", { count: Number(maxConcurrent) || 0 }),
            t(`dialog.summary.${isolation === "workspace" ? "directory" : isolation === "vm" ? "vm" : "contained"}`)
        ];
        const limits = [
            perTarget.trim() ? t("dialog.summary.each", { count: perTarget }) : null,
            minutes.trim()
                ? window === "day"
                    ? t("pools.minutesDay", { count: Number(minutes) })
                    : t("pools.minutesMonth", { count: Number(minutes) })
                : null,
            jobsPerDay.trim() ? t("pools.jobsDay", { count: Number(jobsPerDay) }) : null
        ].filter(Boolean);
        parts.push(limits.length > 0 ? limits.join(", ") : t("dialog.summary.noLimits"));
        return parts.join(", ");
    }

    async function submit() {
        if (!checked.success) return;
        setPending(true);
        setError(null);
        const result = await createRunnerPoolAction(draft);
        setPending(false);
        if (result.error) {
            setError(result.error);
            return;
        }
        setOpen(false);
        router.refresh();
    }

    return (
        <Dialog
            open={open}
            onOpenChange={(next) => {
                if (next) reset();
                setOpen(next);
            }}
        >
            <DialogTrigger asChild>
                <Button size="sm" variant={first ? "primary" : "secondary"}>
                    <Plus className="size-4" /> {vm ? t("vm.newPool") : first ? t("pools.makeFirst") : t("dialog.add")}
                </Button>
            </DialogTrigger>
            <DialogContent className="max-h-[85vh] max-w-lg overflow-y-auto overscroll-contain">
                <DialogHeader>
                    <DialogTitle>{t("dialog.title")}</DialogTitle>
                    <DialogDescription>
                        {t.rich("dialog.intro", {
                            code: (chunks) => (
                                <code className="mx-1 font-mono text-xs">{chunks}</code>
                            )
                        })}
                    </DialogDescription>
                </DialogHeader>

                <div className="flex flex-col gap-3">
                    <Field
                        label={t("dialog.runsOn")}
                        error={probeError ? runnerText(t, probeError) : null}
                    >
                        <ServerPicker
                            value={serverId || null}
                            onValueChange={(id) => setServerId(id)}
                            placeholder={t("dialog.pickServer")}
                            fixed={[
                                {
                                    value: local.id,
                                    label: t("dialog.thisMachine", { name: local.name })
                                }
                            ]}
                            filter={
                                local.id === LOCAL_SERVER_ID ? undefined : { exclude: [local.id] }
                            }
                        />
                        <MachineNote
                            probing={probing}
                            readiness={readiness}
                            local={server?.local ?? false}
                        />
                    </Field>

                    {vmRefusal ? <p className="text-sm text-danger">{vmRefusal}</p> : null}

                    <ScopeField state={scope} onChange={setScope} onPreview={onPreview} />

                    {spread ? (
                        <Hint>
                            {t("dialog.spread", {
                                repos: scopeCount,
                                count: Number(maxConcurrent) || 1
                            })}
                        </Hint>
                    ) : null}

                    {/* Everything below is already answered from what the machine
                        reported, so it is folded away - but the summary says what it
                        was answered with, because a default nobody can see is a
                        default nobody can disagree with. */}
                    <div className="rounded-md border border-border/60">
                        <button
                            type="button"
                            onClick={() => setAdvanced((current) => !current)}
                            aria-expanded={advanced}
                            className="flex w-full items-center gap-2 px-3 py-2 text-start text-sm hover:bg-muted/40"
                        >
                            <ChevronRight
                                className={`size-4 shrink-0 transition-transform ${advanced ? "rotate-90" : ""}`}
                            />
                            <span className="font-medium">{t("dialog.advanced")}</span>
                            {advanced ? null : (
                                <span
                                    className="min-w-0 flex-1 truncate text-xs text-muted-foreground"
                                    title={advancedSummary()}
                                >
                                    {advancedSummary()}
                                </span>
                            )}
                        </button>

                        {advanced ? (
                            <div className="flex flex-col gap-3 border-t border-border/60 p-3">
                                <Field label={t("dialog.name")} error={name ? issue("name") : null}>
                                    <Input
                                        value={name}
                                        onChange={(event) => setName(event.target.value)}
                                        placeholder={proposedName}
                                    />
                                </Field>

                                <Field label={t("dialog.labels")} error={issue("labels")}>
                                    <Input
                                        value={labels}
                                        onChange={(event) => setLabels(event.target.value)}
                                    />
                                    <Hint>
                                        {t.rich("dialog.labelsHint", {
                                            code: (chunks) => (
                                                <code className="font-mono text-xs">{chunks}</code>
                                            )
                                        })}
                                    </Hint>
                                </Field>

                                <div className="flex gap-2">
                                    <Field
                                        label={t("dialog.jobsAtOnce")}
                                        error={
                                            overCapacity
                                                ? t("dialog.worthAbout", {
                                                      count: worth ?? 0
                                                  })
                                                : issue("maxConcurrent")
                                        }
                                        className="w-32"
                                    >
                                        <Input
                                            type="number"
                                            min={1}
                                            max={Math.min(ceiling, MAX_RUNNER_CONCURRENCY)}
                                            inputMode="numeric"
                                            value={maxConcurrent}
                                            onChange={(event) => {
                                                setTouchedConcurrency(true);
                                                setMaxConcurrent(event.target.value);
                                            }}
                                        />
                                    </Field>
                                    <Field label={t("dialog.runsIn")} className="flex-1">
                                        <Select
                                            value={isolation}
                                            onValueChange={(value) => {
                                                const next = value as RunnerIsolation;
                                                setIsolation(next);
                                                if (PROPOSED_LABELS.includes(labels)) {
                                                    setLabels(next === "vm" ? VM_DEFAULT_LABEL : CI_POOL_LABEL);
                                                }
                                            }}
                                            options={isolationOptions}
                                            disabled={readiness === null}
                                        />
                                        <IsolationNote
                                            isolation={isolation}
                                            available={containersAvailable}
                                            local={server?.local ?? false}
                                        />
                                    </Field>
                                </div>

                                <div className="flex flex-col gap-2">
                                    <span className="text-sm font-medium">
                                        {t("dialog.limits")}
                                    </span>
                                    <Hint>{t("dialog.limitsHint")}</Hint>

                                    <div className="flex gap-2">
                                        <Field
                                            label={t("dialog.atOnce")}
                                            className="w-28"
                                            error={issue("limits")}
                                        >
                                            <Input
                                                type="number"
                                                min={1}
                                                max={MAX_RUNNER_CONCURRENCY}
                                                inputMode="numeric"
                                                value={perTarget}
                                                placeholder={t("dialog.any")}
                                                onChange={(event) =>
                                                    setPerTarget(event.target.value)
                                                }
                                            />
                                        </Field>
                                        <Field label={t("dialog.minutes")} className="w-28">
                                            <Input
                                                type="number"
                                                min={1}
                                                inputMode="numeric"
                                                value={minutes}
                                                placeholder={t("dialog.any")}
                                                onChange={(event) => setMinutes(event.target.value)}
                                            />
                                        </Field>
                                        <Field label={t("dialog.per")} className="w-28">
                                            <Select
                                                value={window}
                                                onValueChange={(value) =>
                                                    setWindow(value as RunnerWindow)
                                                }
                                                options={[
                                                    { value: "day", label: t("dialog.day") },
                                                    { value: "month", label: t("dialog.month") }
                                                ]}
                                            />
                                        </Field>
                                        <Field label={t("dialog.jobsADay")} className="flex-1">
                                            <Input
                                                type="number"
                                                min={1}
                                                inputMode="numeric"
                                                value={jobsPerDay}
                                                placeholder={t("dialog.any")}
                                                onChange={(event) =>
                                                    setJobsPerDay(event.target.value)
                                                }
                                            />
                                        </Field>
                                    </div>

                                    <Field label={t("dialog.runsOut")}>
                                        <Select
                                            value={onExhausted}
                                            onValueChange={(value) =>
                                                setOnExhausted(value as RunnerExhaustedAction)
                                            }
                                            options={[
                                                {
                                                    value: "pause",
                                                    label: t("dialog.onExhausted.pause")
                                                },
                                                {
                                                    value: "warn",
                                                    label: t("dialog.onExhausted.warn")
                                                }
                                            ]}
                                        />
                                    </Field>
                                </div>
                            </div>
                        ) : null}
                    </div>

                    {isolation === "workspace" ? null : (
                        <ResourceFields
                            draft={resources}
                            onChange={setResources}
                            automatic={
                                readiness === null
                                    ? null
                                    : (isolation === "vm" ? runnerVmLimits : runnerContainerLimits)(
                                          readiness.resources,
                                          Number(maxConcurrent) || 1
                                      )
                            }
                        />
                    )}

                    <RunsOnSnippet labels={poolLabels} />

                    {error ? <p className="text-sm text-danger">{error}</p> : null}

                    <div className="mt-1 flex justify-end">
                        <Button
                            onClick={() => void submit()}
                            disabled={
                                pending ||
                                !checked.success ||
                                probing ||
                                overCapacity ||
                                scopeCount === 0
                            }
                        >
                            {pending ? t("dialog.creating") : t("dialog.create")}
                        </Button>
                    </div>
                </div>
            </DialogContent>
        </Dialog>
    );
}

function Field({
    label,
    error,
    className,
    children
}: {
    label: string;
    error?: string | null;
    className?: string;
    children: React.ReactNode;
}) {
    return (
        <label className={`flex flex-col gap-1 text-sm ${className ?? ""}`}>
            {label}
            {children}
            {error ? <span className="text-xs text-danger">{error}</span> : null}
        </label>
    );
}

function Hint({ children }: { children: React.ReactNode }) {
    return <span className="text-xs text-muted-foreground">{children}</span>;
}

/** What the machine turned out to be, and what it has. Shown because it decides
 *  both choices below it, and because "why can I not pick containers" and "why
 *  only two jobs" both need an answer on screen. */
function MachineNote({
    probing,
    readiness,
    local
}: {
    probing: boolean;
    readiness: RunnerHostReadiness | null;
    local: boolean;
}) {
    const t = useTranslations("runners");
    if (probing) return <Hint>{t("machine.asking")}</Hint>;
    if (!readiness) return null;
    if (readiness.unsupported)
        return <span className="text-xs text-danger">{runnerText(t, readiness.unsupported)}</span>;
    return (
        <Hint>
            {t("machine.platform", {
                platform: readiness.platform,
                arch: readiness.arch,
                engine: readiness.containerEngine ? "yes" : local ? "local" : "login"
            })}{" "}
            {runnerText(t, readiness.capacityNote)}
        </Hint>
    );
}

function IsolationNote({
    isolation,
    available,
    local
}: {
    isolation: RunnerIsolation;
    available: boolean;
    local: boolean;
}) {
    const t = useTranslations("runners");
    if (isolation === "container") return <Hint>{t("dialog.isolationNotes.container")}</Hint>;
    if (isolation === "vm") return <Hint>{t("dialog.isolationNotes.vm")}</Hint>;
    if (local) return <Hint>{t("dialog.isolationNotes.localOnly")}</Hint>;
    return (
        <Hint>
            {t("dialog.isolationNotes.workspace")}
            {available ? "" : ` ${t("dialog.isolationNotes.addEngine")}`}
        </Hint>
    );
}
