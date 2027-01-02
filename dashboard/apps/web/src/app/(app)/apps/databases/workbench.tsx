"use client";

/**
 * One database, open.
 *
 * Three panes, which is the shape every database client has settled on because
 * it matches how the work goes: what is in here on the left, what is in the
 * thing you picked in the middle, and a box for the statement you would rather
 * have written yourself underneath.
 *
 * The grid is honest about what it is showing. A page is a page - a hundred rows
 * with the offset said out loud, not an infinite scroll that quietly holds a
 * million rows in a browser tab - and a value that is not a scalar is drawn as
 * the JSON it is rather than as `[object Object]`.
 *
 * The grid edits now, and the care that went into it is the point rather than the
 * feature: a cell that saves as you leave it is the one thing in a database
 * client that can quietly destroy somebody's afternoon. So an edit is a
 * double-click and then a deliberate commit, it only exists on a table with a
 * primary key, it is aimed by that key and by nothing else, and a read-only
 * connection does not offer it at all. Everything about which statement it
 * becomes is `prepareCellEdit`, on the server, and none of it is decided here.
 *
 * Rows select the way rows select everywhere else in Polaris - a click, a
 * Ctrl-click, a Shift-range - and the right-click menu is the same component the
 * file browser uses, so what somebody has learned in Drive works here.
 */

import { useDisplayFormat } from "@/components/display-format";
import { TabStrip } from "./tab-strip";
import { StatsPanel } from "./stats-panel";
import { dataText } from "@/lib/data/words";
import * as openTabs from "./workbench-tabs";
import type { KeyValueView } from "@/lib/data/browser";
import { CodeSurface } from "@/components/code-surface";
import { JsonView, isValidJson } from "@/components/json-view";
import { spreadsheetSafe } from "@/lib/data/spreadsheet";
import { useLocale, useTranslations } from "@/components/i18n/i18n-provider";
import { useCallback, useEffect, useMemo, useState } from "react";
import { searchItems, type SearchField } from "@polaris/core/search-text";
import { DeleteRowsDialog, NewRowDialog, NewTableDialog } from "./row-dialogs";
import {
    DataSourceProvider,
    connectionSource,
    useDataSource,
    type DataSource
} from "./data-source";
import type {
    DataColumn,
    DataNamespace,
    DataPage,
    DataRelation,
    QueryResult
} from "@/lib/data/driver";
import {
    Check,
    ChevronLeft,
    ChevronRight,
    Copy,
    Loader2,
    Pencil,
    Play,
    Plus,
    Trash2,
    RefreshCw,
    Search,
    Table2,
    X
} from "lucide-react";
import {
    Button,
    Card,
    CardBody,
    ContextMenu,
    ContextMenuContent,
    ContextMenuItem,
    ContextMenuLabel,
    ContextMenuSeparator,
    ContextMenuTrigger,
    Input,
    MenuShortcut,
    Select,
    Skeleton,
    cn,
    shortcutPressed,
    useShortcutHint
} from "@polaris/ui";
import { writeClipboardText } from "@polaris/ui/clipboard";

/** How many rows a page holds. The server clamps it too; this is what is asked
 *  for. */
const PAGE = 100;

/**
 * How the tables are ordered in the list.
 *
 * By name is where a list of names belongs, and it is the default. By size is the
 * question somebody opening a database they did not build actually arrives with -
 * which of these has anything in it - and answering it by reading a hundred names
 * and their counts is reading a hundred names and their counts.
 *
 * The count is an estimate the engine already keeps, never a scan, so ordering by
 * it costs nothing: the numbers are on the rows before this is offered.
 */
const RELATION_ORDERS = [{ value: "name" }, { value: "rows" }] as const;

type RelationOrder = (typeof RELATION_ORDERS)[number]["value"];

/** Where this browser's preference is kept. A habit of the person reading rather
 *  than a property of the database, so it belongs here and not in a row. */
const ORDER_KEY = "polaris.databases.order";

const RELATION_FIELDS: readonly SearchField<DataRelation>[] = [
    { text: (relation) => relation.name }
];

interface WorkbenchProps {
    /** What the open tabs are remembered under; a saved connection's id. */
    connectionId: string;
    readOnly: boolean;
    /** Where reads and writes go. A saved connection's actions when absent. */
    source?: DataSource;
    /** Whether "New table" is offered at all. */
    canCreateTable?: boolean;
    /** Whether the server's own activity is offered. Not on a connection somebody
     *  else shared: that is about the server, not the data. */
    canWatch?: boolean;
}

/**
 * The databases on a connection's server, as the picker offers them.
 *
 * `home` is the one the connection names, read off the first answer, so picking
 * it again goes back to the connection as saved rather than to "another database
 * that happens to have the same name".
 */
interface ServerDatabases {
    readonly list: readonly string[];
    readonly home: string | null;
}

/**
 * The workbench, on whichever database of the connection's server is picked.
 *
 * A Postgres connection is bound to one database, and the server holds others -
 * so, the way Beekeeper Studio does it, the list of them sits at the top of the
 * sidebar and picking one opens it with the same login, tunnel and encryption.
 * The bench under it is rebuilt for each database (`key`), because a table, a
 * schema and an open tab all belong to the database they were read from.
 */
export function Workbench(props: WorkbenchProps) {
    const { connectionId } = props;
    // Carried with the connection they were read for, so opening another
    // connection starts on its own database rather than this one's pick.
    const [picked, setPicked] = useState<{ id: string; database: string | null }>({
        id: connectionId,
        database: null
    });
    const [server, setServer] = useState<{ id: string; databases: ServerDatabases | null }>({
        id: connectionId,
        databases: null
    });
    if (picked.id !== connectionId) setPicked({ id: connectionId, database: null });
    const database = picked.id === connectionId ? picked.database : null;
    const databases = server.id === connectionId ? server.databases : null;

    const onDatabases = useCallback(
        (list: readonly string[], opened: string | null) => {
            setServer((was) =>
                was.id === connectionId && was.databases
                    ? { id: connectionId, databases: { ...was.databases, list } }
                    : // The first answer is on the connection's own database.
                      { id: connectionId, databases: { list, home: opened } }
            );
        },
        [connectionId]
    );
    const onDatabase = useCallback(
        (next: string) => {
            setPicked({
                id: connectionId,
                database: databases?.home === next ? null : next
            });
        },
        [connectionId, databases]
    );

    return (
        <Bench
            key={`${connectionId}#${database ?? ""}`}
            {...props}
            database={database}
            databases={databases}
            onDatabases={onDatabases}
            onDatabase={onDatabase}
        />
    );
}

