"use client";

/**
 * The automation editor: one graph, drawn either on the canvas or as the list
 * view - "When" (triggers), the steps in order with If branches nested, and
 * "Always, at the end". The graph is the one source of truth; the list view
 * edits a `ListFlow` turned back into the graph with `graphFromList` (notes and
 * positions kept), the same pure functions the tests round-trip. On a phone
 * the canvas is for looking and the list view is the editor.
 */

import Link from "next/link";
import { useRouter } from "next/navigation";
import {
    useRef,
    useMemo,
    useState,
    Fragment,
    useEffect,
    createContext,
    useContext,
    useCallback,
    useTransition,
    type ReactNode
} from "react";
import * as polls from "../automations-polls";
import {
    ArrowDown,
    ArrowLeft,
    ArrowUp,
    Check,
    FlaskConical,
    GitCompare,
    History,
    Pencil,
    Play,
    Plus,
    Trash2,
    Sparkles,
    Film,
    Moon,
    Sun,
    BedDouble,
    House,
    PartyPopper,
    Coffee,
    X
} from "lucide-react";
import {
    cn,
    Button,
    Checkbox,
    ConfirmDeleteDialog,
    Badge,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogTitle,
    Input,
    PageHeader,
    SegmentedControl,
    Select,
    Skeleton,
    Switch,
    Textarea,
    isDirty,
    useToast,
    type SelectOption,
    useResetOnOpen
} from "@polaris/ui";
import { useOptimisticToggle } from "@polaris/ui";
import * as core from "@polaris/core";
import type { SecretSummary } from "@/lib/automations/secrets";
import { useLocale, useTranslations } from "@/components/i18n/i18n-provider";
import type { AutomationDetail } from "@/lib/automations/service";
import {
    deleteAutomationAction,
    getAutomationAction,
    compareVersionsAction,
    renameVersionAction,
    listVersionsAction,
    publishAction,
    restoreVersionAction,
    startPartialRunAction,
    startTestRunAction,
    runNowAction,
    appWarningsAction,
    saveDraftAction,
    setLocalNetworkAction,
    updateSettingsAction,
    setSceneAction
} from "../actions";
import { useWide } from "@polaris/ui/automation-blocks";
import { useDraftHistory } from "@polaris/ui/automation-history";
import type {
    ComparedNode,
    RunDetail,
    VersionComparison,
    VersionRow
} from "@/lib/automations/history";
import { CanvasEditor, Palette, nodeLabel } from "./canvas-editor";
import { IssuesPanel, nodeIssues } from "./issues-panel";
import { EditorGraphProvider, ReferenceScope } from "./references";
import {
    LoadFailed,
    RowsSkeleton,
    Section,
    NodeIcon,
    StatusChip,
    nodeHint,
    nodeTitle,
    portLabel,
    useCachedAction,
    automationDepartures,
    useRunError,
    when
} from "../shared";
import { NodeFields, configValid, newNode } from "./node-fields";
import { TestRunStarted } from "./webhook-fields";
import { FailureFields, WhenFields } from "./flow-fields";
import { isTriggerType, pickedNode } from "./node-catalog";
import { StepAdvanced } from "./step-advanced";
import { StepPanel, StepSelectionContext } from "./step-panel";
import { AdvancedBox } from "./advanced-box";
import { TestInputDialog } from "./test-input-dialog";
import { HistoryButtons, SilentChange, useHistoryKeys } from "./history-controls";
import {
    canPublish,
    editorState,
    hasUnpublishedChanges,
    lastStepByNode,
    stepFailed
} from "./editor-state";
import { AppSlotView } from "@/components/app-extensions/installed-client";
import { AssistPrepare, PolarAssist } from "../polar-assist";
import { PolarHere } from "@/components/polar/polar-here";
import { usePolarChanges } from "@/lib/polar/tool-changes";
import { usePolarContext } from "@/components/polar/polar-state";

/** The list it belongs in: narrowed to the app and the thing of it that made it. */
function listHref(detail: Pick<AutomationDetail, "origin" | "originRef"> | undefined): string {
    return detail?.origin
        ? core.automationsListHref(detail.origin, detail.originRef)
        : core.AUTOMATIONS_LIST_PATH;
}

export function AutomationEditor({ id }: { id: string }) {
    const t = useTranslations("automations");
    const { data, error, refresh, replace } = useCachedAction(`polaris.automations.one.${id}`, () =>
        getAutomationAction(id)
    );

    return (
        <div className="space-y-6">
            <Link
                data-swipe-back
                href={listHref(data?.automation)}
                className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
            >
                <ArrowLeft className="size-4 shrink-0" aria-hidden="true" />
                {t("editor.back")}
            </Link>
            {error !== null && !data ? (
                <LoadFailed
                    message={error || t("list.loadFailed")}
                    onRetry={() => void refresh()}
                />
            ) : !data ? (
                <>
                    <Skeleton className="h-7 w-64" />
                    <RowsSkeleton rows={5} />
                </>
            ) : (
                <Loaded
                    key={data.automation.id}
                    detail={data.automation}
                    secrets={data.secrets}
                    onChanged={() => void refresh()}
                    onStored={(graph) =>
                        replace((current) => ({
                            ...current,
                            automation: { ...current.automation, draft: graph }
                        }))
                    }
                />
            )}
        </div>
    );
}

type View = "simple" | "canvas" | "list";
// A new key with the simple view: an earlier "list" choice must not hide the new default.
const VIEW_KEY = "polaris.automations.view.v2";

function readView(): View | null {
    try {
        const value = localStorage.getItem(VIEW_KEY);
        return value === "simple" || value === "canvas" || value === "list" ? value : null;
    } catch {
        return null;
    }
}

/**
 * Whether the installed app's simple editor can be offered for this graph:
 * only its own nodes (and "Run by hand"), with nothing but "when any fires".
 * What it can show of those is its own to say (`onUnsupported`).
 */
function builderCanShow(graph: core.AutomationGraph, app: string): boolean {
    return (
        graph.when.kind === "any" &&
        graph.nodes.every(
            (node) => node.type === "core.manual" || core.nodeTypeApp(node.type) === app
        )
    );
}

/** The list view's edits, back onto the graph: notes stay, positions travel on the nodes, and a new step gets a free spot. */
function withList(graph: core.AutomationGraph, flow: core.ListFlow): core.AutomationGraph {
    return core.placeNew({ ...core.graphFromList(flow), notes: graph.notes });
}

/** The newest test run, refetched while it is still going. */
function useTestRun(runId: string | null): RunDetail | null {
    const [run, setRun] = useState<RunDetail | null>(null);
    useEffect(() => {
        if (!runId) return setRun(null);
        let stopped = false;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const controller = new AbortController();
        const load = async () => {
            const answer = await polls.run(runId, controller.signal).catch(() => null);
            if (stopped) return;
            if (answer?.ok) setRun(answer.run);
            if (!answer?.ok || !core.runFinished(answer.run.status)) timer = setTimeout(load, 1500);
        };
        void load();
        return () => {
            stopped = true;
            controller.abort();
            clearTimeout(timer);
        };
    }, [runId]);
    return run;
}