function Bench({
    connectionId,
    readOnly,
    source: given,
    canCreateTable = !readOnly,
    canWatch = true,
    database,
    databases,
    onDatabases,
    onDatabase
}: WorkbenchProps & {
    /** The database picked on the server, or null for the connection's own. */
    database: string | null;
    databases: ServerDatabases | null;
    onDatabases: (list: readonly string[], opened: string | null) => void;
    onDatabase: (next: string) => void;
}) {
    const t = useTranslations("databases");
    const source = useMemo(
        () => given ?? connectionSource(connectionId, database),
        [given, connectionId, database]
    );
    /** What this bench's tabs are filed under: the connection, and the
     *  database when it is not the connection's own. */
    const benchKey = source.key;
    const [shape, setShape] = useState<string>("sql");
    const [namespaces, setNamespaces] = useState<DataNamespace[]>([]);
    const [namespace, setNamespace] = useState<string | null>(null);
    const [relations, setRelations] = useState<DataRelation[] | null>(null);
    const [find, setFind] = useState("");
    const [error, setError] = useState("");
    /**
     * What is open, and which connection it was read for.
     *
     * The two travel together on purpose. Restoring happens after mount - what
     * is in this browser's storage is not what the server built the markup from
     * - so for one render the state on screen belongs to the connection before
     * this one, and writing it back then would file one database's tabs under
     * another's name. Carrying the id in the state is what makes that render
     * recognizable instead of merely unlikely.
     */
    const [bench, setBench] = useState<{ id: string; state: openTabs.TabState }>({
        id: "",
        state: openTabs.NO_TABS
    });
    const tabs = bench.state.tabs;
    const activeId = bench.state.activeId;
    const active = useMemo(
        () => tabs.find((entry) => entry.id === activeId) ?? null,
        [tabs, activeId]
    );

    const change = useCallback((next: (was: openTabs.TabState) => openTabs.TabState) => {
        setBench((was) => ({ id: was.id, state: next(was.state) }));
    }, []);

    useEffect(() => {
        setBench({ id: benchKey, state: openTabs.readTabState(benchKey) });
    }, [benchKey]);

    useEffect(() => {
        if (bench.id !== benchKey) return;
        openTabs.writeTabState(benchKey, bench.state);
    }, [benchKey, bench]);

    /**
     * Which tabs have been in front at least once.
     *
     * A restored bench of nine tables must not put nine queries to the database
     * on the way in - the person is looking at one of them, and the other eight
     * are a burst of load nobody asked for on a connection that may be somebody
     * else's production. So a panel is built the first time its tab is brought
     * forward and then left alone: switching away hides it rather than throwing
     * it out, which is what keeps a page, a sort and a filter where they were.
     */
    const [built, setBuilt] = useState<ReadonlySet<string>>(new Set());
    useEffect(() => {
        if (!activeId) return;
        setBuilt((was) => (was.has(activeId) ? was : new Set(was).add(activeId)));
    }, [activeId]);
    /**
     * Read after mount rather than at render: what is in this browser's storage
     * is not what the server built the markup from, and reading it during the
     * first render would draw one order and then change it under the reader.
     */
    const [order, setOrder] = useState<RelationOrder>("name");
    useEffect(() => {
        try {
            const kept = window.localStorage.getItem(ORDER_KEY);
            if (kept === "rows" || kept === "name") setOrder(kept);
        } catch {
            // Storage off, or a private window. Name is a fine answer.
        }
    }, []);

    const load = useCallback(
        async (chosen: string | null) => {
            setRelations(null);
            setError("");
            const result = await source.browse(chosen);
            if (result.error) {
                setError(result.error);
                setRelations([]);
                return;
            }
            setShape(result.shape ?? "sql");
            if (result.databases) onDatabases(result.databases, result.database ?? null);
            setNamespaces(result.namespaces ?? []);
            setRelations(result.relations ?? []);
            // What the server actually read from, never a second guess at it.
            // Choosing here as well is how the selector came to name one schema
            // while the list held another's tables - and opening one of those
            // then asked for it under the name in the box.
            setNamespace(result.namespace ?? null);
            // A key-value store has one thing to look at, so it is opened rather
            // than offered as a list of one - unless something is already open,
            // because then the bench somebody left behind is the answer to what
            // they want to see and this would put a tab in front of it.
            const only =
                result.relations?.length === 1 && result.shape === "keyvalue"
                    ? (result.relations[0]?.name ?? null)
                    : null;
            if (only) {
                change((was) =>
                    was.tabs.length === 0
                        ? openTabs.openTable(was, result.namespace ?? null, only)
                        : was
                );
            }
        },
        [change, source, onDatabases]
    );

    useEffect(() => {
        void load(null);
    }, [load]);

    // Over what is already here: a schema is a few hundred names at most, and the
    // one somebody is looking for is usually half-remembered - "user_sess" has to
    // find `user_sessions`, and a transposition has to find it too. Ranked, so the
    // closest is at the top rather than wherever the catalog put it.
    const shown = useMemo(() => {
        const needle = find.trim();
        // A search is already ranked by how well each name matched; re-ordering
        // it by anything else throws that away.
        if (needle) return searchItems(relations ?? [], needle, RELATION_FIELDS);
        const list = [...(relations ?? [])];
        if (order === "rows") {
            // A table whose size the engine does not keep sinks rather than
            // floating on a missing value, and ties fall back to the name so the
            // list is the same list every time it is drawn.
            list.sort(
                (left, right) =>
                    (right.rows ?? -1) - (left.rows ?? -1) || left.name.localeCompare(right.name)
            );
        } else {
            list.sort((left, right) => left.name.localeCompare(right.name));
        }
        return list;
    }, [relations, find, order]);

    const [creating, setCreating] = useState(false);

    return (
        <DataSourceProvider source={source}>
            <div className="flex min-h-0 flex-1 flex-col gap-4 md:flex-row">
                <aside className="flex max-h-72 w-full shrink-0 flex-col gap-2 md:max-h-none md:w-64">
                    {/* A connection's server only: a Deploy database's own tab is
                    that one database, and its calls carry no other. */}
                    {!given && databases && databases.list.length > 1 && (
                        <Select
                            // The connection's own database when nothing else was
                            // picked. Null only where the connection names none and
                            // the server opened its default, which the list holds
                            // under its own name.
                            value={database ?? databases.home ?? ""}
                            onValueChange={onDatabase}
                            placeholder={t("bench.database")}
                            aria-label={t("bench.database")}
                            options={databases.list.map((name) => ({
                                value: name,
                                label:
                                    name === databases.home
                                        ? t("bench.databaseHome", { name })
                                        : name
                            }))}
                        />
                    )}

                    {namespaces.length > 1 && (
                        <Select
                            value={namespace ?? ""}
                            // The list changes; what is open does not. A tab holds
                            // the schema it was opened from, so browsing another one
                            // is browsing, not a decision to close anything.
                            onValueChange={(next) => void load(next)}
                            aria-label={t("bench.schema")}
                            options={namespaces.map((entry) => ({
                                value: entry.name,
                                label:
                                    entry.count === null || entry.count === undefined
                                        ? entry.name
                                        : `${entry.name} (${entry.count})`
                            }))}
                        />
                    )}

                    <div className="relative">
                        <Search className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                        <Input
                            className="ps-9"
                            placeholder={t("bench.findTable")}
                            aria-label={t("bench.findTable")}
                            value={find}
                            onChange={(event) => setFind(event.target.value)}
                        />
                    </div>

                    {/* Under the search rather than beside it: the sidebar is narrow,
                    and two controls on one line there is two controls nobody can
                    read the labels of. */}
                    <div className="flex items-center gap-2 px-1">
                        <span className="text-xs text-muted-foreground">{t("bench.orderBy")}</span>
                        <Select
                            value={order}
                            onValueChange={(next) => {
                                const chosen = next as RelationOrder;
                                setOrder(chosen);
                                try {
                                    window.localStorage.setItem(ORDER_KEY, chosen);
                                } catch {
                                    // The list is still ordered; it simply does not
                                    // remember, which is the right thing to lose.
                                }
                            }}
                            aria-label={t("bench.orderTables")}
                            className="h-7 flex-1 text-xs"
                            options={RELATION_ORDERS.map((entry) => ({
                                value: entry.value,
                                label: t(`bench.orders.${entry.value}`)
                            }))}
                        />
                    </div>

                    {shape === "sql" && canCreateTable && !readOnly ? (
                        <Button variant="secondary" size="sm" onClick={() => setCreating(true)}>
                            <Plus className="size-4" />
                            {t("newTable.open")}
                        </Button>
                    ) : null}

                    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain rounded-lg border border-border">
                        {relations === null ? (
                            <div className="flex flex-col gap-2 p-3" aria-hidden="true">
                                {[0, 1, 2, 3, 4].map((row) => (
                                    <Skeleton key={row} className="h-4 w-full" />
                                ))}
                            </div>
                        ) : shown.length === 0 ? (
                            <p className="p-3 text-xs text-muted-foreground">
                                {relations.length === 0 ? t("bench.emptyYet") : t("bench.noMatch")}
                            </p>
                        ) : (
                            <ul className="flex flex-col">
                                {shown.map((entry) => (
                                    <li key={`${entry.namespace}.${entry.name}`}>
                                        <button
                                            type="button"
                                            onClick={() =>
                                                change((was) =>
                                                    openTabs.openTable(was, namespace, entry.name)
                                                )
                                            }
                                            className={cn(
                                                "flex w-full items-center gap-2 px-3 py-1.5 text-start text-sm transition-colors hover:bg-card-hover",
                                                // What is in front, rather than
                                                // everything open: a sidebar with
                                                // six names lit says nothing about
                                                // which one is on the screen.
                                                active?.kind === "table" &&
                                                    active.relation === entry.name &&
                                                    active.namespace === namespace &&
                                                    "bg-muted text-foreground"
                                            )}
                                        >
                                            <Table2 className="size-3.5 shrink-0 text-muted-foreground" />
                                            <span
                                                className="min-w-0 flex-1 truncate"
                                                title={entry.name}
                                            >
                                                {entry.name}
                                            </span>
                                            {entry.rows !== null && (
                                                <RowEstimate rows={entry.rows} />
                                            )}
                                        </button>
                                    </li>
                                ))}
                            </ul>
                        )}
                    </div>
                </aside>

                <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3">
                    <TabStrip
                        tabs={tabs}
                        activeId={activeId}
                        shape={shape}
                        onFocus={(id) => change((was) => openTabs.focusTab(was, id))}
                        onClose={(id) => change((was) => openTabs.closeTab(was, id))}
                        onCloseOthers={(id) => change((was) => openTabs.closeOthers(was, id))}
                        onCloseAll={() => change(() => openTabs.NO_TABS)}
                        onNewQuery={() => change((was) => openTabs.openQuery(was))}
                        onStats={canWatch ? () => change((was) => openTabs.openStats(was)) : undefined}
                    />

                    {readOnly && (
                        <span className="text-xs text-muted-foreground">{t("bench.readOnly")}</span>
                    )}

                    {error && (
                        <p
                            role="alert"
                            className="rounded-md bg-danger-soft px-3 py-2 text-sm text-danger-ink"
                        >
                            {error}
                        </p>
                    )}

                    {tabs.length === 0 ? (
                        <Card>
                            <CardBody className="p-8 text-center text-sm text-muted-foreground">
                                {t("bench.pick")}
                            </CardBody>
                        </Card>
                    ) : (
                        tabs.map((entry) => {
                            // Built once it has been looked at, and kept from then
                            // on. Hidden rather than unmounted is the whole point of
                            // the strip: coming back to a table means coming back to
                            // the page, the sort and the filter that were on it.
                            if (!built.has(entry.id)) return null;
                            const front = entry.id === activeId;
                            return (
                                <div
                                    key={entry.id}
                                    className={
                                        front ? "flex min-h-0 min-w-0 flex-1 flex-col" : "hidden"
                                    }
                                >
                                    {entry.kind === "table" ? (
                                        <RowsPanel
                                            namespace={entry.namespace}
                                            relation={entry.relation}
                                            shape={shape}
                                            readOnly={readOnly}
                                        />
                                    ) : entry.kind === "stats" ? (
                                        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
                                            <StatsPanel />
                                        </div>
                                    ) : (
                                        <QueryPanel
                                            shape={shape}
                                            statement={entry.statement}
                                            onStatement={(text) =>
                                                change((was) =>
                                                    openTabs.writeStatement(was, entry.id, text)
                                                )
                                            }
                                        />
                                    )}
                                </div>
                            );
                        })
                    )}
                </div>
            </div>
            <NewTableDialog
                open={creating}
                onOpenChange={setCreating}
                namespace={namespace}
                onCreated={(created) => {
                    void load(namespace).then(() =>
                        change((was) => openTabs.openTable(was, namespace, created))
                    );
                }}
            />
        </DataSourceProvider>
    );
}