function Loaded({
    detail,
    secrets,
    onChanged,
    onStored
}: {
    detail: AutomationDetail;
    secrets: SecretSummary[];
    onChanged: () => void;
    onStored: (graph: core.AutomationGraph) => void;
}) {
    const t = useTranslations("automations");
    const toast = useToast();
    const router = useRouter();
    const wide = useWide("(min-width: 768px)");
    const initial = useMemo(() => core.layoutGraph(detail.draft), [detail.draft]);
    const draft = useDraftHistory<core.AutomationGraph>(initial);
    const graph = draft.value ?? initial;
    const [saved, setSaved] = useState(() => JSON.stringify(initial));
    const shown = useRef(initial);
    useEffect(() => {
        if (shown.current === initial) return;
        shown.current = initial;
        const next = JSON.stringify(initial);
        const current = JSON.stringify(graph);
        if (current === saved && current !== next) draft.reset(initial);
        setSaved(next);
    }, [initial]);
    const [pending, start] = useTransition();
    const [deleting, setDeleting] = useState(false);
    const [versionsOpen, setVersionsOpen] = useState(false);
    const [lan, setLan] = useOptimisticToggle(
        detail.allowLocalNetwork,
        (next) => setLocalNetworkAction(detail.id, next),
        {
            onSaved: (next) =>
                toast.show({
                    title: next ? t("editor.localNetworkOn") : t("editor.localNetworkOff")
                })
        }
    );
    const [chosen, setChosen] = useState<View | null>(null);
    const [testRunId, setTestRunId] = useState<string | null>(detail.lastTestRunId);
    const [testOpen, setTestOpen] = useState(false);
    const [selected, setSelected] = useState<string | null>(null);
    /** Which block a step under several was opened from. */
    const [openedIn, setOpenedIn] = useState<OpenedIn | null>(null);
    const [slot, setSlot] = useState<HTMLElement | null>(null);
    const beside = useWide("(min-width: 1024px)");
    const testRun = useTestRun(testRunId);
    const reading = useMemo(() => core.readList(graph), [graph]);
    const flow = reading.flow;
    const shared = useMemo(
        () => (flow ? core.sharedListNodes(flow) : new Map<string, number>()),
        [flow]
    );
    const dirty = JSON.stringify(graph) !== saved;
    const readOnly = !detail.canEdit;
    const [name, setName] = useState(detail.name);
    const [naming, setNaming] = useState<string | null>(null);
    useEffect(() => setName(detail.name), [detail.name]);
    // Polar knows which automation this is without it being written in the chat.
    usePolarContext({ record: { kind: "automation", id: detail.id, name: detail.name } });

    /** Saves a new name at once, shown before the answer and put back when it is refused. */
    const rename = async (next: string): Promise<void> => {
        const parsed = core.automationSettingsSchema.shape.name.safeParse(next);
        if (!parsed.success || parsed.data === name) return;
        const before = name;
        setName(parsed.data);
        const answer = await updateSettingsAction(detail.id, {
            name: parsed.data,
            description: detail.description,
            mode: detail.mode,
            maxRuns: detail.maxRuns,
            rateLimit: detail.rateLimit
        });
        if (!answer.ok) {
            setName(before);
            toast.show({ title: answer.error });
            return;
        }
        onChanged();
    };

    // A new automation is created unnamed; its first trigger names it until somebody does.
    const onAdded = (type: string) => {
        if (!readOnly && detail.unnamed && name === detail.name && isTriggerType(type))
            void rename(nodeTitle(t, type));
    };
    const networkRow = (
        <section className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 flex-1">
                <p className="text-sm font-medium">{t("editor.localNetwork")}</p>
                <p className="text-xs text-muted-foreground">
                    {detail.localNetworkRefusal === "orgAdminOnly"
                        ? t("editor.localNetworkOrgAdminOnly")
                        : detail.localNetworkRefusal === "instanceAdminOnly"
                          ? t("editor.localNetworkInstanceAdminOnly")
                          : t("editor.localNetworkHint")}
                </p>
            </div>
            <Switch
                checked={lan}
                disabled={readOnly || detail.localNetworkRefusal !== null}
                aria-label={t("editor.localNetwork")}
                onChange={setLan}
            />
        </section>
    );
    const nameValid =
        naming !== null && core.automationSettingsSchema.shape.name.safeParse(naming).success;

    useEffect(() => setChosen(readView()), []);
    const builder = detail.builder?.slot.bundle ? detail.builder : null;
    const [refused, setRefused] = useState(false);
    /** The node the simple view said it cannot show. */
    const [refusedNode, setRefusedNode] = useState<string | null>(null);
    /** The node the canvas opens on, when a notice sent somebody to it. */
    const [focused, setFocused] = useState<string | null>(null);
    const simpleFits = builder !== null && !refused && builderCanShow(graph, builder.app);
    // Where it starts is decided as it opens, so an edit never swaps the view under somebody.
    const [opensSimple] = useState(() => builder !== null && builderCanShow(initial, builder.app));
    // The simple editor where it can show the graph, else the step list; the canvas is chosen.
    const wanted: View = chosen ?? (opensSimple ? "simple" : "list");
    const view: View =
        wanted === "simple" && simpleFits
            ? "simple"
            : !flow || wanted === "canvas"
              ? "canvas"
              : "list";
    const beyondSimple =
        builder !== null &&
        !simpleFits &&
        graph.nodes.some((node) => core.nodeTypeApp(node.type) === builder.app);
    // The node a notice names: why the list, or else the simple view, cannot show this.
    const listBlocker = reading.blocker;
    const simpleBlocker = beyondSimple
        ? (refusedNode ??
          graph.nodes.find(
              (node) => node.type !== "core.manual" && core.nodeTypeApp(node.type) !== builder?.app
          )?.id ??
          null)
        : null;
    const reasonName = (id: string | null) => {
        const node = graph.nodes.find((entry) => entry.id === id);
        return node ? (node.alias ?? nodeLabel(t, node)) : null;
    };
    const openOnCanvas = (id: string) => {
        setFocused(id);
        choose("canvas");
    };
    const notice = (words: string, node: string | null) => (
        <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <p className="min-w-0 break-words">{words}</p>
            {node && view !== "canvas" ? (
                <Button variant="outline" size="sm" onClick={() => openOnCanvas(node)}>
                    {t("canvas.openOnCanvas")}
                </Button>
            ) : null}
            {node && view === "canvas" && focused !== node ? (
                <Button variant="outline" size="sm" onClick={() => setFocused(node)}>
                    {t("canvas.showStep")}
                </Button>
            ) : null}
        </div>
    );
    const choose = (next: View) => {
        setChosen(next);
        try {
            localStorage.setItem(VIEW_KEY, next);
        } catch {
            // The choice is only kept for this visit.
        }
    };

    const samples = useMemo(() => {
        const out: Record<string, unknown> = {};
        for (const step of testRun?.steps ?? [])
            if (step.output !== null && step.output !== undefined) out[step.nodeId] = step.output;
        return out;
    }, [testRun]);
    const stepsByNode = useMemo(() => lastStepByNode(testRun?.steps ?? []), [testRun]);
    const runError = useRunError();
    const testError = testRun
        ? runError(testRun.error ?? testRun.steps.find((step) => step.error)?.error ?? null)
        : null;
    const states = useMemo(() => {
        if (!testRun) return undefined;
        const out: Record<string, string> = {};
        for (const step of testRun.steps) out[step.nodeId] = step.status;
        return out;
    }, [testRun]);

    useEffect(() => {
        if (!dirty) return;
        const warn = (event: BeforeUnloadEvent) => event.preventDefault();
        window.addEventListener("beforeunload", warn);
        return () => window.removeEventListener("beforeunload", warn);
    }, [dirty]);

    // What the app behind the automation warns about across its siblings - a
    // ring of automations setting each other off - asked a moment after the
    // last edit rather than on every key.
    const [appWarnings, setAppWarnings] = useState<{ node?: string; text: string }[]>([]);
    useEffect(() => {
        if (readOnly || !detail.origin) return;
        let current = true;
        const timer = setTimeout(() => {
            void appWarningsAction(detail.id, graph).then((found) => {
                if (current) setAppWarnings(found);
            });
        }, 800);
        return () => {
            current = false;
            clearTimeout(timer);
        };
    }, [graph, detail.id, detail.origin, readOnly]);

    // Checked as you edit, as the server checks it on save and publish.
    const issues = useMemo(
        () => [
            ...core.automationIssues(graph, { automationId: detail.id }),
            ...appWarnings.map(
                (warning): core.AutomationIssue => ({
                    severity: "warning",
                    code: "appWarning",
                    text: warning.text,
                    ...(warning.node ? { node: warning.node } : {})
                })
            )
        ],
        [graph, detail.id, appWarnings]
    );
    const publishBlocked = useMemo(
        () =>
            core.blockingIssues(
                core.automationIssues(graph, { automationId: detail.id, forPublish: true })
            ).length > 0,
        [graph, detail.id]
    );
    const titleOf = useCallback(
        (id: string) =>
            nodeLabel(
                t,
                graph.nodes.find((node) => node.id === id)
            ),
        [t, graph]
    );
    const issuesByNode = useMemo(() => nodeIssues(t, issues, titleOf), [t, issues, titleOf]);

    const save = useCallback(async (): Promise<boolean> => {
        const answer = await saveDraftAction(detail.id, graph);
        if (!answer.ok) {
            toast.show({ title: answer.error });
            return false;
        }
        setSaved(JSON.stringify(graph));
        onStored(graph);
        return true;
    }, [detail.id, graph, onStored, toast]);

    const act = (work: () => Promise<void>) => start(work);

    // Polar changes the saved draft: unsaved edits are saved before it is asked
    // (`AssistPrepare`), and the canvas refetches once its change lands.
    usePolarChanges((change) => {
        if (change.automationId === detail.id) onChanged();
    });
    const prepare = useCallback(
        async () => readOnly || !dirty || (await save()),
        [readOnly, dirty, save]
    );

    useEffect(() => {
        if (readOnly) return;
        const onKey = (event: KeyboardEvent) => {
            if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
                event.preventDefault();
                if (dirty)
                    start(
                        async () =>
                            void ((await save()) && toast.show({ title: t("editor.saved") }))
                    );
            }
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [dirty, readOnly, save, t, toast]);
    useHistoryKeys(!readOnly, draft.undo, draft.redo);

    const update = (change: Partial<core.ListFlow>) =>
        flow &&
        draft.change((current) => withList(current, { ...flow, ...change }), { group: true });
    const hasManual = graph.nodes.some((node) => node.type === "core.manual");
    // Offered where there is something to press: run by hand, with a Places step.
    const sceneable =
        hasManual && graph.nodes.some((node) => (detail.sceneSteps ?? []).includes(node.type));
    const storedScene = useMemo(
        () =>
            detail.sceneIcon === null
                ? null
                : core.sceneSchema.parse({
                      icon: detail.sceneIcon,
                      color: detail.sceneColor ?? core.SCENE_COLORS[0]
                  }),
        [detail.sceneIcon, detail.sceneColor]
    );
    const [scene, setScene] = useState(storedScene);
    useEffect(() => setScene(storedScene), [storedScene]);
    /** Shown before the answer, put back when it is refused. */
    const markScene = async (next: core.Scene | null): Promise<void> => {
        const before = scene;
        setScene(next);
        const answer = await setSceneAction(detail.id, next);
        if (!answer.ok) {
            setScene(before);
            toast.show({ title: answer.error });
            return;
        }
        onChanged();
    };
    const sceneRow =
        sceneable || scene !== null ? (
            <ScenePicker
                scene={scene}
                waiting={!detail.published || !detail.enabled}
                disabled={readOnly}
                onChange={(next) => void markScene(next)}
            />
        ) : null;
    const differs = core.draftDiffers(graph, detail.publishedVersion?.graph ?? null);
    const stateInput = {
        published: detail.published,
        enabled: detail.enabled,
        draftDiffers: differs,
        unsaved: dirty
    };
    const state = editorState(stateInput);
    const unpublished = hasUnpublishedChanges(stateInput);
    const triggerChoices = core.triggerNodes(graph).map((node) => ({
        id: node.id,
        label: nodeLabel(t, node)
    }));
    const testing =
        testRun !== null && !core.runFinished(testRun.status) && testRun.id === testRunId;

    const panel = useMemo(
        () => ({
            selected,
            select: setSelected,
            slot,
            beside,
            steps: stepsByNode,
            runId: testRun?.id ?? null
        }),
        [selected, slot, beside, stepsByNode, testRun?.id]
    );
    const editorGraph = useMemo(
        () => ({
            graph,
            samples,
            label: (nodeId: string) =>
                nodeLabel(
                    t,
                    graph.nodes.find((node) => node.id === nodeId)
                )
        }),
        [graph, samples, t]
    );

    return (
        <SilentChange.Provider value={draft.silently}>
            <AssistPrepare value={prepare}>
                <EditorGraphProvider value={editorGraph}>
                    <TestRunStarted.Provider value={setTestRunId}>
                        {naming !== null ? (
                            <form
                                className="mb-5 flex min-w-0 flex-wrap items-center gap-2"
                                onSubmit={(event) => {
                                    event.preventDefault();
                                    if (!nameValid) return;
                                    setNaming(null);
                                    void rename(naming);
                                }}
                            >
                                <Input
                                    autoFocus
                                    className="min-w-0 flex-1 sm:max-w-md"
                                    value={naming}
                                    maxLength={core.AUTOMATION_LIMITS.nameLength}
                                    aria-label={t("create.name")}
                                    onChange={(event) => setNaming(event.target.value)}
                                    onKeyDown={(event) => {
                                        if (event.key === "Escape") setNaming(null);
                                    }}
                                />
                                <Button
                                    type="submit"
                                    size="sm"
                                    disabled={!nameValid}
                                    aria-disabled={!nameValid}
                                >
                                    <Check aria-hidden="true" />
                                    {t("editor.renameSave")}
                                </Button>
                                <Button
                                    type="button"
                                    size="sm"
                                    variant="ghost"
                                    onClick={() => setNaming(null)}
                                >
                                    {t("create.cancel")}
                                </Button>
                            </form>
                        ) : null}
                        <PageHeader
                            title={name}
                            description={detail.description || undefined}
                            actions={
                                readOnly ? undefined : (
                                    <div className="flex flex-wrap gap-2">
                                        {naming === null ? (
                                            <Button
                                                variant="ghost"
                                                size="icon-sm"
                                                className="self-center"
                                                aria-label={t("editor.rename")}
                                                title={t("editor.rename")}
                                                onClick={() => setNaming(name)}
                                            >
                                                <Pencil aria-hidden="true" />
                                            </Button>
                                        ) : null}
                                        {dirty ? (
                                            <span className="self-center text-xs text-muted-foreground">
                                                {t("editor.unsaved")}
                                            </span>
                                        ) : null}
                                        <Button
                                            variant="outline"
                                            disabled={!dirty || pending}
                                            onClick={() =>
                                                act(
                                                    async () =>
                                                        void (
                                                            (await save()) &&
                                                            toast.show({ title: t("editor.saved") })
                                                        )
                                                )
                                            }
                                        >
                                            {t("editor.save")}
                                        </Button>
                                        <Button
                                            variant="outline"
                                            disabled={pending || testing}
                                            title={t("canvas.testHint")}
                                            onClick={() =>
                                                act(async () => {
                                                    // The dialog reads the saved draft's trigger, so save first.
                                                    if (dirty && !(await save())) return;
                                                    setTestOpen(true);
                                                })
                                            }
                                        >
                                            <FlaskConical aria-hidden="true" />
                                            {testing ? t("canvas.testing") : t("canvas.test")}
                                        </Button>
                                        <Button
                                            disabled={
                                                pending || publishBlocked || !canPublish(stateInput)
                                            }
                                            title={
                                                publishBlocked
                                                    ? t("issues.publishBlocked")
                                                    : !canPublish(stateInput)
                                                      ? t("editorState.nothingToPublish")
                                                      : undefined
                                            }
                                            onClick={() =>
                                                act(async () => {
                                                    if (dirty && !(await save())) return;
                                                    const answer = await publishAction(detail.id);
                                                    toast.show({
                                                        title: answer.ok
                                                            ? t("editor.published")
                                                            : answer.error
                                                    });
                                                    if (answer.ok) onChanged();
                                                })
                                            }
                                        >
                                            {unpublished
                                                ? t("editorState.publishChanges")
                                                : t("editor.publish")}
                                        </Button>
                                        <Button
                                            variant="secondary"
                                            disabled={pending || !detail.published || !hasManual}
                                            title={
                                                !hasManual
                                                    ? t("editor.noManual")
                                                    : !detail.published
                                                      ? t("list.notPublished")
                                                      : undefined
                                            }
                                            onClick={() =>
                                                act(async () => {
                                                    const answer = await runNowAction(detail.id);
                                                    toast.show({
                                                        title: answer.ok
                                                            ? t("editor.runStarted")
                                                            : answer.error
                                                    });
                                                })
                                            }
                                        >
                                            <Play aria-hidden="true" />
                                            {t("editor.runNow")}
                                        </Button>
                                        <PolarHere
                                            about={{
                                                kind: "automation",
                                                id: detail.id,
                                                name: detail.name
                                            }}
                                            prepare={prepare}
                                            disabled={pending}
                                        />
                                        <Button
                                            variant="ghost"
                                            size="icon"
                                            aria-label={t("editor.delete")}
                                            title={t("editor.delete")}
                                            onClick={() => setDeleting(true)}
                                        >
                                            <Trash2 aria-hidden="true" />
                                        </Button>
                                    </div>
                                )
                            }
                        />
                        <div className="flex flex-wrap items-center gap-2">
                            <Badge
                                variant={
                                    state === "draft" || state === "paused"
                                        ? "neutral"
                                        : state === "live"
                                          ? "success"
                                          : "warning"
                                }
                                title={t("editorState.stateLabel")}
                            >
                                {t(`editorState.${state}`)}
                            </Badge>
                            {detail.publishedVersion ? (
                                <span className="min-w-0 truncate text-xs text-muted-foreground">
                                    {differs
                                        ? t("versions.draftDiffers", {
                                              number: detail.publishedVersion.number
                                          })
                                        : t("versions.draftSame", {
                                              number: detail.publishedVersion.number
                                          })}
                                </span>
                            ) : null}
                            <Button variant="ghost" size="sm" onClick={() => setVersionsOpen(true)}>
                                <History aria-hidden="true" />
                                {t("versions.title")}
                            </Button>
                            {testRun ? (
                                <Link
                                    href={`/automations/runs/${testRun.id}`}
                                    className="inline-flex min-w-0 items-center gap-2 text-xs text-muted-foreground hover:text-foreground"
                                >
                                    <span className="truncate">{t("canvas.lastTest")}</span>
                                    <StatusChip status={testRun.status} />
                                    {testError ? <span className="truncate">{testError}</span> : null}
                                </Link>
                            ) : null}
                            <div className="ms-auto flex min-w-0 flex-wrap items-center justify-end gap-2">
                                {!readOnly ? (
                                    <HistoryButtons
                                        canUndo={draft.canUndo}
                                        canRedo={draft.canRedo}
                                        undo={draft.undo}
                                        redo={draft.redo}
                                    />
                                ) : null}
                                <SegmentedControl
                                    size="sm"
                                    value={view}
                                    onValueChange={choose}
                                    aria-label={t("canvas.view")}
                                    options={[
                                        ...(builder
                                            ? [
                                                  {
                                                      value: "simple" as const,
                                                      label: t("canvas.viewSimple"),
                                                      disabled: !simpleFits,
                                                      title: !simpleFits
                                                          ? t("canvas.simpleUnavailable")
                                                          : undefined
                                                  }
                                              ]
                                            : []),
                                        { value: "canvas", label: t("canvas.viewCanvas") },
                                        {
                                            value: "list",
                                            label: t("canvas.viewList"),
                                            disabled: !flow,
                                            title: listBlocker
                                                ? t("canvas.listUnavailableAt", {
                                                      name: reasonName(listBlocker.node) ?? "?"
                                                  })
                                                : undefined
                                        }
                                    ]}
                                />
                            </div>
                        </div>
                        {readOnly ? (
                            <p className="text-sm text-muted-foreground">{t("editor.readOnly")}</p>
                        ) : null}
                        {!readOnly ? (
                            <p
                                role="status"
                                className={`rounded-md border px-3 py-2 text-sm ${
                                    state === "liveChanged"
                                        ? "border-warning-edge bg-warning-soft text-warning-ink"
                                        : "border-border bg-muted text-muted-foreground"
                                }`}
                            >
                                {state === "live" || state === "liveChanged"
                                    ? t("editorState.bannerLive")
                                    : state === "paused"
                                      ? t("editorState.bannerPaused")
                                      : t("editorState.bannerDraft")}
                            </p>
                        ) : null}
                        {listBlocker
                            ? notice(
                                  t(listBlocker.join ? "canvas.listJoin" : "canvas.listUnavailableAt", {
                                      name: reasonName(listBlocker.node) ?? "?"
                                  }),
                                  listBlocker.node
                              )
                            : null}
                        {beyondSimple && !listBlocker
                            ? notice(
                                  reasonName(simpleBlocker)
                                      ? t("canvas.simpleUnavailableAt", {
                                            name: reasonName(simpleBlocker)!
                                        })
                                      : t("canvas.simpleUnavailable"),
                                  simpleBlocker
                              )
                            : null}
                        {!readOnly ? <IssuesPanel issues={issues} title={titleOf} /> : null}
                        {view === "canvas" && !wide && !readOnly ? (
                            <p className="text-xs text-muted-foreground">{t("canvas.phoneReadOnly")}</p>
                        ) : null}

                        {view === "simple" && builder ? (
                            <AppSlotView
                                slot={{
                                    ...builder.slot,
                                    props: {
                                        graph,
                                        setGraph: (next: core.AutomationGraph) =>
                                            draft.change(() => core.placeNew(next), { group: true }),
                                        disabled: readOnly,
                                        onUnsupported: (node?: string | null) => {
                                            setRefused(true);
                                            setRefusedNode(node ?? null);
                                        },
                                        onAdded
                                    }
                                }}
                            />
                        ) : view === "canvas" ? (
                            <StepSelectionContext.Provider value={panel}>
                                <CanvasEditor
                                    key={focused ?? "canvas"}
                                    focus={focused}
                                    graph={graph}
                                    change={draft.change}
                                    undo={draft.undo}
                                    redo={draft.redo}
                                    readOnly={readOnly || !wide}
                                    detail={detail}
                                    secrets={secrets}
                                    samples={samples}
                                    states={states}
                                    issues={issuesByNode}
                                    onChanged={onChanged}
                                    onAdded={onAdded}
                                    onRunFrom={
                                        readOnly || testing
                                            ? undefined
                                            : (nodeId) =>
                                                  act(async () => {
                                                      if (dirty && !(await save())) return;
                                                      const answer = await startPartialRunAction({
                                                          automationId: detail.id,
                                                          nodeId
                                                      });
                                                      if (!answer.ok) {
                                                          const missing =
                                                              "missing" in answer ? answer.missing : [];
                                                          const names = missing
                                                              .map((id) =>
                                                                  nodeLabel(
                                                                      t,
                                                                      graph.nodes.find(
                                                                          (node) => node.id === id
                                                                      )
                                                                  )
                                                              )
                                                              .join(", ");
                                                          return void toast.show({
                                                              title: answer.error,
                                                              body: names || undefined
                                                          });
                                                      }
                                                      setTestRunId(answer.runId);
                                                      toast.show({
                                                          title: t("canvas.runFromStarted", {
                                                              name: nodeLabel(
                                                                  t,
                                                                  graph.nodes.find(
                                                                      (node) => node.id === nodeId
                                                                  )
                                                              )
                                                          })
                                                      });
                                                  })
                                    }
                                />
                            </StepSelectionContext.Provider>
                        ) : flow ? (
                            <StepSelectionContext.Provider value={panel}>
                                <div
                                    className={`mx-auto w-full gap-6 ${
                                        selected && beside
                                            ? "max-w-7xl lg:grid lg:grid-cols-[minmax(0,1fr)_26rem] lg:items-start"
                                            : "max-w-4xl"
                                    }`}
                                >
                                    <div className="min-w-0 space-y-6">
                                        <p className="text-xs text-muted-foreground">
                                            {t("editor.references", {
                                                example: "{{trigger.body.name}}"
                                            })}
                                        </p>
                                        {core.listBlocks(flow).map((block, at, blocks) => {
                                            const setBlock = (change: Partial<core.ListBlock>) =>
                                                draft.change(
                                                    (current) =>
                                                        core.placeNew({
                                                            ...core.graphWithListBlock(flow, at, {
                                                                ...block,
                                                                ...change
                                                            }),
                                                            notes: current.notes
                                                        }),
                                                    { group: true }
                                                );
                                            return (
                                                <SharedRows
                                                    key={
                                                        block.triggers[0]?.id ??
                                                        block.steps[0]?.node.id ??
                                                        at
                                                    }
                                                    shared={shared}
                                                    at={at}
                                                    openedIn={openedIn}
                                                    onOpenedIn={setOpenedIn}
                                                >
                                                    <div
                                                        className={`space-y-6 ${
                                                            at > 0 ? "border-t border-border pt-6" : ""
                                                        }`}
                                                    >
                                                        <Section
                                                            title={t("editor.when")}
                                                            hint={
                                                                !block.triggers.length &&
                                                                blocks.length > 1
                                                                    ? t("editor.noTrigger")
                                                                    : flow.when &&
                                                                        flow.when.kind !== "any"
                                                                      ? t("flow.whenCombined")
                                                                      : blocks.length > 1
                                                                        ? t("editor.blockHint")
                                                                        : t("editor.whenHint")
                                                            }
                                                        >
                                                            {at === 0 ? (
                                                                <WhenFields
                                                                    when={flow.when ?? { kind: "any" }}
                                                                    triggers={blocks.reduce(
                                                                        (sum, entry) =>
                                                                            sum + entry.triggers.length,
                                                                        0
                                                                    )}
                                                                    readOnly={!detail.canEdit}
                                                                    onChange={(when) =>
                                                                        update({ when })
                                                                    }
                                                                />
                                                            ) : null}
                                                            <NodeList
                                                                nodes={block.triggers.map((node) => ({
                                                                    node
                                                                }))}
                                                                onChange={(steps) =>
                                                                    setBlock({
                                                                        triggers: steps.map(
                                                                            (step) => step.node
                                                                        )
                                                                    })
                                                                }
                                                                only="triggers"
                                                                addLabel={t("editor.addTrigger")}
                                                                onAdded={onAdded}
                                                                detail={detail}
                                                                secrets={secrets}
                                                                readOnly={readOnly}
                                                                onChanged={onChanged}
                                                            />
                                                        </Section>
                                                        <Section
                                                            title={t("editor.steps")}
                                                            hint={t("editor.stepsHint")}
                                                        >
                                                            <NodeList
                                                                nodes={block.steps}
                                                                onChange={(steps) =>
                                                                    setBlock({ steps })
                                                                }
                                                                only="steps"
                                                                addLabel={t("editor.addStep")}
                                                                detail={detail}
                                                                secrets={secrets}
                                                                readOnly={readOnly}
                                                                onChanged={onChanged}
                                                            />
                                                        </Section>
                                                    </div>
                                                </SharedRows>
                                            );
                                        })}
                                        <AdvancedBox
                                            title={t("editor.always")}
                                            hint={t("editor.alwaysHint")}
                                            defaultOpen={flow.finally.length > 0}
                                        >
                                            <NodeList
                                                nodes={flow.finally}
                                                onChange={(steps) => update({ finally: steps })}
                                                only="steps"
                                                addLabel={t("editor.addStep")}
                                                detail={detail}
                                                secrets={secrets}
                                                readOnly={readOnly}
                                                onChanged={onChanged}
                                            />
                                            <label className="flex items-center gap-2 text-sm">
                                                <Checkbox
                                                    checked={flow.finallyOnCancel}
                                                    disabled={readOnly}
                                                    onChange={(event) =>
                                                        update({
                                                            finallyOnCancel: event.target.checked
                                                        })
                                                    }
                                                />
                                                {t("editor.alsoOnCancel")}
                                            </label>
                                        </AdvancedBox>
                                    </div>
                                    {selected && beside ? (
                                        <aside
                                            ref={setSlot}
                                            aria-label={t("stepPanel.settings")}
                                            className="min-w-0 lg:sticky lg:top-4 lg:max-h-[calc(100vh-2rem)] lg:overflow-y-auto lg:overscroll-contain"
                                        />
                                    ) : null}
                                </div>
                            </StepSelectionContext.Provider>
                        ) : null}

                        <div className="mx-auto w-full max-w-4xl space-y-6">
                            {sceneRow}
                            {readOnly ? (
                                <AdvancedBox
                                    title={t("editor.advanced")}
                                    hint={t("editor.advancedHint")}
                                >
                                    {networkRow}
                                </AdvancedBox>
                            ) : (
                                <Settings
                                    key={detail.name}
                                    detail={detail}
                                    onSaved={onChanged}
                                    advancedExtra={networkRow}
                                />
                            )}
                        </div>

                        <TestInputDialog
                            open={testOpen}
                            onOpenChange={setTestOpen}
                            automationId={detail.id}
                            triggers={triggerChoices}
                            running={pending || testing}
                            onRun={(triggerNodeId, data) =>
                                act(async () => {
                                    const answer = await startTestRunAction({
                                        automationId: detail.id,
                                        triggerNodeId,
                                        data
                                    });
                                    if (!answer.ok) return void toast.show({ title: answer.error });
                                    setTestOpen(false);
                                    setTestRunId(answer.runId);
                                    toast.show({ title: t("canvas.testStarted") });
                                })
                            }
                        />
                        <VersionsDialog
                            open={versionsOpen}
                            onOpenChange={setVersionsOpen}
                            automationId={detail.id}
                            canRestore={!readOnly}
                            onRestored={(restored) => {
                                const laid = core.layoutGraph(restored);
                                draft.change(() => laid, { group: false });
                                setSaved(JSON.stringify(laid));
                                onStored(restored);
                                toast.show({ title: t("versions.restored") });
                            }}
                        />
                        <ConfirmDeleteDialog
                            open={deleting}
                            onOpenChange={setDeleting}
                            name={detail.name}
                            kind={t("title")}
                            requireTyping={false}
                            confirmLabel={t("editor.delete")}
                            onConfirm={() => {
                                setDeleting(false);
                                const back = `/automations/${detail.id}`;
                                void automationDepartures
                                    .leave(detail.id, () => deleteAutomationAction(detail.id))
                                    .then((said) => {
                                        if (said === null) {
                                            return void toast.show({ title: t("editor.deleted") });
                                        }
                                        toast.show({ title: said || t("errors.generic") });
                                        router.push(back);
                                    });
                                router.push(listHref(detail));
                            }}
                        />
                    </TestRunStarted.Provider>
                </EditorGraphProvider>
            </AssistPrepare>
        </SilentChange.Provider>
    );
}

function VersionsDialog({
    open,
    onOpenChange,
    automationId,
    canRestore,
    onRestored
}: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    automationId: string;
    canRestore: boolean;
    onRestored: (graph: core.AutomationGraph) => void;
}) {
    const t = useTranslations("automations");
    const locale = useLocale();
    const toast = useToast();
    const [rows, setRows] = useState<VersionRow[] | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState<string | null>(null);
    const [renaming, setRenaming] = useState<{ id: string; value: string } | null>(null);
    const [against, setAgainst] = useState<string>("draft");
    useResetOnOpen(open, () => {
        setError(null);
        setRenaming(null);
        setAgainst("draft");
    });
    const [comparing, setComparing] = useState<{
        versionId: string;
        result: VersionComparison | null;
    } | null>(null);
    const nameCheck = renaming ? core.versionNameSchema.safeParse(renaming.value) : null;

    const rename = async (row: VersionRow, value: string) => {
        const parsed = core.versionNameSchema.safeParse(value);
        setRenaming(null);
        if (!parsed.success || parsed.data === row.name) return;
        const name = parsed.data;
        // Shown at once, put back if the server refuses.
        setRows(
            (current) =>
                current?.map((entry) => (entry.id === row.id ? { ...entry, name } : entry)) ??
                current
        );
        const answer = await renameVersionAction({ automationId, versionId: row.id, name }).catch(
            () => null
        );
        if (!answer?.ok) {
            setRows(
                (current) =>
                    current?.map((entry) =>
                        entry.id === row.id ? { ...entry, name: row.name } : entry
                    ) ?? current
            );
            toast.show({ title: answer?.error ?? t("errors.generic") });
        }
    };

    const compare = async (versionId: string, base: string) => {
        setComparing({ versionId, result: null });
        const answer = await compareVersionsAction({
            automationId,
            versionId,
            against: base
        }).catch(() => null);
        if (!answer?.ok) {
            setComparing(null);
            return void toast.show({ title: answer?.error ?? t("errors.generic") });
        }
        setComparing((current) =>
            current?.versionId === versionId ? { versionId, result: answer.comparison } : current
        );
    };

    const load = useCallback(async () => {
        setError(null);
        const answer = await listVersionsAction(automationId).catch(() => null);
        if (answer?.ok) setRows(answer.rows);
        else setError(answer?.error ?? t("errors.generic"));
    }, [automationId, t]);
    useEffect(() => {
        if (open) void load();
    }, [open, load]);
    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="max-w-lg">
                <DialogTitle>{t("versions.title")}</DialogTitle>
                <DialogDescription>{t("versions.hint")}</DialogDescription>
                {error !== null && !rows ? (
                    <LoadFailed message={error} onRetry={() => void load()} />
                ) : !rows ? (
                    <RowsSkeleton rows={3} />
                ) : rows.length === 0 ? (
                    <p className="text-sm text-muted-foreground">{t("versions.empty")}</p>
                ) : (
                    <>
                        <label className="flex min-w-0 items-center gap-2 text-sm">
                            <span
                                className="min-w-0 max-w-full shrink-0 truncate text-muted-foreground"
                                title={t("versions.compareWith")}
                            >
                                {t("versions.compareWith")}
                            </span>
                            <Select
                                className="min-w-0 flex-1"
                                value={against}
                                aria-label={t("versions.compareWith")}
                                onValueChange={(value) => {
                                    setAgainst(value);
                                    if (comparing) void compare(comparing.versionId, value);
                                }}
                                options={[
                                    { value: "draft", label: t("versions.theDraft") },
                                    ...rows.map((row) => ({
                                        value: row.id,
                                        label: row.name
                                            ? t("versions.named", {
                                                  name: row.name,
                                                  number: row.number
                                              })
                                            : t("versions.number", { number: row.number })
                                    }))
                                ]}
                            />
                        </label>
                        {comparing ? (
                            <section
                                className="space-y-2 rounded-lg border border-border p-3"
                                aria-live="polite"
                            >
                                <div className="flex min-w-0 items-center gap-2">
                                    <h3 className="min-w-0 flex-1 truncate text-sm font-medium">
                                        {t("versions.comparing", {
                                            from: t("versions.number", {
                                                number:
                                                    rows.find(
                                                        (row) => row.id === comparing.versionId
                                                    )?.number ?? 0
                                            }),
                                            to:
                                                against === "draft"
                                                    ? t("versions.theDraft")
                                                    : t("versions.number", {
                                                          number:
                                                              rows.find((row) => row.id === against)
                                                                  ?.number ?? 0
                                                      })
                                        })}
                                    </h3>
                                    <Button
                                        variant="ghost"
                                        size="icon-sm"
                                        aria-label={t("versions.closeCompare")}
                                        title={t("versions.closeCompare")}
                                        onClick={() => setComparing(null)}
                                    >
                                        <X aria-hidden="true" />
                                    </Button>
                                </div>
                                {!comparing.result ? (
                                    <RowsSkeleton rows={2} />
                                ) : (
                                    <ComparisonList comparison={comparing.result} />
                                )}
                            </section>
                        ) : null}
                        <ul className="max-h-96 divide-y divide-border overflow-y-auto overscroll-contain rounded-lg border border-border">
                            {rows.map((row) => (
                                <li
                                    key={row.id}
                                    className="flex min-w-0 flex-wrap items-center gap-2 p-3"
                                >
                                    <div className="min-w-0 flex-1">
                                        {renaming?.id === row.id ? (
                                            <Input
                                                autoFocus
                                                value={renaming.value}
                                                maxLength={core.VERSION_NAME_LENGTH}
                                                placeholder={t("versions.number", {
                                                    number: row.number
                                                })}
                                                aria-label={t("versions.name")}
                                                aria-invalid={
                                                    nameCheck && !nameCheck.success
                                                        ? true
                                                        : undefined
                                                }
                                                onChange={(event) =>
                                                    setRenaming({
                                                        id: row.id,
                                                        value: event.target.value
                                                    })
                                                }
                                                onKeyDown={(event) => {
                                                    if (event.key === "Enter") {
                                                        event.preventDefault();
                                                        void rename(row, renaming.value);
                                                    } else if (event.key === "Escape") {
                                                        event.preventDefault();
                                                        event.stopPropagation();
                                                        setRenaming(null);
                                                    }
                                                }}
                                            />
                                        ) : (
                                            <p
                                                className="truncate text-sm font-medium"
                                                title={row.name ?? undefined}
                                            >
                                                {row.name
                                                    ? t("versions.named", {
                                                          name: row.name,
                                                          number: row.number
                                                      })
                                                    : t("versions.number", { number: row.number })}
                                            </p>
                                        )}
                                        <p className="truncate text-xs text-muted-foreground">
                                            {when(row.createdAt, locale)}
                                            {row.savedBy
                                                ? ` - ${t("versions.by", { name: row.savedBy })}`
                                                : ""}
                                        </p>
                                    </div>
                                    {row.live ? (
                                        <Badge variant="success">{t("versions.live")}</Badge>
                                    ) : null}
                                    {canRestore ? (
                                        renaming?.id === row.id ? (
                                            <Button
                                                variant="ghost"
                                                size="icon-sm"
                                                aria-label={t("versions.saveName")}
                                                title={t("versions.saveName")}
                                                disabled={
                                                    (nameCheck !== null && !nameCheck.success) ||
                                                    !isDirty(row.name, renaming.value)
                                                }
                                                onClick={() => void rename(row, renaming.value)}
                                            >
                                                <Check aria-hidden="true" />
                                            </Button>
                                        ) : (
                                            <Button
                                                variant="ghost"
                                                size="icon-sm"
                                                aria-label={t("versions.rename")}
                                                title={t("versions.rename")}
                                                onClick={() =>
                                                    setRenaming({
                                                        id: row.id,
                                                        value: row.name ?? ""
                                                    })
                                                }
                                            >
                                                <Pencil aria-hidden="true" />
                                            </Button>
                                        )
                                    ) : null}
                                    <Button
                                        variant="ghost"
                                        size="icon-sm"
                                        aria-label={t("versions.compare")}
                                        title={t("versions.compare")}
                                        disabled={against === row.id}
                                        aria-pressed={comparing?.versionId === row.id}
                                        onClick={() => void compare(row.id, against)}
                                    >
                                        <GitCompare aria-hidden="true" />
                                    </Button>
                                    {canRestore ? (
                                        <Button
                                            variant="outline"
                                            size="sm"
                                            disabled={busy !== null}
                                            onClick={async () => {
                                                setBusy(row.id);
                                                const answer = await restoreVersionAction({
                                                    automationId,
                                                    versionId: row.id
                                                }).catch(() => null);
                                                setBusy(null);
                                                if (!answer?.ok)
                                                    return void toast.show({
                                                        title: answer?.error ?? t("errors.generic")
                                                    });
                                                onRestored(answer.graph);
                                                onOpenChange(false);
                                            }}
                                        >
                                            {t("versions.restore")}
                                        </Button>
                                    ) : null}
                                </li>
                            ))}
                        </ul>
                    </>
                )}
            </DialogContent>
        </Dialog>
    );
}