/**
 * A table's size in the list, as the estimate it is.
 *
 * Every engine's figure here is kept rather than counted - Postgres's stats,
 * InnoDB's `TABLE_ROWS`, MongoDB's metadata - so it is drawn short and marked
 * (`~1.2k`), and the whole figure is in the label for a screen reader and in
 * the tooltip, the way the table header of a desktop client says "estimated".
 */
function RowEstimate({ rows }: { rows: number }) {
    const numberLocale = useDisplayFormat().numberLocale;
    const t = useTranslations("databases");
    const locale = useLocale();
    const short = new Intl.NumberFormat(locale, {
        notation: "compact",
        maximumFractionDigits: 1
    }).format(rows);
    const full = t("bench.rowsEstimate", { count: new Intl.NumberFormat(numberLocale).format(rows) });
    return (
        <span className="shrink-0 text-xs text-muted-foreground" title={full} aria-label={full}>
            ~{short}
        </span>
    );
}

/** The selection as JSON, which is what somebody pasting into an editor wants. */
function rowsAsJson(rows: readonly Record<string, unknown>[]): string {
    if (rows.length === 0) return "";
    return JSON.stringify(rows.length === 1 ? rows[0] : rows, null, 2);
}

/**
 * The selection as tab-separated text, with a header row.
 *
 * What a spreadsheet reads when it is pasted into, which is the other half of
 * why anybody copies rows out of a database at all.
 */
function rowsAsText(
    rows: readonly Record<string, unknown>[],
    columns: readonly DataColumn[]
): string {
    if (rows.length === 0) return "";
    const header = columns.map((column) => spreadsheetSafe(column.name)).join("\t");
    const body = rows.map((row) =>
        columns.map((column) => spreadsheetSafe(cellText(row[column.name]))).join("\t")
    );
    return [header, ...body].join("\n");
}

/**
 * One cell, open for editing.
 *
 * Enter commits and Escape abandons, which is what every grid does - and the
 * commit is deliberate rather than automatic. A cell that saved on blur would
 * write to the database because somebody clicked somewhere else, and that is the
 * single worst thing a database client can do.
 *
 * Leaving it also abandons, for the same reason: the safe reading of "I clicked
 * away" is that the edit was not meant.
 */
function CellEditor({
    value,
    saving,
    onChange,
    onCommit,
    onCancel
}: {
    value: string;
    saving: boolean;
    onChange: (next: string) => void;
    onCommit: () => void;
    onCancel: () => void;
}) {
    const t = useTranslations("databases");
    return (
        <span className="flex items-center gap-1">
            <input
                autoFocus
                value={value}
                disabled={saving}
                spellCheck={false}
                onChange={(event) => onChange(event.target.value)}
                onClick={(event) => event.stopPropagation()}
                onDoubleClick={(event) => event.stopPropagation()}
                onKeyDown={(event) => {
                    if (event.key === "Enter") {
                        event.preventDefault();
                        onCommit();
                    }
                    if (event.key === "Escape") {
                        event.preventDefault();
                        onCancel();
                    }
                }}
                onBlur={onCancel}
                className="min-w-0 flex-1 rounded border border-border-strong bg-background px-1 py-0.5 font-mono text-xs outline-none"
                aria-label={t("bench.newValue")}
            />
            {/* Pressed with the pointer rather than the keyboard: the field's own
                blur would otherwise abandon the edit before the button was
                reached, so both act on pointer-down. */}
            <button
                type="button"
                aria-label={t("bench.saveValue")}
                title={t("bench.save")}
                disabled={saving}
                onMouseDown={(event) => {
                    event.preventDefault();
                    onCommit();
                }}
                className="text-success shrink-0 rounded p-0.5 hover:bg-muted"
            >
                {saving ? (
                    <Loader2 className="size-3.5 animate-spin" />
                ) : (
                    <Check className="size-3.5" />
                )}
            </button>
            <button
                type="button"
                aria-label={t("bench.leaveAsWas")}
                title={t("bench.cancel")}
                onMouseDown={(event) => {
                    event.preventDefault();
                    onCancel();
                }}
                className="text-muted-foreground shrink-0 rounded p-0.5 hover:bg-muted"
            >
                <X className="size-3.5" />
            </button>
        </span>
    );
}