function ComparisonList({ comparison }: { comparison: VersionComparison }) {
    const t = useTranslations("automations");
    const name = (node: ComparedNode) => node.alias || nodeTitle(t, node.type);
    const groups = [
        { label: t("versions.added"), nodes: comparison.added, variant: "success" as const },
        { label: t("versions.removed"), nodes: comparison.removed, variant: "danger" as const },
        { label: t("versions.changed"), nodes: comparison.changed, variant: "warning" as const }
    ].filter((group) => group.nodes.length > 0);
    if (groups.length === 0)
        return (
            <p className="text-xs text-muted-foreground">
                {comparison.rewired ? t("versions.onlyRewired") : t("versions.noDifference")}
            </p>
        );
    return (
        <div className="space-y-2">
            {groups.map((group) => (
                <div key={group.label} className="space-y-1">
                    <p className="text-[11px] font-semibold uppercase tracking-wide text-foreground-subtle">
                        {group.label} ({group.nodes.length})
                    </p>
                    <ul className="flex flex-wrap gap-1">
                        {group.nodes.map((node) => (
                            <li key={node.id} className="min-w-0 max-w-full">
                                <Badge
                                    variant={group.variant}
                                    className="max-w-full truncate"
                                    title={name(node)}
                                >
                                    {name(node)}
                                </Badge>
                            </li>
                        ))}
                    </ul>
                </div>
            ))}
            {comparison.rewired ? (
                <p className="text-xs text-muted-foreground">{t("versions.rewired")}</p>
            ) : null}
        </div>
    );
}

const SCENE_ICON_SHAPES = {
    sparkles: Sparkles,
    film: Film,
    moon: Moon,
    sun: Sun,
    bed: BedDouble,
    house: House,
    party: PartyPopper,
    coffee: Coffee
} as const;

const SCENE_SWATCHES = {
    primary: "bg-primary",
    green: "bg-success-solid",
    amber: "bg-warning-solid",
    red: "bg-danger-solid",
    neutral: "bg-foreground"
} as const;

function ScenePicker({
    scene,
    waiting,
    disabled,
    onChange
}: {
    scene: core.Scene | null;
    /** Its tile is not drawn yet: unpublished or switched off. */
    waiting: boolean;
    disabled: boolean;
    onChange: (scene: core.Scene | null) => void;
}) {
    const t = useTranslations("automations");
    return (
        <section className="space-y-3">
            <div className="flex items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium">{t("editor.scene")}</p>
                    <p className="text-xs text-muted-foreground">
                        {scene !== null && waiting
                            ? t("editor.sceneUnpublished")
                            : t("editor.sceneHint")}
                    </p>
                </div>
                <Switch
                    checked={scene !== null}
                    disabled={disabled}
                    aria-label={t("editor.scene")}
                    onChange={(on) =>
                        onChange(
                            on ? { icon: core.SCENE_ICONS[0], color: core.SCENE_COLORS[0] } : null
                        )
                    }
                />
            </div>
            {scene !== null ? (
                <div className="flex flex-wrap gap-x-6 gap-y-2">
                    <div
                        role="group"
                        aria-label={t("editor.sceneIcon")}
                        className="flex flex-wrap gap-1"
                    >
                        {core.SCENE_ICONS.map((icon) => {
                            const Shape = SCENE_ICON_SHAPES[icon];
                            return (
                                <Button
                                    key={icon}
                                    type="button"
                                    variant={scene.icon === icon ? "primary" : "outline"}
                                    className="size-10 p-0"
                                    disabled={disabled}
                                    aria-pressed={scene.icon === icon}
                                    aria-label={t(`editor.sceneIcons.${icon}`)}
                                    onClick={() => onChange({ ...scene, icon })}
                                >
                                    <Shape className="size-5" aria-hidden />
                                </Button>
                            );
                        })}
                    </div>
                    <div
                        role="group"
                        aria-label={t("editor.sceneColor")}
                        className="flex flex-wrap gap-1"
                    >
                        {core.SCENE_COLORS.map((color) => (
                            <button
                                key={color}
                                type="button"
                                className={cn(
                                    "flex size-10 items-center justify-center rounded-full border-2",
                                    scene.color === color
                                        ? "border-foreground"
                                        : "border-transparent"
                                )}
                                disabled={disabled}
                                aria-pressed={scene.color === color}
                                aria-label={t(`editor.sceneColors.${color}`)}
                                onClick={() => onChange({ ...scene, color })}
                            >
                                <span
                                    className={cn("size-6 rounded-full", SCENE_SWATCHES[color])}
                                />
                            </button>
                        ))}
                    </div>
                </div>
            ) : null}
        </section>
    );
}