/** A page of rows, with the controls that move through them. */
function RowsPanel({
    namespace,
    relation,
    shape,
    readOnly
}: {
    namespace: string | null;
    relation: string;
    shape: string;
    /** Whether the connection refuses writes. Editing is not offered at all on
     *  one that does - a cell that opens and then fails on save is worse than a
     *  cell that never opened. */
    readOnly: boolean;
}) {
    const t = useTranslations("databases");
    const source = useDataSource();
    const [page, setPage] = useState<DataPage | null>(null);
    const [offset, setOffset] = useState(0);
    const [cursor, setCursor] = useState<string | null>(null);
    const [filter, setFilter] = useState("");
    const [applied, setApplied] = useState("");
    const [orderBy, setOrderBy] = useState<string | null>(null);
    const [descending, setDescending] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const [opened, setOpened] = useState<KeyValueView | null>(null);
    /** Which rows are picked out, by their index on this page. A page is the
     *  unit here: an index means nothing once the offset moves, so the set is
     *  emptied whenever the rows underneath change. */
    const [picked, setPicked] = useState<ReadonlySet<number>>(new Set());
    /** Where a Shift-range reaches back to: the last row clicked on its own. */
    const [anchor, setAnchor] = useState<number | null>(null);
    /** The cell being edited, and what is currently typed into it. */
    const [editing, setEditing] = useState<{ row: number; column: string } | null>(null);
    const [draft, setDraft] = useState("");
    const [saving, setSaving] = useState(false);
    const [adding, setAdding] = useState(false);
    const [removing, setRemoving] = useState(false);
    const [notice, setNotice] = useState("");

    const read = useCallback(async () => {
        setBusy(true);
        setError("");
        const result = await source.rows(namespace, relation, {
            limit: PAGE,
            offset,
            orderBy,
            descending,
            filter: applied || null,
            cursor
        });
        setBusy(false);
        if (result.error) {
            setError(result.error);
            setPage(null);
            return;
        }
        setPage(result.page ?? null);
    }, [source, namespace, relation, offset, orderBy, descending, applied, cursor]);

    useEffect(() => {
        void read();
    }, [read]);

    // A different table is a different page, a different sort and a different
    // filter. Carrying any of them over shows somebody the wrong rows under the
    // right heading.
    useEffect(() => {
        setOffset(0);
        setCursor(null);
        setOrderBy(null);
        setDescending(false);
        setFilter("");
        setApplied("");
        setOpened(null);
        setNotice("");
    }, [relation, namespace]);

    // A selection is a set of positions on the page in front of somebody. The
    // moment the rows underneath change - another page, another sort, another
    // filter - those positions point at different rows, so the set goes rather
    // than quietly coming to mean something else.
    useEffect(() => {
        setPicked(new Set());
        setAnchor(null);
        setEditing(null);
    }, [page]);

    const columns = page?.columns ?? [];
    const cursorPaged = shape === "keyvalue";
    /** The columns that identify a row. No primary key means no way to aim an
     *  edit at one row, which is what decides whether editing exists at all. */
    const keyColumns = useMemo(() => columns.filter((column) => column.primaryKey), [columns]);
    const editable = !readOnly && !cursorPaged && keyColumns.length > 0;
    /** Rows can be added to any table of a SQL engine that is not read-only;
     *  removing them needs a key to aim at, like editing does. */
    const insertable = !readOnly && shape === "sql" && columns.length > 0;

    /** What a click on a row means, read the way every list in Polaris reads it. */
    const pick = (
        index: number,
        event: { metaKey: boolean; ctrlKey: boolean; shiftKey: boolean }
    ) => {
        if (event.shiftKey && anchor !== null) {
            const [from, to] = anchor <= index ? [anchor, index] : [index, anchor];
            const range = new Set(picked);
            for (let at = from; at <= to; at += 1) range.add(at);
            setPicked(range);
            return;
        }
        if (event.metaKey || event.ctrlKey) {
            const next = new Set(picked);
            if (next.has(index)) next.delete(index);
            else next.add(index);
            setPicked(next);
            setAnchor(index);
            return;
        }
        setPicked(new Set([index]));
        setAnchor(index);
    };

    /**
     * Right-clicking a row that is not in the selection takes it over.
     *
     * The same rule the file browser follows, and the reason it exists is the
     * accident it prevents: right-clicking one row while four others are
     * selected, and having the menu act on the four.
     */
    /**
     * The cell the menu was opened on.
     *
     * The menu hangs off the row, because a row is what most of it is about - but
     * half of what somebody wants from a right press is about the value under the
     * pointer, and it was answering with "the first column that is not a key"
     * instead. Recorded on the way in, cleared with the menu.
     */
    const [menuCell, setMenuCell] = useState<{ row: number; column: string } | null>(null);

    const adoptForMenu = (index: number) => {
        if (picked.has(index)) return;
        setPicked(new Set([index]));
        setAnchor(index);
    };

    /** The rows behind the current selection, in the order they are drawn. */
    const pickedRows = useMemo(
        () => (page?.rows ?? []).filter((_row, index) => picked.has(index)),
        [page, picked]
    );

    /** The picked rows' primary keys, which is all a removal is told. */
    const pickedKeys = useMemo(
        () =>
            pickedRows.map((row) => {
                const key: Record<string, unknown> = {};
                for (const column of keyColumns) key[column.name] = row[column.name];
                return key;
            }),
        [pickedRows, keyColumns]
    );

    const copy = (text: string) => {
        void writeClipboardText(text).catch(() => undefined);
    };

    /** Start editing a cell, with what is in it already typed. */
    const beginEdit = (index: number, column: DataColumn) => {
        if (!editable || column.primaryKey) return;
        const value = (page?.rows[index] ?? {})[column.name];
        setEditing({ row: index, column: column.name });
        setDraft(value === null || value === undefined ? "" : cellText(value));
    };

    /**
     * Commit the cell, then read the page again.
     *
     * Re-read rather than patched in place: the engine may have stored something
     * other than what was typed - a trimmed string, a rounded number, a trigger's
     * doing - and a grid that showed the typed value would be lying about what is
     * in the database until the next refresh.
     */
    const commitEdit = async () => {
        const target = editing;
        if (!target || !page) return;
        const row = page.rows[target.row];
        const column = columns.find((entry) => entry.name === target.column);
        if (!row || !column) {
            setEditing(null);
            return;
        }
        const before = row[target.column];
        const wanted = draft === "" && column.nullable ? null : draft;
        // Nothing typed is nothing to send. A no-op UPDATE still writes a row
        // version and still fires triggers.
        if (wanted === (before === null || before === undefined ? null : cellText(before))) {
            setEditing(null);
            return;
        }

        setSaving(true);
        setError("");
        const key: Record<string, unknown> = {};
        for (const entry of keyColumns) key[entry.name] = row[entry.name];
        const result = await source.updateCell({
            namespace,
            relation,
            column: target.column,
            value: wanted,
            key
        });
        setSaving(false);
        setEditing(null);
        if (result.error) {
            setError(result.error);
            return;
        }
        if (result.changed === 0) {
            // The row was there when the page was drawn and is not now, or its
            // key has moved. Said rather than swallowed: a silent no-op reads as
            // a save that worked.
            setError(t("bench.rowGone"));
        }
        await read();
    };

    return (
        <div className="flex min-h-0 flex-1 flex-col gap-2">
            <div className="flex flex-wrap items-center gap-2">
                <form
                    className="relative min-w-48 flex-1"
                    onSubmit={(event) => {
                        event.preventDefault();
                        setOffset(0);
                        setCursor(null);
                        setApplied(filter);
                    }}
                >
                    <Search className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                    <Input
                        className="ps-9"
                        placeholder={cursorPaged ? t("bench.matchKeys") : t("bench.findRows")}
                        aria-label={t("bench.filterRows")}
                        value={filter}
                        onChange={(event) => setFilter(event.target.value)}
                    />
                </form>
                {insertable ? (
                    <Button size="sm" variant="secondary" onClick={() => setAdding(true)}>
                        <Plus className="size-4" />
                        {t("newRow.open")}
                    </Button>
                ) : null}
                {editable && picked.size > 0 ? (
                    <Button
                        size="icon"
                        variant="ghost"
                        title={t("deleteRows.open", { count: picked.size })}
                        aria-label={t("deleteRows.open", { count: picked.size })}
                        onClick={() => setRemoving(true)}
                    >
                        <Trash2 className="size-4" />
                    </Button>
                ) : null}
                <Button
                    size="icon"
                    variant="ghost"
                    title={t("bench.refresh")}
                    aria-label={t("bench.refresh")}
                    onClick={() => void read()}
                >
                    {busy ? (
                        <Loader2 className="size-4 animate-spin" />
                    ) : (
                        <RefreshCw className="size-4" />
                    )}
                </Button>
                <span className="text-xs text-muted-foreground">
                    {picked.size > 0
                        ? t("bench.selected", { count: picked.size })
                        : page
                          ? cursorPaged
                              ? page.total === null
                                  ? t("bench.keys", { count: page.rows.length })
                                  : t("bench.keysOf", {
                                        count: page.rows.length,
                                        total: page.total
                                    })
                              : page.total === null
                                ? t("bench.rows", {
                                      from: page.rows.length === 0 ? 0 : offset + 1,
                                      to: offset + page.rows.length
                                  })
                                : t(page.estimated ? "bench.rowsOfAbout" : "bench.rowsOf", {
                                      from: page.rows.length === 0 ? 0 : offset + 1,
                                      to: offset + page.rows.length,
                                      total: page.total
                                  })
                          : ""}
                </span>
                <div className="flex items-center gap-1">
                    <Button
                        size="icon"
                        variant="ghost"
                        title={t("bench.previous")}
                        aria-label={t("bench.previous")}
                        disabled={cursorPaged || offset === 0}
                        onClick={() => setOffset(Math.max(0, offset - PAGE))}
                    >
                        <ChevronLeft className="size-4" />
                    </Button>
                    <Button
                        size="icon"
                        variant="ghost"
                        title={t("bench.next")}
                        aria-label={t("bench.next")}
                        disabled={cursorPaged ? !page?.cursor : (page?.rows.length ?? 0) < PAGE}
                        onClick={() => {
                            if (cursorPaged) setCursor(page?.cursor ?? null);
                            else setOffset(offset + PAGE);
                        }}
                    >
                        <ChevronRight className="size-4" />
                    </Button>
                </div>
            </div>

            {error && (
                <p
                    role="alert"
                    className="rounded-md bg-danger-soft px-3 py-2 text-sm text-danger-ink"
                >
                    {error}
                </p>
            )}
            {notice && !error ? (
                <p role="status" className="text-xs text-muted-foreground">
                    {notice}
                </p>
            ) : null}

            <div className="min-h-0 flex-1 overflow-auto overscroll-contain rounded-lg border border-border">
                {page === null ? (
                    <div className="flex flex-col gap-2 p-3" aria-hidden="true">
                        {[0, 1, 2, 3, 4, 5].map((row) => (
                            <Skeleton key={row} className="h-4 w-full" />
                        ))}
                    </div>
                ) : (
                    <table className="w-full text-sm">
                        <thead className="sticky top-0 bg-surface/95 text-start text-xs text-muted-foreground backdrop-blur">
                            <tr>
                                {columns.map((column) => (
                                    <SortableHeader
                                        key={column.name}
                                        column={column}
                                        sortable={!cursorPaged}
                                        active={orderBy === column.name}
                                        descending={descending}
                                        onSort={() => {
                                            setOffset(0);
                                            if (orderBy === column.name) setDescending(!descending);
                                            else {
                                                setOrderBy(column.name);
                                                setDescending(false);
                                            }
                                        }}
                                    />
                                ))}
                            </tr>
                        </thead>
                        <tbody>
                            {page.rows.length === 0 ? (
                                <tr>
                                    <td
                                        colSpan={Math.max(1, columns.length)}
                                        className="px-3 py-8 text-center text-muted-foreground"
                                    >
                                        {applied ? t("bench.noMatchThat") : t("bench.empty")}
                                    </td>
                                </tr>
                            ) : (
                                page.rows.map((row, index) => (
                                    <ContextMenu key={index}>
                                        <ContextMenuTrigger asChild>
                                            <tr
                                                className={cn(
                                                    "border-t border-border",
                                                    "cursor-default hover:bg-card-hover",
                                                    picked.has(index) &&
                                                        "bg-primary/10 hover:bg-primary/15"
                                                )}
                                                onContextMenu={() => adoptForMenu(index)}
                                                onClick={(event) => {
                                                    if (cursorPaged) {
                                                        void source
                                                            .redisValue(namespace, String(row.key))
                                                            .then((result) => {
                                                                if (result.error)
                                                                    setError(result.error);
                                                                else
                                                                    setOpened(result.value ?? null);
                                                            });
                                                        return;
                                                    }
                                                    pick(index, event);
                                                }}
                                            >
                                                {columns.map((column) => {
                                                    const open =
                                                        editing?.row === index &&
                                                        editing.column === column.name;
                                                    return (
                                                        <td
                                                            key={column.name}
                                                            className={cn(
                                                                "max-w-xs px-3 py-1.5 align-top font-mono text-xs",
                                                                !open && "truncate"
                                                            )}
                                                            title={
                                                                open
                                                                    ? undefined
                                                                    : cellText(row[column.name])
                                                            }
                                                            onContextMenu={() =>
                                                                setMenuCell({
                                                                    row: index,
                                                                    column: column.name
                                                                })
                                                            }
                                                            onDoubleClick={() =>
                                                                beginEdit(index, column)
                                                            }
                                                        >
                                                            {open ? (
                                                                <CellEditor
                                                                    value={draft}
                                                                    saving={saving}
                                                                    onChange={setDraft}
                                                                    onCommit={() =>
                                                                        void commitEdit()
                                                                    }
                                                                    onCancel={() =>
                                                                        setEditing(null)
                                                                    }
                                                                />
                                                            ) : (
                                                                cell(
                                                                    row[column.name],
                                                                    t("bench.emptyValue")
                                                                )
                                                            )}
                                                        </td>
                                                    );
                                                })}
                                            </tr>
                                        </ContextMenuTrigger>
                                        <ContextMenuContent className="w-60">
                                            {(() => {
                                                // The column under the pointer,
                                                // which is what the top of this
                                                // menu is about. Null only if the
                                                // press landed between cells.
                                                const on =
                                                    menuCell?.row === index
                                                        ? columns.find(
                                                              (column) =>
                                                                  column.name === menuCell.column
                                                          )
                                                        : undefined;
                                                if (!on) return null;
                                                const value = row[on.name];
                                                return (
                                                    <>
                                                        <ContextMenuLabel>
                                                            {on.name}
                                                        </ContextMenuLabel>
                                                        <ContextMenuItem
                                                            onSelect={() => copy(cellText(value))}
                                                        >
                                                            <Copy className="size-3.5" />
                                                            {t("bench.copyValue")}
                                                        </ContextMenuItem>
                                                        <ContextMenuItem
                                                            onSelect={() =>
                                                                setFilter(cellText(value))
                                                            }
                                                        >
                                                            <Search className="size-3.5" />
                                                            {t("bench.findLike")}
                                                        </ContextMenuItem>
                                                        {editable && !on.primaryKey ? (
                                                            <ContextMenuItem
                                                                onSelect={() =>
                                                                    beginEdit(index, on)
                                                                }
                                                            >
                                                                <Pencil className="size-3.5" />
                                                                {t("bench.editValue")}
                                                                <MenuShortcut>
                                                                    {t("bench.doubleClick")}
                                                                </MenuShortcut>
                                                            </ContextMenuItem>
                                                        ) : null}
                                                        <ContextMenuSeparator />
                                                    </>
                                                );
                                            })()}
                                            <ContextMenuItem
                                                onSelect={() => copy(rowsAsJson(pickedRows))}
                                            >
                                                <Copy className="size-3.5" />
                                                {picked.size > 1
                                                    ? t("bench.copyRowsJson", {
                                                          count: picked.size
                                                      })
                                                    : t("bench.copyRowJson")}
                                            </ContextMenuItem>
                                            <ContextMenuItem
                                                onSelect={() =>
                                                    copy(rowsAsText(pickedRows, columns))
                                                }
                                            >
                                                <Copy className="size-3.5" />
                                                {t("bench.copyText")}
                                            </ContextMenuItem>
                                            {editable ? (
                                                <>
                                                    <ContextMenuSeparator />
                                                    <ContextMenuItem
                                                        className="text-danger"
                                                        onSelect={() => setRemoving(true)}
                                                    >
                                                        <Trash2 className="size-3.5" />
                                                        {t("deleteRows.open", {
                                                            count: Math.max(1, picked.size)
                                                        })}
                                                    </ContextMenuItem>
                                                </>
                                            ) : null}
                                        </ContextMenuContent>
                                    </ContextMenu>
                                ))
                            )}
                        </tbody>
                    </table>
                )}
            </div>

            {opened && <KeyPanel value={opened} onClose={() => setOpened(null)} />}

            {insertable ? (
                <NewRowDialog
                    open={adding}
                    onOpenChange={setAdding}
                    namespace={namespace}
                    relation={relation}
                    columns={columns}
                    onAdded={() => {
                        setNotice(t("newRow.added"));
                        void read();
                    }}
                />
            ) : null}
            {editable ? (
                <DeleteRowsDialog
                    open={removing && pickedKeys.length > 0}
                    onOpenChange={setRemoving}
                    namespace={namespace}
                    relation={relation}
                    keys={pickedKeys}
                    onDeleted={(changed) => {
                        setNotice(t("deleteRows.done", { count: changed }));
                        void read();
                    }}
                />
            ) : null}
        </div>
    );
}