function Settings({
    detail,
    onSaved,
    advancedExtra
}: {
    detail: AutomationDetail;
    onSaved: () => void;
    /** More for the Advanced fold that is not part of this form: the network switch. */
    advancedExtra?: ReactNode;
}) {
    const t = useTranslations("automations");
    const toast = useToast();
    const [form, setForm] = useState({
        name: detail.name,
        description: detail.description,
        mode: detail.mode,
        maxRuns: detail.maxRuns,
        rateLimit: detail.rateLimit
    });
    const parsed = core.automationSettingsSchema.safeParse(form);
    const changed = isDirty(
        {
            name: detail.name,
            description: detail.description,
            mode: detail.mode,
            maxRuns: detail.maxRuns,
            rateLimit: detail.rateLimit
        },
        form
    );
    const [pending, start] = useTransition();
    const modes: SelectOption[] = core.AUTOMATION_MODES.map((mode) => ({
        value: mode,
        label: t(`modes.${mode}`)
    }));
    return (
        <Section title={t("editor.settings")}>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="space-y-1 text-sm sm:col-span-2">
                    <span>{t("create.name")} *</span>
                    <Input
                        value={form.name}
                        maxLength={core.AUTOMATION_LIMITS.nameLength}
                        onChange={(event) => setForm({ ...form, name: event.target.value })}
                        aria-invalid={!parsed.success && form.name.trim() !== "" ? true : undefined}
                    />
                </label>
                <label className="space-y-1 text-sm sm:col-span-2">
                    <span>{t("create.descriptionLabel")}</span>
                    <Textarea
                        rows={2}
                        value={form.description}
                        maxLength={core.AUTOMATION_LIMITS.descriptionLength}
                        onChange={(event) => setForm({ ...form, description: event.target.value })}
                    />
                </label>
            </div>
            <AdvancedBox title={t("editor.advanced")} hint={t("editor.advancedHint")}>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <label className="min-w-0 space-y-1 text-sm sm:col-span-2">
                        <span>{t("editor.mode")}</span>
                        <Select
                            value={form.mode}
                            onValueChange={(mode) =>
                                setForm({ ...form, mode: mode as core.AutomationMode })
                            }
                            options={modes}
                            aria-label={t("editor.mode")}
                        />
                        <span className="block text-xs text-muted-foreground">
                            {t(`modeHints.${form.mode}`)}
                        </span>
                    </label>
                    <NumberField
                        label={t("editor.maxRuns")}
                        value={form.maxRuns}
                        min={1}
                        max={core.AUTOMATION_LIMITS.maxRunsCeiling}
                        onChange={(maxRuns) => setForm({ ...form, maxRuns })}
                    />
                    <NumberField
                        label={t("editor.rateLimit")}
                        value={form.rateLimit}
                        min={1}
                        max={core.AUTOMATION_LIMITS.rateLimitCeiling}
                        onChange={(rateLimit) => setForm({ ...form, rateLimit })}
                    />
                </div>
                {advancedExtra}
            </AdvancedBox>
            <div className="flex justify-end">
                <Button
                    variant="outline"
                    disabled={!changed || !parsed.success || pending}
                    onClick={() =>
                        start(async () => {
                            const answer = await updateSettingsAction(detail.id, form);
                            toast.show({
                                title: answer.ok ? t("editor.settingsSaved") : answer.error
                            });
                            if (answer.ok) onSaved();
                        })
                    }
                >
                    {t("editor.saveSettings")}
                </Button>
            </div>
        </Section>
    );
}

function NumberField({
    label,
    value,
    min,
    max,
    onChange
}: {
    label: string;
    value: number;
    min: number;
    max: number;
    onChange: (value: number) => void;
}) {
    const valid = Number.isInteger(value) && value >= min && value <= max;
    return (
        <label className="space-y-1 text-sm">
            <span>{label}</span>
            <Input
                type="number"
                inputMode="numeric"
                min={min}
                max={max}
                value={Number.isNaN(value) ? "" : value}
                aria-invalid={valid ? undefined : true}
                onChange={(event) => onChange(event.target.valueAsNumber)}
            />
        </label>
    );
}

const SharedContext = createContext<ReadonlyMap<string, number>>(new Map());

interface OpenedIn {
    id: string;
    at: number;
}

/**
 * One block of the list. A step under another When too has one settings panel:
 * under the block it was opened from, so one node is never edited in two places.
 */
export function SharedRows({
    shared,
    at,
    openedIn,
    onOpenedIn,
    children
}: {
    shared: ReadonlyMap<string, number>;
    at: number;
    openedIn: OpenedIn | null;
    onOpenedIn: (opened: OpenedIn | null) => void;
    children: ReactNode;
}) {
    const outer = useContext(StepSelectionContext);
    const id = outer.selected;
    // Opened from elsewhere (a notice, the run): the first block that draws it shows it.
    const home = id === null ? undefined : openedIn?.id === id ? openedIn.at : shared.get(id);
    const value = {
        ...outer,
        selected: id !== null && shared.has(id) && home !== at ? null : id,
        select: (next: string | null) => {
            onOpenedIn(next === null ? null : { id: next, at });
            outer.select(next);
        }
    };
    return (
        <SharedContext.Provider value={shared}>
            <StepSelectionContext.Provider value={value}>{children}</StepSelectionContext.Provider>
        </SharedContext.Provider>
    );
}