function SortableHeader({
    column,
    sortable,
    active,
    descending,
    onSort
}: {
    column: DataColumn;
    sortable: boolean;
    active: boolean;
    descending: boolean;
    onSort: () => void;
}) {
    return (
        <th className="whitespace-nowrap px-3 py-2 font-medium">
            <button
                type="button"
                disabled={!sortable}
                onClick={onSort}
                title={column.type}
                className={cn(
                    "flex items-center gap-1",
                    sortable && "hover:text-foreground",
                    active && "text-foreground"
                )}
            >
                {column.name}
                {column.primaryKey && <span className="text-primary">*</span>}
                {active && <span aria-hidden="true">{descending ? "↓" : "↑"}</span>}
            </button>
        </th>
    );
}

/** What one Redis key holds, beside the list. */
function KeyPanel({ value, onClose }: { value: KeyValueView; onClose: () => void }) {
    const t = useTranslations("databases");
    return (
        <Card>
            <CardBody className="flex flex-col gap-2">
                <div className="flex items-center gap-2">
                    <span className="min-w-0 flex-1 truncate font-mono text-sm" title={value.key}>
                        {value.key}
                    </span>
                    <span className="shrink-0 text-xs text-muted-foreground">
                        {value.type}
                        {value.ttl === null
                            ? ""
                            : t("bench.expires", { seconds: Math.round(value.ttl / 1000) })}
                    </span>
                    <Button size="sm" variant="ghost" onClick={onClose}>
                        {t("tabs.close")}
                    </Button>
                </div>
                {value.value !== null ? (
                    // A value that is JSON (an object or a list) is painted as
                    // JSON; a plain string or counter stays as it is stored.
                    /^\s*[[{]/.test(value.value) && isValidJson(value.value) ? (
                        <JsonView value={value.value} label={value.key} className="max-h-64" />
                    ) : (
                        <pre className="max-h-64 overflow-auto overscroll-contain whitespace-pre-wrap break-all rounded bg-muted p-2 font-mono text-xs">
                            {value.value}
                        </pre>
                    )
                ) : value.entries ? (
                    <div className="max-h-64 overflow-auto overscroll-contain rounded border border-border">
                        <table className="w-full text-xs">
                            <tbody>
                                {value.entries.map((entry, index) => (
                                    <tr
                                        key={index}
                                        className="border-t border-border first:border-t-0"
                                    >
                                        {entry.field !== "" && (
                                            <td className="w-40 truncate px-2 py-1 font-mono text-muted-foreground">
                                                {entry.field}
                                            </td>
                                        )}
                                        <td className="px-2 py-1 font-mono">{entry.value}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                ) : (
                    <p className="text-xs text-muted-foreground">
                        {t("bench.cannotRead", { type: value.type })}
                    </p>
                )}
                {value.truncated && (
                    <p className="text-xs text-muted-foreground">{t("bench.truncated")}</p>
                )}
            </CardBody>
        </Card>
    );
}

/** The statement box, and what came back. */
function QueryPanel({
    shape,
    statement: kept,
    onStatement
}: {
    shape: string;
    /** What was in the box last time this tab was on the screen, or when the
     *  page was last loaded. */
    statement: string;
    onStatement: (statement: string) => void;
}) {
    const t = useTranslations("databases");
    // The run key in force, printed beside the button.
    const runKey = useShortcutHint("databases.run");
    const source = useDataSource();
    const [statement, setStatement] = useState(kept);
    const [results, setResults] = useState<QueryResult[] | null>(null);
    const [running, setRunning] = useState(false);
    const [error, setError] = useState("");

    /**
     * Handed up to the tab so a reload does not empty the box - but not on every
     * keystroke. The tab needs to know what is in here in time for a reload, and
     * that is a wait measured in seconds, so a pause in the typing is early
     * enough and costs one write instead of one per character.
     */
    useEffect(() => {
        if (statement === kept) return;
        const timer = setTimeout(() => onStatement(statement), 400);
        return () => clearTimeout(timer);
    }, [statement, kept, onStatement]);

    const run = async () => {
        if (!statement.trim() || running) return;
        setRunning(true);
        setError("");
        const result = await source.run(statement);
        setRunning(false);
        if (result.error) {
            setError(result.error);
            setResults(null);
            return;
        }
        setResults(result.results ?? []);
    };

    return (
        <div className="flex min-h-0 flex-1 flex-col gap-2">
            {/* Painted while it is typed, through the same surface the code
                viewer and the snippet editor use - a transparent textarea over
                the highlighted text, so the caret lands where the character is.
                A statement box with no color is the one part of a database
                client where an unclosed quote is invisible until the engine
                refuses the whole thing.

                Only SQL is painted. A key-value store's commands are not SQL and
                highlighting them as if they were would color the wrong words,
                which is worse than coloring none. */}
            <div
                className="h-32 shrink-0 overflow-hidden rounded-lg border border-border bg-surface focus-within:border-border-strong"
                onKeyDown={(event) => {
                    // The shortcut every client has: run it without reaching for
                    // the mouse, and a newline still just makes a newline.
                    if (shortcutPressed(event, "databases.run")) {
                        event.preventDefault();
                        void run();
                    }
                }}
            >
                <CodeSurface
                    code={statement}
                    language={shape === "sql" ? "sql" : null}
                    onChange={setStatement}
                    ariaLabel={placeholderFor(shape)}
                    className="h-full"
                />
            </div>
            <div className="flex items-center gap-2">
                <Button onClick={() => void run()} disabled={!statement.trim() || running}>
                    {running ? (
                        <Loader2 className="size-4 animate-spin" />
                    ) : (
                        <Play className="size-4" />
                    )}
                    {t("bench.run")}
                </Button>
                {runKey ? <span className="text-xs text-muted-foreground">{runKey}</span> : null}
            </div>

            {error && (
                <p
                    role="alert"
                    className="rounded-md bg-danger-soft px-3 py-2 text-sm text-danger-ink"
                >
                    {error}
                </p>
            )}

            <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto overscroll-contain">
                {results?.map((result, index) => (
                    <div key={index} className="rounded-lg border border-border">
                        <div className="flex items-center gap-2 border-b border-border px-3 py-1.5 text-xs text-muted-foreground">
                            <span
                                className="min-w-0 flex-1 truncate font-mono"
                                title={result.statement}
                            >
                                {result.statement}
                            </span>
                            <span className="shrink-0">
                                {result.affected === null
                                    ? t("bench.resultRows", {
                                          count: result.rows.length,
                                          ms: result.ms
                                      })
                                    : t("bench.resultChanged", {
                                          count: result.affected,
                                          ms: result.ms
                                      })}
                            </span>
                        </div>
                        {result.note && (
                            <p className="border-b border-border px-3 py-1 text-xs text-warning">
                                {dataText(t, result.note)}
                            </p>
                        )}
                        {result.rows.length > 0 && (
                            <div className="max-h-72 overflow-auto overscroll-contain">
                                <table className="w-full text-xs">
                                    <thead className="bg-surface/60 text-start text-muted-foreground">
                                        <tr>
                                            {result.columns.map((column) => (
                                                <th
                                                    key={column}
                                                    className="px-3 py-1.5 font-medium"
                                                >
                                                    {column}
                                                </th>
                                            ))}
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {result.rows.map((row, rowIndex) => (
                                            <tr key={rowIndex} className="border-t border-border">
                                                {row.map((value, cellIndex) => (
                                                    <td
                                                        key={cellIndex}
                                                        className="max-w-xs truncate px-3 py-1 font-mono"
                                                        title={cellText(value)}
                                                    >
                                                        {cell(value, t("bench.emptyValue"))}
                                                    </td>
                                                ))}
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        )}
                    </div>
                ))}
            </div>
        </div>
    );
}

function placeholderFor(shape: string): string {
    if (shape === "keyvalue") return "GET some:key";
    if (shape === "document") return '{ "find": "users", "limit": 20 }';
    return "SELECT * FROM users LIMIT 20";
}

/** A value as a cell draws it. Null is said rather than left blank, because an
 *  empty string and a null are different things and a grid that shows both as
 *  nothing is lying about one of them. */
function cell(value: unknown, emptyWord: string): React.ReactNode {
    if (value === null || value === undefined) {
        return <span className="text-muted-foreground">null</span>;
    }
    if (value === "") return <span className="text-muted-foreground">{emptyWord}</span>;
    return cellText(value);
}

function cellText(value: unknown): string {
    if (value === null || value === undefined) return "null";
    if (typeof value === "object") return JSON.stringify(value);
    return String(value);
}