interface ListProps {
    nodes: core.ListStep[];
    onChange: (steps: core.ListStep[]) => void;
    /** What the add picker offers: the list's triggers, or the steps after them. */
    only: "triggers" | "steps";
    addLabel: string;
    /** Told the type of each node added, so the first trigger can name the automation. */
    onAdded?: (type: string) => void;
    detail: AutomationDetail;
    secrets: SecretSummary[];
    readOnly: boolean;
    onChanged: () => void;
}

export function NodeList({ nodes, onChange, only, addLabel, onAdded, ...rest }: ListProps) {
    const [picking, setPicking] = useState(false);
    const t = useTranslations("automations");
    const { select } = useContext(StepSelectionContext);
    // Steps all started together are drawn side by side in one list.
    const parallel = core.isParallelList(nodes);
    const rows = parallel ? core.parallelRows(nodes) : nodes;
    const change = (next: core.ListStep[]) => onChange(parallel ? core.parallelList(next) : next);
    const replaceAt = (index: number, step: core.ListStep | null) =>
        change(
            step
                ? rows.map((entry, at) => (at === index ? step : entry))
                : core.removeRow(rows, index)
        );
    const setLane = (index: number, lane: number, steps: core.ListStep[]) => {
        const also = (rows[index]!.also ?? [])
            .map((entry, at) => (at === lane ? steps : entry))
            .filter((entry) => entry.length);
        const { also: _was, ...step } = rows[index]!;
        replaceAt(index, also.length ? { ...step, also } : step);
    };
    // The same picker as the canvas: grouped by app, with presets and app nodes.
    const add = (value: string) => {
        const picked = pickedNode(value);
        if (!picked) return;
        const node = newNode(picked.type);
        const fresh = picked.config === undefined ? node : { ...node, config: picked.config };
        change([...rows, core.listStepFor(fresh)]);
        onAdded?.(picked.type);
        // A new step opens its panel: it has settings to fill in.
        select(fresh.id);
    };
    return (
        <div className="space-y-2">
            {parallel ? (
                <p className="text-xs text-muted-foreground">{t("editor.together")}</p>
            ) : null}
            {rows.map((step, index) => (
                <Fragment key={step.node.id}>
                    <NodeCard
                        step={step}
                        onChange={(next) => replaceAt(index, next)}
                        onMove={(by) => change(core.moveRow(rows, index, by))}
                        first={index === 0}
                        last={index === rows.length - 1}
                        {...rest}
                    />
                    {step.also?.map((lane, at) => (
                        <div
                            key={lane[0]?.node.id ?? at}
                            className="space-y-2 border-s-2 border-border ps-3"
                        >
                            <p className="text-xs font-semibold uppercase text-muted-foreground">
                                {t("editor.sameTime")}
                            </p>
                            <NodeList
                                nodes={lane}
                                onChange={(steps) => setLane(index, at, steps)}
                                only="steps"
                                addLabel={t("editor.addStep")}
                                {...rest}
                            />
                        </div>
                    ))}
                </Fragment>
            ))}
            {rest.readOnly ? null : (
                <>
                    <Button
                        variant="outline"
                        size="sm"
                        className="w-full sm:w-auto"
                        onClick={() => setPicking(true)}
                    >
                        <Plus aria-hidden="true" />
                        {addLabel}
                    </Button>
                    <Palette
                        open={picking}
                        stepsOnly={only === "steps"}
                        triggersOnly={only === "triggers"}
                        title={addLabel}
                        apps={[
                            ...Object.keys(rest.detail.appNodes ?? {}),
                            ...(rest.detail.eventApps ?? [])
                        ]}
                        appSteps={rest.detail.appSteps}
                        appEvents={rest.detail.appEvents}
                        assist={
                            <PolarAssist
                                target={{
                                    kind: "nodes",
                                    automationId: rest.detail.id,
                                    edge: null
                                }}
                                onSent={() => setPicking(false)}
                            />
                        }
                        onOpenChange={setPicking}
                        onPick={(value) => {
                            setPicking(false);
                            add(value);
                        }}
                    />
                </>
            )}
        </div>
    );
}

function NodeCard({
    step,
    onChange,
    onMove,
    first,
    last,
    detail,
    secrets,
    readOnly,
    onChanged
}: Omit<ListProps, "nodes" | "onChange" | "only" | "addLabel" | "onAdded"> & {
    step: core.ListStep;
    onChange: (step: core.ListStep | null) => void;
    onMove: (by: number) => void;
    first: boolean;
    last: boolean;
}) {
    const t = useTranslations("automations");
    const { selected, select, steps } = useContext(StepSelectionContext);
    const open = selected === step.node.id;
    const shared = useContext(SharedContext).has(step.node.id);
    const ran = steps[step.node.id];
    const failed = stepFailed(ran);
    const valid = configValid(step.node);
    // Nested lists follow their output when a Choose case or a lane is added or removed.
    const setNode = (change: Partial<core.GraphNode>) => {
        const node = { ...step.node, ...change };
        if (!step.branches) return onChange({ ...step, node });
        const moves = core.portMoves(step.node, node);
        const old = core.nodePorts(step.node.type, step.node);
        const branches = core.nodePorts(node.type, node).map((port) => {
            const from = old.find((before) => moves.get(before) === port);
            return from ? (step.branches?.[old.indexOf(from)] ?? []) : [];
        });
        onChange({ ...step, node, branches });
    };
    const setConfig = (config: unknown) => setNode({ config });
    return (
        <div
            className={`rounded-lg border bg-card ${
                failed ? "border-danger" : open ? "border-primary" : "border-border"
            }`}
            data-failed={failed ? "true" : undefined}
        >
            <div className="flex items-center gap-2 p-3">
                <NodeIcon type={step.node.type} />
                <button
                    type="button"
                    className="min-w-0 flex-1 text-start"
                    aria-expanded={open}
                    onClick={() => select(open ? null : step.node.id)}
                >
                    <span className="block truncate text-sm font-medium">
                        {nodeTitle(t, step.node.type)}
                    </span>
                    <span className="block truncate text-xs text-muted-foreground">
                        {nodeHint(t, step.node.type)}
                    </span>
                    {shared ? (
                        <span className="block text-xs text-muted-foreground">
                            {t("editor.shared")}
                        </span>
                    ) : null}
                    {!valid ? (
                        <span className="block text-xs text-warning-ink">
                            {t("runErrors.badConfig")}
                        </span>
                    ) : null}
                </button>
                {failed ? <Badge variant="danger">{t("stepPanel.failedBadge")}</Badge> : null}
                {readOnly ? null : (
                    <div className="flex shrink-0 gap-1">
                        <Button
                            variant="ghost"
                            size="icon-sm"
                            disabled={first}
                            aria-label={t("editor.moveUp")}
                            title={t("editor.moveUp")}
                            onClick={() => onMove(-1)}
                        >
                            <ArrowUp aria-hidden="true" />
                        </Button>
                        <Button
                            variant="ghost"
                            size="icon-sm"
                            disabled={last}
                            aria-label={t("editor.moveDown")}
                            title={t("editor.moveDown")}
                            onClick={() => onMove(1)}
                        >
                            <ArrowDown aria-hidden="true" />
                        </Button>
                        <Button
                            variant="ghost"
                            size="icon-sm"
                            aria-label={open ? t("editor.done") : t("editor.edit")}
                            title={open ? t("editor.done") : t("editor.edit")}
                            onClick={() => select(open ? null : step.node.id)}
                        >
                            <Pencil aria-hidden="true" />
                        </Button>
                        <Button
                            variant="ghost"
                            size="icon-sm"
                            aria-label={t("editor.remove")}
                            title={t("editor.remove")}
                            onClick={() => onChange(null)}
                        >
                            <Trash2 aria-hidden="true" />
                        </Button>
                    </div>
                )}
            </div>
            <StepPanel
                nodeId={step.node.id}
                nodeType={step.node.type}
                title={nodeTitle(t, step.node.type)}
                isTrigger={core.nodeRole(step.node.type) === "trigger"}
                settings={
                    <>
                        <fieldset disabled={readOnly} className="min-w-0 space-y-3">
                            <ReferenceScope nodeId={step.node.id}>
                                <NodeFields
                                    node={step.node}
                                    setConfig={setConfig}
                                    detail={detail}
                                    secrets={secrets}
                                    onChanged={onChanged}
                                />
                            </ReferenceScope>
                        </fieldset>
                        <StepAdvanced>
                            <fieldset disabled={readOnly} className="min-w-0 space-y-3">
                                <FailureFields
                                    node={step.node}
                                    onChange={setNode}
                                    allowPort={false}
                                />
                            </fieldset>
                        </StepAdvanced>
                    </>
                }
            />
            {step.branches ? (
                <div className="space-y-3 border-t border-border p-3 ps-4 sm:ps-6">
                    {core.nodePorts(step.node.type, step.node).map((port, at) => (
                        <div key={port} className="space-y-2">
                            <p className="text-xs font-semibold uppercase text-muted-foreground">
                                {portLabel(t, step.node, port)}
                            </p>
                            <NodeList
                                nodes={step.branches?.[at] ?? []}
                                onChange={(branch) =>
                                    onChange({
                                        ...step,
                                        branches: core
                                            .nodePorts(step.node.type, step.node)
                                            .map((_, index) =>
                                                index === at
                                                    ? branch
                                                    : (step.branches?.[index] ?? [])
                                            )
                                    })
                                }
                                only="steps"
                                addLabel={t("editor.addStep")}
                                detail={detail}
                                secrets={secrets}
                                readOnly={readOnly}
                                onChanged={onChanged}
                            />
                        </div>
                    ))}
                </div>
            ) : null}
            {step.body ? (
                <div className="space-y-2 border-t border-border p-3 ps-4 sm:ps-6">
                    <p className="text-xs font-semibold uppercase text-muted-foreground">
                        {portLabel(t, step.node, core.bodyPort(step.node.type) ?? "each")}
                    </p>
                    <NodeList
                        nodes={step.body}
                        onChange={(body) => onChange({ ...step, body })}
                        only="steps"
                        addLabel={t("editor.addStep")}
                        detail={detail}
                        secrets={secrets}
                        readOnly={readOnly}
                        onChanged={onChanged}
                    />
                </div>
            ) : null}
            {step.node.type === "core.try" ? (
                <div className="space-y-3 border-t border-border p-3 ps-4 sm:ps-6">
                    <p className="text-xs font-semibold uppercase text-muted-foreground">
                        {portLabel(t, step.node, "catch")}
                    </p>
                    <NodeList
                        nodes={step.onError ?? []}
                        onChange={(onError) => onChange({ ...step, onError })}
                        only="steps"
                        addLabel={t("editor.addStep")}
                        detail={detail}
                        secrets={secrets}
                        readOnly={readOnly}
                        onChanged={onChanged}
                    />
                    <p className="text-xs font-semibold uppercase text-muted-foreground">
                        {portLabel(t, step.node, "always")}
                    </p>
                    <NodeList
                        nodes={step.always ?? []}
                        onChange={(always) => onChange({ ...step, always })}
                        only="steps"
                        addLabel={t("editor.addStep")}
                        detail={detail}
                        secrets={secrets}
                        readOnly={readOnly}
                        onChanged={onChanged}
                    />
                    <p className="text-xs text-muted-foreground">{t("editor.tryThen")}</p>
                </div>
            ) : null}
            {step.node.type === "core.if" ? (
                <div className="space-y-3 border-t border-border p-3 ps-4 sm:ps-6">
                    <p className="text-xs font-semibold uppercase text-muted-foreground">
                        {t("editor.then")}
                    </p>
                    <NodeList
                        nodes={step.then ?? []}
                        onChange={(then) => onChange({ ...step, then })}
                        only="steps"
                        addLabel={t("editor.addStep")}
                        detail={detail}
                        secrets={secrets}
                        readOnly={readOnly}
                        onChanged={onChanged}
                    />
                    <p className="text-xs font-semibold uppercase text-muted-foreground">
                        {t("editor.else")}
                    </p>
                    <NodeList
                        nodes={step.else ?? []}
                        onChange={(otherwise) => onChange({ ...step, else: otherwise })}
                        only="steps"
                        addLabel={t("editor.addStep")}
                        detail={detail}
                        secrets={secrets}
                        readOnly={readOnly}
                        onChanged={onChanged}
                    />
                </div>
            ) : null}
        </div>
    );
}
