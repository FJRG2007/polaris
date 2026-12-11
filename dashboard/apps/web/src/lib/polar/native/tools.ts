/**
 * The native engine's tools.
 *
 * Names and input shapes follow Claude Code's built-in tools
 * (https://code.claude.com/docs/en/tools-reference): they are the interface
 * Polaris already reads from hook payloads - `TodoWrite` in session-asks,
 * `AskUserQuestion` and `ExitPlanMode` on the permission route, `Task` in
 * session-subagents - so a native session's events land in the same code as a
 * Claude Code session's. The behavior each one documents (read-before-edit, a
 * unique match, the 2-minute default and 10-minute ceiling on a command,
 * results sorted by modification time and capped at 100) is kept; the wording
 * is Polaris's own.
 *
 * Every tool acts through a `Workspace`, so it runs the same in a session
 * container and on the person's computer. Server-free.
 */

import { z } from "zod";
import * as os from "node:os";
import * as path from "node:path";
import * as fs from "node:fs/promises";
import { lspTool } from "@/lib/polar/native/lsp-tool";
import { afterWrite } from "@/lib/polar/native/post-edit";
import { webFetchTool, webSearchTool, type WebClient } from "@/lib/polar/native/web";
import { monitorTool, stopMonitor, type MonitorJob } from "@/lib/polar/native/monitor";
import { notebookEditTool, parseNotebook, renderNotebook } from "@/lib/polar/native/notebook";
import { TASK_TOOLS, enterPlanModeTool } from "@/lib/polar/native/task-tools";
import { confineIn, within, type PathAccess } from "@/lib/polar/native/paths";
import { outputSince, type BackgroundProcess, type Workspace } from "@/lib/polar/native/workspace";
import { agentTool, sendMessageTool, type AgentInput, type AgentJob, type SubagentType } from "@/lib/polar/native/agent-tool";
import { enterWorktreeTool, exitWorktreeTool, type WorktreeState } from "@/lib/polar/native/worktree";
import { CRON_TOOLS, type CronJob } from "@/lib/polar/native/cron";
import { nestedMemoryFor, type PathRule } from "@/lib/polar/native/rules";
import { globToRegExp } from "@/lib/polar/native/glob";

// `auto` asks only before what `classifyActionRisk` (lib/agents/action-risk.ts) calls risky.
export const PERMISSION_MODES = ["default", "acceptEdits", "plan", "bypassPermissions", "auto"] as const;
export type PermissionMode = (typeof PERMISSION_MODES)[number];

/** What a tool needs a person's yes for, before it runs. */
export type ToolGate = "none" | "edit" | "shell" | "web" | "mcp" | "ask";

export interface TodoItem {
    content: string;
    status: "pending" | "in_progress" | "completed";
    activeForm: string;
}

export interface ShellJob {
    readonly command: string;
    /** What the model said the command does, for the stop notice. */
    readonly description?: string;
    readonly process: BackgroundProcess;
    /** How much of its output has already been handed back, as an offset
     *  into the whole stream (`outputSince`). */
    readAt: number;
    /** When it is stopped if it is still running (ms since the epoch);
     *  absent runs until it exits or the session ends. */
    readonly deadline?: number;
    /** Set once the model was told the command ended, so it is told once. */
    reported?: boolean;
}

/** One task of TaskCreate's list (`task-tools.ts`). */
export interface TaskRecord {
    readonly id: string;
    subject: string;
    description: string;
    activeForm?: string;
    status: "pending" | "in_progress" | "completed";
    owner?: string;
    blocks: string[];
    blockedBy: string[];
    metadata?: Record<string, unknown>;
}

/** What one session's tools remember between calls. */
export interface SessionState {
    cwd: string;
    mode: PermissionMode;
    /** The mode EnterPlanMode left, which ExitPlanMode goes back to. */
    modeBeforePlan: PermissionMode | null;
    /** Files read in this session, by absolute path, with the mtime seen. */
    readonly read: Map<string, number>;
    todos: TodoItem[];
    readonly shells: Map<string, ShellJob>;
    nextShell: number;
    /** TaskCreate's tasks by id, mirrored into `todos`. */
    readonly tasks: Map<string, TaskRecord>;
    nextTask: number;
    /** Monitor's watches by id (`monitor.ts`). */
    readonly monitors: Map<string, MonitorJob>;
    nextMonitor: number;
    /** WebSearch calls made, against its session ceiling. */
    webSearches: number;
    /** Folders the person added (`/add-dir`): the file tools and the shell's
     *  folder may be there as well as in the workspace. */
    readonly dirs: string[];
    /** Folders the file tools may read but never write: the session's
     *  skills, its memory files, the files long outputs are saved to. */
    readonly readRoots: string[];
    /** Instruction files already handed to the model, by path: the ones
     *  the session started with, then subfolder ones as `Read` meets them. */
    readonly memoryLoaded: Set<string>;
    /** `.claude/rules` files that apply only to some paths (`rules.ts`). */
    pathRules: PathRule[];
    /** Subagents by id: running in the background, or finished and
     *  resumable with Agent's `resume`. */
    readonly agents: Map<string, AgentJob>;
    /** The worktree the session moved into with EnterWorktree. */
    worktree: WorktreeState | null;
    /** CronCreate's prompts by id (`cron.ts`). */
    readonly crons: Map<string, CronJob>;
    nextCron: number;
    /** Deferred tools ToolSearch loaded, by name (`tool-search.ts`). */
    readonly loadedTools: Set<string>;
    /** Where long command outputs are saved; made on first use. */
    outputDir: string | null;
    /** The custom subagent types (`.claude/agents`), for Agent. */
    subagentTypes: readonly SubagentType[];
    /** How long a background command may run when no timeout is given:
     *  none in a session someone works in, 10 minutes in a one-turn run. */
    backgroundLimitMs: number | null;
}

export function sessionState(root: string, mode: PermissionMode = "default"): SessionState {
    return {
        cwd: root,
        mode,
        modeBeforePlan: null,
        read: new Map(),
        todos: [],
        shells: new Map(),
        nextShell: 1,
        tasks: new Map(),
        nextTask: 1,
        monitors: new Map(),
        nextMonitor: 1,
        webSearches: 0,
        dirs: [],
        readRoots: [],
        memoryLoaded: new Set(),
        pathRules: [],
        agents: new Map(),
        worktree: null,
        crons: new Map(),
        nextCron: 1,
        loadedTools: new Set(),
        outputDir: null,
        subagentTypes: [],
        backgroundLimitMs: null
    };
}

/** The absolute path for a path the model gave, or why it may not be used:
 *  inside the workspace, an added folder, or (reading) a read-only root, with
 *  symlinks followed (`paths.ts`). */
export function confinedPath(ws: Workspace, state: SessionState, given: string, access: PathAccess) {
    return confineIn(ws, state, given, access);
}

/** Whether a folder is one the shell may stay in. */
export function shellMayStay(ws: Workspace, state: SessionState, dir: string): boolean {
    return [ws.root, ...state.dirs].some((root) => within(path.resolve(root), dir, ws.platform));
}

export interface ToolContext {
    readonly ws: Workspace;
    readonly state: SessionState;
    readonly signal: AbortSignal;
    /** Runs a child agent and answers its report; absent inside a child. */
    readonly subagent?: (input: TaskInput, signal: AbortSignal) => Promise<string>;
    /** SendMessage: a message for a subagent this session started, by id;
     *  absent inside a child. */
    readonly message?: (to: string, text: string) => ToolOutput;
    /** The deferred tools' catalog and loader, for ToolSearch. */
    readonly deferred?: { readonly tools: readonly NativeTool<never>[] };
    /** What a person answered, for the ask tools. */
    readonly answer?: Record<string, unknown>;
    /** Polaris's web route, for WebFetch and WebSearch; absent offline. */
    readonly web?: WebClient;
    /** One call of the session's model, outside the conversation: how
     *  WebFetch reads a page against its prompt. */
    readonly ask?: (system: string, prompt: string, signal: AbortSignal) => Promise<string>;
}

/** An image handed to the model beside a tool's text, base64-encoded. */
export interface ToolMedia {
    readonly data: string;
    readonly mediaType: string;
}

export interface ToolOutput {
    readonly text: string;
    readonly isError?: boolean;
    /** Images the model sees after the result (Read of an image or a PDF). */
    readonly media?: readonly ToolMedia[];
}

export interface NativeTool<T = unknown> {
    readonly name: string;
    readonly description: string;
    /** The description as it stands for this session, when it lists what the
     *  session has (Agent's subagent types). */
    describe?(state: SessionState): string;
    readonly schema: z.ZodType<T>;
    /** The input schema as declared to the model, when `schema` only checks
     *  it loosely (an MCP server's JSON Schema). */
    readonly declared?: unknown;
    readonly gate: ToolGate;
    /** Changes the checkout: withheld in plan mode. */
    readonly writes: boolean;
    /** The one platform the tool is offered on, when it is not every one. */
    readonly only?: NodeJS.Platform;
    run(input: T, context: ToolContext): Promise<ToolOutput>;
}

// ---------------------------------------------------------------- limits

export const READ_DEFAULT_LINES = 2_000;
export const READ_MAX_LINE_CHARS = 2_000;
/** A whole file larger than this is refused unless read in pages (or with
 *  allow_large). */
export const READ_MAX_BYTES = 256 * 1024;
/** What one Read hands back at most: about 25,000 tokens, Claude Code's
 *  default, at four characters a token. */
export const READ_MAX_OUTPUT_CHARS = 100_000;
/** The ceiling of an allow_large read: about 100,000 tokens. */
export const READ_LARGE_MAX_CHARS = 400_000;
export const GLOB_MAX_RESULTS = 100;
/** Entries a search walks before it stops and says so. */
export const WALK_MAX_ENTRIES = 50_000;
/** How long a Glob or a search without ripgrep walks before it stops and
 *  says so; ripgrep gets the same ceiling as its process timeout. */
export const SEARCH_MAX_MS = 30_000;
/** Files over this are skipped by the search without ripgrep. */
export const GREP_MAX_FILE_BYTES = 10 * 1024 * 1024;
export const BASH_DEFAULT_TIMEOUT_MS = 120_000;
export const BASH_MAX_TIMEOUT_MS = 600_000;
/** The longest command output handed back to the model inline. */
export const BASH_MAX_OUTPUT_CHARS = 30_000;
/** A failed command's output is a head-and-tail excerpt of this size. */
export const BASH_FAILURE_MAX_CHARS = 10_000;
/** What of a long output is shown beside the file it was saved to. */
export const BASH_PREVIEW_CHARS = 2_000;
/** The most of one output saved to a file. */
export const BASH_SAVE_MAX_CHARS = 64 * 1024 * 1024;
/** Background commands one session may have running at once. */
export const BACKGROUND_SHELLS_MOST = 16;
/** The longest a background command may be given with `timeout`. */
export const BACKGROUND_MAX_TIMEOUT_MS = 7_200_000;
export const GREP_DEFAULT_HEAD = 250;
/** The largest image Read hands over: 5 MB once base64-encoded, the
 *  ceiling providers take an image at. */
export const READ_IMAGE_MAX_BYTES = Math.floor((5 * 1024 * 1024 * 3) / 4);
/** A PDF longer than this is read in page ranges. */
export const PDF_WHOLE_PAGES = 10;
export const PDF_RANGE_MAX_PAGES = 20;

const fail = (text: string): ToolOutput => ({ text, isError: true });
const ok = (text: string): ToolOutput => ({ text });

/** An absolute path, from one the model gave relative to the shell's folder. */
export function resolvePath(state: SessionState, given: string): string {
    return path.resolve(state.cwd, given);
}


function clipMiddle(text: string, max: number): string {
    if (text.length <= max) return text;
    const half = Math.floor(max / 2);
    const cut = text.length - max;
    return `${text.slice(0, half)}\n\n... [${cut} characters cut] ...\n\n${text.slice(-half)}`;
}

function isBinary(buffer: Buffer): boolean {
    const head = buffer.subarray(0, 8_192);
    return head.includes(0);
}

// ---------------------------------------------------------------- Read

const readInput = z.object({
    file_path: z.string().min(1).describe("The absolute path to the file to read."),
    offset: z.number().int().min(0).optional().describe("The line number to start reading from (1-based). Only provide if the file is too large to read at once."),
    limit: z.number().int().min(1).optional().describe("The number of lines to read. Only provide if the file is too large to read at once."),
    allow_large: z
        .boolean()
        .optional()
        .describe("Read a text file, or a line range of one, that is over the usual size limits. Only when you genuinely need all of it or the user asked for the whole file; otherwise read it in parts or search it."),
    pages: z
        .string()
        .trim()
        .regex(/^\d+(-\d+)?$/, 'A page or a range, such as "3" or "1-5".')
        .optional()
        .describe(`PDF only: the pages to read, such as "1-5", at most ${PDF_RANGE_MAX_PAGES} at a time. Required past ${PDF_WHOLE_PAGES} pages.`)
});

/** Extensions Read refuses as binary, with what reads them instead. */
export const BINARY_EXTENSIONS: ReadonlySet<string> = new Set([
    ".xlsx", ".xls", ".xlsm", ".docx", ".doc", ".pptx", ".ppt", ".odt", ".ods", ".odp",
    ".zip", ".tar", ".gz", ".tgz", ".bz2", ".xz", ".7z", ".rar", ".zst",
    ".parquet", ".avro", ".orc", ".feather", ".arrow", ".sqlite", ".db", ".pkl", ".pickle", ".npy", ".npz", ".h5", ".hdf5",
    ".heic", ".heif", ".tiff", ".tif", ".bmp", ".ico", ".psd", ".raw", ".cr2",
    ".mp3", ".wav", ".flac", ".ogg", ".m4a", ".aac", ".mp4", ".mov", ".avi", ".mkv", ".webm",
    ".exe", ".dll", ".so", ".dylib", ".bin", ".o", ".a", ".class", ".jar", ".wasm", ".pyc",
    ".ttf", ".otf", ".woff", ".woff2", ".eot"
]);

const IMAGE_TYPES: Readonly<Record<string, string>> = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".gif": "image/gif",
    ".webp": "image/webp"
};

/** The first and last page a `pages` value names, or a refusal. Pure. */
export function pageRange(pages: string, count: number | null): { from: number; to: number } | { error: string } {
    const [first, last] = pages.split("-").map(Number) as [number, number | undefined];
    const from = first;
    const to = last ?? first;
    if (from < 1 || to < from) return { error: `"${pages}" is not a page range; give one such as "1-5".` };
    if (to - from + 1 > PDF_RANGE_MAX_PAGES) return { error: `Read at most ${PDF_RANGE_MAX_PAGES} pages at a time.` };
    if (count !== null && from > count) return { error: `The PDF has ${count} pages; page ${from} is past its end.` };
    return { from, to: count !== null ? Math.min(to, count) : to };
}

async function readPdf(file: string, pages: string | undefined, ws: Workspace, signal: AbortSignal): Promise<ToolOutput> {
    const [render, text, info] = await Promise.all([ws.has("pdftoppm"), ws.has("pdftotext"), ws.has("pdfinfo")]);
    if (!render && !text) {
        return fail("Reading a PDF needs poppler (pdftoppm or pdftotext), which this machine does not have. Install poppler-utils, or extract the text with a script.");
    }
    let count: number | null = null;
    if (info) {
        const said = await ws.exec(["pdfinfo", file], { timeoutMs: 30_000, signal });
        const match = /^Pages:\s+(\d+)/m.exec(said.stdout);
        if (match) count = Number(match[1]);
    }
    if (!pages && (count === null || count > PDF_WHOLE_PAGES)) {
        const size = count === null ? "an unknown number of" : String(count);
        if (count !== null || render) {
            return fail(`${file} has ${size} pages. Read it in ranges with pages, such as "1-5", up to ${PDF_RANGE_MAX_PAGES} at a time.`);
        }
    }
    const range = pageRange(pages ?? `1-${count ?? PDF_WHOLE_PAGES}`, count);
    if ("error" in range) return fail(range.error);
    if (render) {
        const dir = await fs.mkdtemp(path.join(os.tmpdir(), "polaris-pdf-"));
        try {
            const done = await ws.exec(
                ["pdftoppm", "-png", "-r", "100", "-f", String(range.from), "-l", String(range.to), file, path.join(dir, "page")],
                { timeoutMs: 120_000, signal }
            );
            if (done.code !== 0) return fail(`The PDF could not be rendered: ${done.stderr.trim().slice(0, 500) || `exit code ${done.code}`}`);
            const names = (await fs.readdir(dir)).filter((name) => name.endsWith(".png")).sort();
            const media: ToolMedia[] = [];
            for (const name of names) {
                const bytes = await fs.readFile(path.join(dir, name));
                if (bytes.length <= READ_IMAGE_MAX_BYTES) media.push({ data: bytes.toString("base64"), mediaType: "image/png" });
            }
            if (media.length === 0) return fail("The PDF rendered no pages that could be shown.");
            return { text: `PDF ${file}: pages ${range.from}-${range.from + media.length - 1}${count !== null ? ` of ${count}` : ""}, shown as images below.`, media };
        } finally {
            await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
        }
    }
    const extracted = await ws.exec(["pdftotext", "-layout", "-f", String(range.from), "-l", String(range.to), file, "-"], { timeoutMs: 120_000, signal });
    if (extracted.code !== 0) return fail(`The PDF's text could not be read: ${extracted.stderr.trim().slice(0, 500) || `exit code ${extracted.code}`}`);
    return ok(clipMiddle(`PDF ${file}, pages ${range.from}-${range.to} (text only):\n\n${extracted.stdout.trim()}`, BASH_MAX_OUTPUT_CHARS * 3));
}

export const readTool: NativeTool<z.infer<typeof readInput>> = {
    name: "Read",
    description: [
        "Reads a file from the local filesystem. You can access any file in the session's folders directly by using this tool.",
        "Assume this tool is able to read all files in them. If the user provides a path to a file, assume that path is valid. It is okay to read a file that does not exist; an error will be returned.",
        "",
        "Usage:",
        "- The file_path parameter must be an absolute path, not a relative path.",
        `- By default, it reads up to ${READ_DEFAULT_LINES} lines starting from the beginning of the file.`,
        "- When you already know which part of the file you need, only read that part with offset and limit. This can be important for larger files.",
        `- A whole file over ${READ_MAX_BYTES / 1024} KB is refused: read it in parts with offset and limit, search it with Grep, or set allow_large when you genuinely need all of it.`,
        `- Lines longer than ${READ_MAX_LINE_CHARS} characters are cut.`,
        "- Results are returned using cat -n format, with line numbers starting at 1, then a tab, then the line exactly as it is in the file.",
        "- This tool allows reading images (PNG, JPEG, GIF, WebP). When reading an image file the contents are presented visually.",
        `- This tool can read PDF files (.pdf). PDFs of up to ${PDF_WHOLE_PAGES} pages are read whole; for longer PDFs you must provide the pages parameter to read specific page ranges (e.g. pages: "1-5"), at most ${PDF_RANGE_MAX_PAGES} pages per request.`,
        "- This tool can read Jupyter notebooks (.ipynb files) and returns all cells with their outputs, combining code, text, and visualizations.",
        "- Binary formats (archives, office documents, databases, audio, video) are refused; read those with a script through Bash.",
        "- A directory path returns its entries; to search, prefer Glob.",
        "- You can call multiple tools in a single response. It is always better to speculatively read multiple potentially useful files in parallel.",
        "- If you read a file that exists but has empty contents you will receive a notice in place of file contents."
    ].join("\n"),
    schema: readInput,
    gate: "none",
    writes: false,
    async run(input, { ws, state, signal }) {
        const where = await confinedPath(ws, state, input.file_path, "read");
        if ("error" in where) return fail(where.error);
        const file = where.path;
        const info = await ws.stat(file);
        if (!info) return fail(`File does not exist: ${file}`);
        if (info.kind === "directory") {
            const entries = await ws.list(file);
            const lines = entries
                .sort((a, b) => a.name.localeCompare(b.name))
                .slice(0, 1_000)
                .map((entry) => (entry.kind === "directory" ? `${entry.name}/` : entry.name));
            const more = entries.length > 1_000 ? `\n(${entries.length - 1_000} more entries not shown. Use Glob to narrow.)` : "";
            return ok(lines.length ? lines.join("\n") + more : "The directory is empty.");
        }
        if (info.kind !== "file") return fail(`${file} is not a regular file.`);
        const extension = path.extname(file).toLowerCase();
        const imageType = IMAGE_TYPES[extension];
        if (imageType) {
            if (info.size > READ_IMAGE_MAX_BYTES) {
                return fail(`${file} is ${Math.round(info.size / 1024)} KB, too large to read as an image. Make a smaller copy (for example with ImageMagick) and read that.`);
            }
            const bytes = await ws.readFile(file);
            state.read.set(file, info.mtimeMs);
            return { text: `Image ${file} (${imageType}, ${Math.round(bytes.length / 1024)} KB), shown below.`, media: [{ data: bytes.toString("base64"), mediaType: imageType }] };
        }
        if (extension === ".pdf") {
            const read = await readPdf(file, input.pages, ws, signal);
            if (!read.isError) state.read.set(file, info.mtimeMs);
            return read;
        }
        if (BINARY_EXTENSIONS.has(extension)) {
            return fail(`${file} is a binary ${extension} file, which Read cannot show. Read it with a script through Bash (for example Python), or a skill for that format if one is listed.`);
        }
        const whole = (input.offset === undefined || input.offset <= 1) && input.limit === undefined;
        if (whole && !input.allow_large && info.size > READ_MAX_BYTES && extension !== ".ipynb") {
            return fail(
                `File content (${Math.round(info.size / 1024)} KB) exceeds the maximum allowed size (${READ_MAX_BYTES / 1024} KB). Read specific portions with offset and limit, search for specific content with Grep, or set allow_large if you need the whole file.`
            );
        }
        if (info.size > 64 * 1024 * 1024) return fail(`${file} is over 64 MB; read parts of it with a shell command such as sed -n or head.`);
        const buffer = await ws.readFile(file);
        if (extension === ".ipynb") {
            const notebook = parseNotebook(buffer.toString("utf8"));
            if (notebook) {
                const shown = renderNotebook(file, notebook);
                if (!input.allow_large && shown.text.length > READ_MAX_OUTPUT_CHARS) {
                    return fail(`The notebook's cells come to ${Math.round(shown.text.length / 1024)} KB, more than one read returns. Read a slice of its cells with a script (for example jq '.cells[0:10]'), or set allow_large.`);
                }
                if (!shown.isError) state.read.set(file, info.mtimeMs);
                return shown;
            }
        }
        if (isBinary(buffer)) return fail(`${file} is a binary file; inspect it with a shell command instead.`);
        const text = buffer.toString("utf8");
        const nested = await nestedMemoryFor(ws, state, file);
        if (text.length === 0) {
            state.read.set(file, info.mtimeMs);
            return ok(`<system-reminder>Warning: the file ${file} exists but is empty.</system-reminder>${nested}`);
        }
        const all = text.split(/\r?\n/);
        if (all.length > 1 && all.at(-1) === "") all.pop();
        const start = Math.max(0, (input.offset ?? 1) - 1);
        if (start >= all.length) {
            return ok(`<system-reminder>Warning: the file has ${all.length} lines; offset ${input.offset} is past its end.</system-reminder>`);
        }
        const limit = input.limit ?? READ_DEFAULT_LINES;
        const ceiling = input.allow_large ? READ_LARGE_MAX_CHARS : READ_MAX_OUTPUT_CHARS;
        const rows: string[] = [];
        let size = 0;
        let cutBySize = false;
        for (let at = start; at < Math.min(all.length, start + (input.allow_large && input.limit === undefined ? all.length : limit)); at++) {
            const line = all[at]!;
            const shown = line.length > READ_MAX_LINE_CHARS ? `${line.slice(0, READ_MAX_LINE_CHARS)}... [line cut]` : line;
            const row = `${String(at + 1).padStart(6)}\t${shown}`;
            if (size + row.length + 1 > ceiling) {
                cutBySize = true;
                break;
            }
            rows.push(row);
            size += row.length + 1;
        }
        if (cutBySize && !whole) {
            return fail(
                `Lines ${start + 1}-${Math.min(all.length, start + limit)} come to more than one read returns (about ${Math.round(ceiling / 4 / 1000)}k tokens). Read fewer lines with a smaller limit, or search for specific content with Grep.`
            );
        }
        const shownTo = start + rows.length;
        state.read.set(file, info.mtimeMs);
        const partial =
            shownTo < all.length
                ? `\n\n[PARTIAL view: lines ${start + 1}-${shownTo} of ${all.length}${cutBySize ? ", cut at the size one read returns" : ""}. Read on with offset ${shownTo + 1}.]`
                : "";
        // A read cut short does not count as reading the file for Edit and Write.
        if (partial && whole) state.read.delete(file);
        return ok(rows.join("\n") + partial + nested);
    }
};

// ---------------------------------------------------------------- Write

const writeInput = z.object({
    file_path: z.string().min(1).describe("The absolute path to the file to write (must be absolute, not relative)."),
    content: z.string().describe("The content to write to the file.")
});

/** The lines around a change, numbered as Read numbers them, so the model
 *  sees what it wrote without reading the file again. Pure. */
export function snippetAround(text: string, from: number, length: number, context = 4): string {
    const lines = text.split(/\r?\n/);
    const first = text.slice(0, from).split(/\r?\n/).length - 1;
    const last = text.slice(0, from + length).split(/\r?\n/).length - 1;
    const begin = Math.max(0, first - context);
    const finish = Math.min(lines.length - 1, last + context);
    const shown: string[] = [];
    for (let at = begin; at <= finish && shown.length < 60; at++) {
        const line = lines[at]!;
        shown.push(`${String(at + 1).padStart(6)}\t${line.length > READ_MAX_LINE_CHARS ? `${line.slice(0, READ_MAX_LINE_CHARS)}...` : line}`);
    }
    return shown.join("\n");
}

export const writeTool: NativeTool<z.infer<typeof writeInput>> = {
    name: "Write",
    description: [
        "Writes a file to the local filesystem.",
        "",
        "Usage:",
        "- This tool will overwrite the existing file if there is one at the provided path.",
        "- If this is an existing file, you MUST use the Read tool first to read the file's contents. This tool will fail if you did not read the file first.",
        "- ALWAYS prefer editing existing files in the codebase. NEVER write new files unless explicitly required.",
        "- NEVER proactively create documentation files (*.md) or README files. Only create documentation files if explicitly requested by the user.",
        "- Only use emojis if the user explicitly requests it. Avoid writing emojis to files unless asked."
    ].join("\n"),
    schema: writeInput,
    gate: "edit",
    writes: true,
    async run(input, { ws, state, signal }) {
        const where = await confinedPath(ws, state, input.file_path, "write");
        if ("error" in where) return fail(where.error);
        const file = where.path;
        const info = await ws.stat(file);
        if (info?.kind === "directory") return fail(`${file} is a directory.`);
        if (info && !state.read.has(file)) return fail(`File has not been read yet. Read ${file} first before writing to it.`);
        if (info && (state.read.get(file) ?? 0) < info.mtimeMs) {
            return fail(`${file} has been modified since it was read, either by the user or by a linter. Read it again before writing to it.`);
        }
        if (input.content.includes("\uFFFD") && info) {
            return fail("The new content contains U+FFFD, which means undecodable bytes were read; refusing to write them back.");
        }
        await ws.writeFile(file, input.content);
        const after = await ws.stat(file);
        if (after) state.read.set(file, after.mtimeMs);
        return ok(`${info ? `Updated ${file}.` : `Created ${file}.`}${await afterWrite({ ws, state, signal }, file)}`);
    }
};

// ---------------------------------------------------------------- Edit

const editInput = z.object({
    file_path: z.string().min(1).describe("The absolute path to the file to modify."),
    old_string: z.string().describe("The text to replace."),
    new_string: z.string().describe("The text to replace it with (must be different from old_string)."),
    replace_all: z.boolean().optional().describe("Replace all occurrences of old_string (default false).")
});

/** Curly quotes a model may have typed straight, or the reverse. */
function quoteless(text: string): string {
    return text.replace(/[\u2018\u2019\u201A\u2032]/g, "'").replace(/[\u201C\u201D\u201E\u2033]/g, '"');
}

/**
 * Where `needle` is in `text`: exactly, or - as Claude Code does - with curly
 * and straight quotes treated alike, answering the file's own spelling so the
 * replacement lands on what is really there. Pure.
 */
export function findInFile(text: string, needle: string): { actual: string; count: number } {
    const exact = text.split(needle).length - 1;
    if (exact > 0 || needle === "") return { actual: needle, count: exact };
    const plainText = quoteless(text);
    const plainNeedle = quoteless(needle);
    if (plainNeedle === needle && plainText === text) return { actual: needle, count: 0 };
    const at = plainText.indexOf(plainNeedle);
    if (at < 0) return { actual: needle, count: 0 };
    // Quote normalization keeps every length, so the slice is the file's own text.
    const actual = text.slice(at, at + needle.length);
    return { actual, count: text.split(actual).length - 1 };
}

export const editTool: NativeTool<z.infer<typeof editInput>> = {
    name: "Edit",
    description: [
        "Performs exact string replacements in files.",
        "",
        "Usage:",
        "- You must use your Read tool at least once in the conversation before editing. This tool will error if you attempt an edit without reading the file.",
        "- When editing text from Read tool output, ensure you preserve the exact indentation (tabs/spaces) as it appears AFTER the line number prefix. The line number prefix format is: spaces + line number + tab. Everything after that tab is the actual file content to match. Never include any part of the line number prefix in the old_string or new_string.",
        "- ALWAYS prefer editing existing files in the codebase. NEVER write new files unless explicitly required.",
        "- Only use emojis if the user explicitly requests it. Avoid adding emojis to files unless asked.",
        "- The edit will FAIL if old_string is not unique in the file. Either provide a larger string with more surrounding context to make it unique or use replace_all to change every instance of old_string.",
        "- Use replace_all for replacing and renaming strings across the file. This parameter is useful if you want to rename a variable for instance.",
        "- An empty old_string creates a file that does not exist yet with new_string as its content."
    ].join("\n"),
    schema: editInput,
    gate: "edit",
    writes: true,
    async run(input, { ws, state, signal }) {
        const where = await confinedPath(ws, state, input.file_path, "write");
        if ("error" in where) return fail(where.error);
        const file = where.path;
        if (input.old_string === input.new_string) return fail("No changes to make: old_string and new_string are exactly the same.");
        const info = await ws.stat(file);
        if (!info) {
            if (input.old_string === "") {
                await ws.writeFile(file, input.new_string);
                const made = await ws.stat(file);
                if (made) state.read.set(file, made.mtimeMs);
                return ok(`Created ${file}.${await afterWrite({ ws, state, signal }, file)}`);
            }
            return fail(`File does not exist: ${file}`);
        }
        if (info.kind !== "file") return fail(`${file} is not a regular file.`);
        if (path.extname(file).toLowerCase() === ".ipynb") return fail("File is a Jupyter Notebook. Use the NotebookEdit tool to edit this file.");
        if (!state.read.has(file)) return fail(`File has not been read yet. Read ${file} first before editing it.`);
        const buffer = await ws.readFile(file);
        const text = buffer.toString("utf8");
        if (text.includes("\uFFFD")) {
            return fail(`${file} is not valid UTF-8. Make the change with a shell command that keeps the file's encoding, or ask the user about converting it to UTF-8 first.`);
        }
        if (input.old_string === "") {
            if (text.trim() !== "") return fail("Cannot create a new file - the file already exists. Use a non-empty old_string to change it, or Write to replace it.");
            await ws.writeFile(file, input.new_string);
        } else {
            const found = findInFile(text, input.old_string);
            if (found.count === 0) {
                return fail(`String to replace not found in file ${file}. Read the file again and copy the text exactly, including whitespace.\nString: ${input.old_string.slice(0, 2_000)}`);
            }
            if (found.count > 1 && !input.replace_all) {
                return fail(
                    `Found ${found.count} matches of the string to replace, but replace_all is false. To replace all occurrences, set replace_all to true. To replace only one occurrence, provide more context to uniquely identify the instance.\nString: ${input.old_string.slice(0, 2_000)}`
                );
            }
            const at = text.indexOf(found.actual);
            const next = input.replace_all ? text.split(found.actual).join(input.new_string) : text.slice(0, at) + input.new_string + text.slice(at + found.actual.length);
            await ws.writeFile(file, next);
            const seen = state.read.get(file) ?? 0;
            const after = await ws.stat(file);
            if (after) state.read.set(file, after.mtimeMs);
            const drift = info.mtimeMs > seen ? "\nNote: the file had changed on disk since it was read; the edit matched its current content. Read it again before edits that depend on the surrounding lines." : "";
            const quotes = found.actual !== input.old_string ? "\nNote: matched with the file's own quote characters." : "";
            const hooks = await afterWrite({ ws, state, signal }, file);
            if (input.replace_all) {
                return ok(`Edited ${file}: ${found.count} replacement${found.count === 1 ? "" : "s"}. All occurrences were replaced.${drift}${quotes}${hooks}`);
            }
            return ok(
                `Edited ${file}: 1 replacement. Here's the result of running \`cat -n\` on a snippet of the edited file:\n${snippetAround(next, at, input.new_string.length)}${drift}${quotes}${hooks}`
            );
        }
        const after = await ws.stat(file);
        if (after) state.read.set(file, after.mtimeMs);
        return ok(`Edited ${file}.${await afterWrite({ ws, state, signal }, file)}`);
    }
};

// ---------------------------------------------------------------- walking

export { globToRegExp } from "@/lib/polar/native/glob";

/** Folders a search never descends into on its own. */
const SKIPPED_DIRS = new Set([".git"]);
/** And the ones a content search also skips, standing in for .gitignore. */
const SEARCH_SKIPPED_DIRS = new Set([".git", "node_modules", ".next", "dist", "build", "target", ".venv", "__pycache__"]);

interface Walked {
    files: { absolute: string; relative: string }[];
    truncated: boolean;
}

async function walk(ws: Workspace, base: string, skip: ReadonlySet<string>, signal: AbortSignal, until = Date.now() + SEARCH_MAX_MS): Promise<Walked> {
    const files: Walked["files"] = [];
    const queue = [""];
    let seen = 0;
    while (queue.length > 0) {
        if (signal.aborted) break;
        if (Date.now() > until) return { files, truncated: true };
        const relative = queue.shift()!;
        let entries: Awaited<ReturnType<Workspace["list"]>>;
        try {
            entries = await ws.list(path.join(base, relative));
        } catch {
            continue;
        }
        for (const entry of entries) {
            if (++seen > WALK_MAX_ENTRIES) return { files, truncated: true };
            const child = relative ? `${relative}/${entry.name}` : entry.name;
            if (entry.kind === "directory") {
                if (!skip.has(entry.name)) queue.push(child);
            } else if (entry.kind === "file") files.push({ absolute: path.join(base, child), relative: child });
        }
    }
    return { files, truncated: false };
}

// ---------------------------------------------------------------- Glob

const globInput = z.object({
    pattern: z.string().min(1).describe("The glob pattern to match files against"),
    path: z
        .string()
        .optional()
        .describe('The directory to search in. If not specified, the current working directory will be used. IMPORTANT: Omit this field to use the default directory. DO NOT enter "undefined" or "null" - simply omit it for the default behavior. Must be a valid directory path if provided.')
});

export const globTool: NativeTool<z.infer<typeof globInput>> = {
    name: "Glob",
    description: [
        "- Fast file pattern matching tool that works with any codebase size",
        '- Supports glob patterns like "**/*.js" or "src/**/*.ts"',
        `- Returns matching file paths sorted by modification time, newest first, at most ${GLOB_MAX_RESULTS}`,
        "- Use this tool when you need to find files by name patterns; use Grep to search inside them",
        "- When you are doing an open ended search that may require multiple rounds of globbing and grepping, use the Agent tool (subagent_type Explore) instead",
        "- You can call multiple tools in a single response. It is always better to speculatively perform multiple searches in parallel if they are potentially useful."
    ].join("\n"),
    schema: globInput,
    gate: "none",
    writes: false,
    async run(input, { ws, state, signal }) {
        if (input.pattern.includes("\0") || input.path?.includes("\0")) return fail("Remove the null byte from the pattern or path.");
        const given = input.path && !["undefined", "null"].includes(input.path.trim()) ? input.path : state.cwd;
        const where = await confinedPath(ws, state, given, "read");
        if ("error" in where) return fail(where.error);
        const base = where.path;
        const info = await ws.stat(base);
        if (info?.kind !== "directory") return fail(`Directory does not exist: ${base}`);
        let pattern = input.pattern.replace(/\\/g, "/");
        // An absolute pattern under the folder is the same search, relative.
        if (path.isAbsolute(pattern) && within(base.replace(/\\/g, "/"), pattern)) pattern = path.posix.relative(base.replace(/\\/g, "/"), pattern);
        const matcher = globToRegExp(pattern.replace(/^\.\//, ""));
        const walked = await walk(ws, base, SKIPPED_DIRS, signal);
        const matched = walked.files.filter((file) => matcher.test(file.relative));
        const stamped = await Promise.all(
            matched.slice(0, 5_000).map(async (file) => ({ file: file.absolute, at: (await ws.stat(file.absolute))?.mtimeMs ?? 0 }))
        );
        stamped.sort((a, b) => b.at - a.at || a.file.localeCompare(b.file));
        if (stamped.length === 0) return ok(walked.truncated ? `No files found. (The search stopped early. Narrow the path.)` : "No files found.");
        const shown = stamped.slice(0, GLOB_MAX_RESULTS).map((entry) => entry.file);
        const notes = [
            matched.length > GLOB_MAX_RESULTS ? `(Results are truncated: ${matched.length} matched. Consider using a more specific path or pattern.)` : "",
            walked.truncated ? `(The search stopped after ${WALK_MAX_ENTRIES} entries or ${SEARCH_MAX_MS / 1000} seconds. Narrow the path.)` : ""
        ].filter(Boolean);
        return ok([...shown, ...notes].join("\n"));
    }
};

// ---------------------------------------------------------------- Grep

const grepInput = z.object({
    pattern: z.string().min(1).describe("The regular expression pattern to search for in file contents"),
    path: z.string().optional().describe("File or directory to search in (rg PATH). Defaults to current working directory."),
    glob: z.string().optional().describe('Glob pattern to filter files (e.g. "*.js", "*.{ts,tsx}") - maps to rg --glob'),
    type: z
        .string()
        .optional()
        .describe("File type to search (rg --type). Common types: js, py, rust, go, java, etc. More efficient than include for standard file types."),
    output_mode: z
        .enum(["files_with_matches", "content", "count"])
        .optional()
        .describe(
            'Output mode: "content" shows matching lines (supports -A/-B/-C context, -n line numbers, head_limit), "files_with_matches" shows file paths (supports head_limit), "count" shows match counts (supports head_limit). Defaults to "files_with_matches".'
        ),
    "-i": z.boolean().optional().describe("Case insensitive search (rg -i)"),
    "-n": z.boolean().optional().describe('Show line numbers in output (rg -n). Requires output_mode: "content", ignored otherwise. Defaults to true.'),
    "-A": z.number().int().min(0).max(100).optional().describe('Number of lines to show after each match (rg -A). Requires output_mode: "content", ignored otherwise.'),
    "-B": z.number().int().min(0).max(100).optional().describe('Number of lines to show before each match (rg -B). Requires output_mode: "content", ignored otherwise.'),
    "-C": z.number().int().min(0).max(100).optional().describe("Alias for context."),
    context: z
        .number()
        .int()
        .min(0)
        .max(100)
        .optional()
        .describe('Number of lines to show before and after each match (rg -C). Requires output_mode: "content", ignored otherwise.'),
    multiline: z
        .boolean()
        .optional()
        .describe("Enable multiline mode where . matches newlines and patterns can span lines (rg -U --multiline-dotall). Default: false."),
    head_limit: z
        .number()
        .int()
        .min(0)
        .optional()
        .describe(
            `Limit output to first N lines/entries, equivalent to "| head -N". Works across all output modes: content (limits output lines), files_with_matches (limits file paths), count (limits count entries). Defaults to ${GREP_DEFAULT_HEAD} when unspecified. Pass 0 for unlimited (use sparingly - large result sets waste context).`
        ),
    offset: z
        .number()
        .int()
        .min(0)
        .optional()
        .describe('Skip first N lines/entries before applying head_limit, equivalent to "| tail -n +N | head -N". Works across all output modes. Defaults to 0.')
});
type GrepInput = z.infer<typeof grepInput>;

/** The most lines of output any Grep gathers, even with head_limit 0. */
export const GREP_MAX_LINES = 20_000;

/** A `glob` value as ripgrep globs: split on commas and spaces outside braces,
 *  so "*.ts, *.tsx" and "*.{ts,tsx}" both work. Pure. */
export function splitGlobs(glob: string): string[] {
    const out: string[] = [];
    let current = "";
    let depth = 0;
    for (const char of glob) {
        if (char === "{") depth++;
        if (char === "}") depth = Math.max(0, depth - 1);
        if ((char === "," || /\s/.test(char)) && depth === 0) {
            if (current.trim()) out.push(current.trim());
            current = "";
        } else current += char;
    }
    if (current.trim()) out.push(current.trim());
    return out;
}

/** File extensions per `type`, for the search without ripgrep. */
const TYPE_EXTENSIONS: Readonly<Record<string, readonly string[]>> = {
    ts: ["ts", "tsx", "mts", "cts"],
    js: ["js", "jsx", "mjs", "cjs"],
    py: ["py", "pyi"],
    rust: ["rs"],
    go: ["go"],
    java: ["java"],
    json: ["json"],
    md: ["md", "markdown"],
    css: ["css", "scss", "sass", "less"],
    html: ["html", "htm"],
    yaml: ["yaml", "yml"],
    sh: ["sh", "bash"],
    c: ["c", "h"],
    cpp: ["cpp", "cc", "cxx", "hpp", "hh"],
    rb: ["rb"],
    php: ["php"],
    swift: ["swift"],
    kotlin: ["kt", "kts"]
};

function page(lines: string[], input: GrepInput): string[] {
    const head = input.head_limit ?? GREP_DEFAULT_HEAD;
    const from = input.offset ?? 0;
    return head === 0 ? lines.slice(from, from + GREP_MAX_LINES) : lines.slice(from, from + head);
}

/** The note a paged result ends with, so the model knows there is more. */
function pagedNote(total: number, input: GrepInput, shown: number): string {
    const from = input.offset ?? 0;
    if (from + shown >= total) return "";
    return `\n\n[Showing results with pagination = limit: ${input.head_limit ?? GREP_DEFAULT_HEAD}, offset: ${from}. ${total - from - shown} more; pass offset ${from + shown} to see them.]`;
}

/** Files newest first, as Claude Code lists files_with_matches. */
async function byNewest(ws: Workspace, files: string[]): Promise<string[]> {
    if (files.length > 2_000) return files;
    const stamped = await Promise.all(files.map(async (file) => ({ file, at: (await ws.stat(file))?.mtimeMs ?? 0 })));
    return stamped.sort((a, b) => b.at - a.at || a.file.localeCompare(b.file)).map((entry) => entry.file);
}

async function grepWithRipgrep(input: GrepInput, base: string, ws: Workspace, signal: AbortSignal): Promise<ToolOutput> {
    const mode = input.output_mode ?? "files_with_matches";
    const args = ["rg", "--no-messages", "--color", "never", "--hidden", "--glob", "!.git", "--max-columns", "500", "--max-columns-preview"];
    if (mode === "files_with_matches") args.push("-l");
    if (mode === "count") args.push("-c");
    if (mode === "content") {
        if (input["-n"] !== false) args.push("-n");
        const around = input.context ?? input["-C"];
        if (around !== undefined) args.push("-C", String(around));
        if (input["-A"] !== undefined) args.push("-A", String(input["-A"]));
        if (input["-B"] !== undefined) args.push("-B", String(input["-B"]));
    }
    if (input["-i"]) args.push("-i");
    if (input.multiline) args.push("-U", "--multiline-dotall");
    for (const glob of input.glob ? splitGlobs(input.glob) : []) args.push("--glob", glob);
    if (input.type) args.push("--type", input.type);
    args.push("-e", input.pattern, "--", base);
    const result = await ws.exec(args, { timeoutMs: SEARCH_MAX_MS * 2, signal });
    if (result.code === 2 && !result.stdout.trim()) return fail(`ripgrep refused the search: ${result.stderr.trim().slice(0, 1_000) || "invalid pattern, glob or type"}`);
    let lines = result.stdout.split(/\r?\n/).filter(Boolean);
    const stopped = result.timedOut ? `\n\n[The search stopped after ${(SEARCH_MAX_MS * 2) / 1000} seconds; results may be incomplete. Narrow the path or the glob.]` : "";
    if (lines.length === 0) return ok((mode === "count" ? "No matches found. Total: 0" : mode === "content" ? "No matches found" : "No files found.") + stopped);
    if (mode === "count") {
        const total = lines.reduce((sum, line) => sum + (Number(line.split(":").at(-1)) || 0), 0);
        const shown = page(lines, input);
        return ok([...shown, `Total: ${total}`].join("\n") + pagedNote(lines.length, input, shown.length) + stopped);
    }
    if (mode === "files_with_matches") lines = await byNewest(ws, lines);
    const shown = page(lines, input);
    if (shown.length === 0) return ok("No entries at this offset.");
    return ok(shown.join("\n") + pagedNote(lines.length, input, shown.length) + stopped);
}

async function grepBuiltIn(input: GrepInput, base: string, ws: Workspace, signal: AbortSignal): Promise<ToolOutput> {
    let regex: RegExp;
    try {
        regex = new RegExp(input.pattern, `${input["-i"] ? "i" : ""}${input.multiline ? "gs" : "g"}`);
    } catch (error) {
        return fail(`Invalid pattern: ${(error as Error).message}`);
    }
    const mode = input.output_mode ?? "files_with_matches";
    const info = await ws.stat(base);
    if (!info) return fail(`Path does not exist: ${base}`);
    const walked =
        info.kind === "file"
            ? { files: [{ absolute: base, relative: path.basename(base) }], truncated: false }
            : await walk(ws, base, SEARCH_SKIPPED_DIRS, signal);
    const globbers = input.glob ? splitGlobs(input.glob).map((glob) => globToRegExp(glob.includes("/") ? glob : `**/${glob}`)) : null;
    const extensions = input.type ? TYPE_EXTENSIONS[input.type] : undefined;
    if (input.type && !extensions) return fail(`Unknown file type: ${input.type}`);
    const around = input.context ?? input["-C"];
    const before = input["-B"] ?? around ?? 0;
    const after = input["-A"] ?? around ?? 0;
    const out: string[] = [];
    let total = 0;
    const until = Date.now() + SEARCH_MAX_MS;
    let stopped = walked.truncated;
    for (const file of walked.files) {
        if (signal.aborted) break;
        if (Date.now() > until || out.length >= GREP_MAX_LINES) {
            stopped = true;
            break;
        }
        if (globbers && !globbers.some((globber) => globber.test(file.relative))) continue;
        if (extensions && !extensions.includes(path.extname(file.relative).slice(1))) continue;
        let buffer: Buffer;
        try {
            if (((await ws.stat(file.absolute))?.size ?? 0) > GREP_MAX_FILE_BYTES) continue;
            buffer = await ws.readFile(file.absolute);
        } catch {
            continue;
        }
        if (isBinary(buffer)) continue;
        const text = buffer.toString("utf8");
        if (mode !== "content") {
            // Without multiline a match never spans lines, as in ripgrep.
            const count = input.multiline
                ? (text.match(regex) ?? []).length
                : text.split(/\r?\n/).reduce((sum, line) => sum + (line.match(regex) ?? []).length, 0);
            regex.lastIndex = 0;
            if (count === 0) continue;
            total += count;
            out.push(mode === "count" ? `${file.absolute}:${count}` : file.absolute);
            continue;
        }
        const lines = text.split(/\r?\n/);
        const hits = new Set<number>();
        lines.forEach((line, index) => {
            regex.lastIndex = 0;
            if (regex.test(line)) hits.add(index);
        });
        const shown = new Set<number>();
        for (const hit of hits) for (let at = Math.max(0, hit - before); at <= Math.min(lines.length - 1, hit + after); at++) shown.add(at);
        for (const at of [...shown].sort((a, b) => a - b)) {
            const separator = hits.has(at) ? ":" : "-";
            out.push(input["-n"] === false ? `${file.absolute}${separator}${lines[at]}` : `${file.absolute}${separator}${at + 1}${separator}${lines[at]}`);
        }
    }
    const note = stopped ? `\n\n[The search stopped early (${SEARCH_MAX_MS / 1000} seconds, ${WALK_MAX_ENTRIES} entries or ${GREP_MAX_LINES} lines); results may be incomplete. Narrow the path or the glob.]` : "";
    if (out.length === 0) return ok((mode === "count" ? "No matches found. Total: 0" : mode === "content" ? "No matches found" : "No files found.") + note);
    const listed = mode === "files_with_matches" ? await byNewest(ws, out) : out;
    const shown = page(listed, input);
    if (shown.length === 0) return ok("No entries at this offset.");
    const paged = pagedNote(listed.length, input, shown.length);
    return ok((mode === "count" ? [...shown, `Total: ${total}`].join("\n") : shown.join("\n")) + paged + note);
}

export const grepTool: NativeTool<GrepInput> = {
    name: "Grep",
    description: [
        "A powerful search tool built on ripgrep",
        "",
        "Usage:",
        "- ALWAYS use Grep for search tasks. NEVER invoke `grep` or `rg` as a Bash command. The Grep tool has been optimized for correct permissions and access.",
        '- Supports full regex syntax (e.g., "log.*Error", "function\\s+\\w+")',
        '- Filter files with glob parameter (e.g., "*.js", "**/*.tsx") or type parameter (e.g., "js", "py", "rust")',
        '- Output modes: "content" shows matching lines, "files_with_matches" shows only file paths (default, newest first), "count" shows match counts',
        "- Use the Agent tool for open-ended searches requiring multiple rounds",
        "- Pattern syntax: Uses ripgrep (not grep) - literal braces need escaping (use `interface\\{\\}` to find `interface{}` in Go code)",
        "- Multiline matching: By default patterns match within single lines only. For cross-line patterns like `struct \\{[\\s\\S]*?field`, use `multiline: true`",
        `- Results are capped: head_limit defaults to ${GREP_DEFAULT_HEAD}; page on with offset. Files ignored by .gitignore are skipped; pass a path to search one directly.`
    ].join("\n"),
    schema: grepInput,
    gate: "none",
    writes: false,
    async run(input, { ws, state, signal }) {
        const where = await confinedPath(ws, state, input.path && !["undefined", "null"].includes(input.path.trim()) ? input.path : state.cwd, "read");
        if ("error" in where) return fail(where.error);
        const base = where.path;
        if (!(await ws.stat(base))) return fail(`Path does not exist: ${base}`);
        if (await ws.has("rg")) return grepWithRipgrep(input, base, ws, signal);
        return grepBuiltIn(input, base, ws, signal);
    }
};

/** The search without ripgrep, for the tests and a machine that lacks it. */
export const grepFallbackForTests = grepBuiltIn;

// ---------------------------------------------------------------- Bash

const bashInput = z.object({
    command: z.string().min(1).describe("The command to execute"),
    timeout: z
        .number()
        .int()
        .min(1)
        .max(BACKGROUND_MAX_TIMEOUT_MS)
        .optional()
        .describe(
            `Optional timeout in milliseconds (max ${BASH_MAX_TIMEOUT_MS}). Defaults to ${BASH_DEFAULT_TIMEOUT_MS}. With run_in_background, how long the command may run there (max ${BACKGROUND_MAX_TIMEOUT_MS}).`
        ),
    description: z
        .string()
        .max(500)
        .optional()
        .describe(
            'Clear, concise description of what this command does in active voice, 5-10 words for simple commands (e.g. "List files in current directory", "Install package dependencies"), more context for piped or obscure ones.'
        ),
    run_in_background: z
        .boolean()
        .optional()
        .describe("Set to true to run this command in the background. Read its output later with BashOutput, stop it with TaskStop or KillShell."),
    dangerouslyDisableSandbox: z
        .boolean()
        .optional()
        .describe("Set this to true to dangerously override sandbox mode and run commands without sandboxing. This session runs without a command sandbox, so it changes nothing here.")
});
type BashInput = z.infer<typeof bashInput>;

const CWD_MARK = "__POLARIS_NATIVE_CWD__";

/** The shell a command runs in on this machine. */
export function shellArgv(platform: NodeJS.Platform, command: string): string[] {
    return platform === "win32" ? ["bash", "-c", command] : ["/bin/sh", "-c", command];
}

/**
 * Whether an exit code 1 is an answer rather than a failure: no match from a
 * search, files that differ, a test that is false. Claude Code's own list.
 * Pure.
 */
export function benignExit(command: string, code: number | null): boolean {
    if (code !== 1) return false;
    // The command whose status the shell reports: the last of a pipeline or list.
    const last = command.trim().split(/\|\||&&|;|\|/).at(-1)?.trim() ?? "";
    const words = last.replace(/^(?:\w+=\S*\s+)*/, "").split(/\s+/);
    const program = path.basename(words[0] ?? "");
    if (["grep", "rg", "egrep", "fgrep", "find", "diff", "test", "["].includes(program)) return true;
    return program === "git" && ["diff", "grep"].includes(words[1] ?? "");
}

/** Head and tail of a failed command's output, `max` characters in all. Pure. */
export function excerpt(text: string, max: number = BASH_FAILURE_MAX_CHARS): string {
    return clipMiddle(text, max);
}

/** A folder under the system's temporary one for this session's saved
 *  outputs, made on first use and readable by Read. */
async function outputDirOf(state: SessionState): Promise<string> {
    if (state.outputDir) return state.outputDir;
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "polaris-agent-output-"));
    state.outputDir = dir;
    state.readRoots.push(dir);
    return dir;
}

/**
 * What a finished command's output becomes for the model: inline up to
 * `BASH_MAX_OUTPUT_CHARS`; past that, when valid, saved to a file whose path
 * and first lines are shown, so nothing is lost and the model reads or
 * searches the rest; a failure gets a head-and-tail excerpt instead.
 */
async function shapedOutput(body: string, failed: boolean, state: SessionState): Promise<string> {
    if (failed) return excerpt(body, BASH_FAILURE_MAX_CHARS);
    if (body.length <= BASH_MAX_OUTPUT_CHARS) return body;
    try {
        const dir = await outputDirOf(state);
        const file = path.join(dir, `output-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.txt`);
        await fs.writeFile(file, body.slice(0, BASH_SAVE_MAX_CHARS), "utf8");
        return `${body.slice(0, BASH_PREVIEW_CHARS)}\n\n... [Output too long (${body.length} characters). The whole output was saved to ${file}; Read or Grep it for the rest.]`;
    } catch {
        return clipMiddle(body, BASH_MAX_OUTPUT_CHARS);
    }
}

/** Starts a background command, within the session's ceiling. */
function startBackground(
    ws: Workspace,
    state: SessionState,
    argv: string[],
    input: BashInput,
    tool: "Bash" | "PowerShell"
): ToolOutput {
    const running = [...state.shells.values()].filter((job) => job.process.running()).length;
    if (running >= BACKGROUND_SHELLS_MOST) {
        return fail(`${BACKGROUND_SHELLS_MOST} background commands are already running. Stop one with TaskStop before starting another.`);
    }
    const id = `shell_${state.nextShell++}`;
    const proc = ws.spawnBackground(argv, { cwd: state.cwd });
    const limit = input.timeout !== undefined ? Math.min(input.timeout, BACKGROUND_MAX_TIMEOUT_MS) : state.backgroundLimitMs;
    state.shells.set(id, {
        command: input.command,
        ...(input.description ? { description: input.description } : {}),
        process: proc,
        readAt: 0,
        ...(limit ? { deadline: Date.now() + limit } : {})
    });
    return ok(
        `Command running in the background with ID: ${id}. Read its output with BashOutput (bash_id "${id}"), stop it with TaskStop. ${tool === "PowerShell" ? "" : "You will be told when it exits."}`.trim()
    );
}

/** The end of the shell's folder change, kept only inside the session's roots. */
function followCwd(ws: Workspace, state: SessionState, stdout: string, mark: string, exitedOk: boolean): { stdout: string; note: string } {
    const at = stdout.lastIndexOf(mark);
    if (at < 0) return { stdout, note: "" };
    const reported = stdout.slice(at + mark.length).trim();
    const rest = stdout.slice(0, at).trimEnd();
    // Only a command that succeeded moves the shell, as in Claude Code.
    if (!exitedOk) return { stdout: rest, note: "" };
    const next = reported ? path.resolve(reported) : state.cwd;
    if (shellMayStay(ws, state, next)) {
        state.cwd = next;
        return { stdout: rest, note: "" };
    }
    state.cwd = ws.root;
    return { stdout: rest, note: `\nShell cwd was reset to ${ws.root}` };
}

/** A foreground command that hit its timeout and was moved to the background. */
function movedToBackground(state: SessionState, input: BashInput, proc: BackgroundProcess, seconds: number): ToolOutput {
    const id = `shell_${state.nextShell++}`;
    state.shells.set(id, {
        command: input.command,
        ...(input.description ? { description: input.description } : {}),
        process: proc,
        readAt: 0,
        ...(state.backgroundLimitMs ? { deadline: Date.now() + state.backgroundLimitMs } : {})
    });
    return ok(
        `Command did not complete within its ${seconds}s timeout and was moved to the background with ID: ${id}. Read its output with BashOutput, stop it with TaskStop. Session cwd remains ${state.cwd}; directory changes made by the backgrounded command do not apply to subsequent commands.`
    );
}

/** One foreground run of a wrapped command, shared by Bash and PowerShell. */
async function runForeground(
    ws: Workspace,
    state: SessionState,
    signal: AbortSignal,
    input: BashInput,
    argv: string[],
    mark: string,
    stdin?: string
): Promise<ToolOutput> {
    const timeout = Math.min(input.timeout ?? BASH_DEFAULT_TIMEOUT_MS, BASH_MAX_TIMEOUT_MS);
    // A sleep that runs out is stopped, not kept: nothing would come of it.
    const movable = !/^\s*sleep\b/.test(input.command);
    const result = await ws.exec(argv, {
        cwd: state.cwd,
        timeoutMs: timeout,
        signal,
        ...(stdin !== undefined ? { input: stdin } : {}),
        ...(movable ? { detachOnTimeout: true } : {})
    });
    if (result.detached) return movedToBackground(state, input, result.detached, Math.round(timeout / 1000));
    const benign = benignExit(input.command, result.code);
    const followed = followCwd(ws, state, result.stdout, mark, result.code === 0);
    const body = [followed.stdout, result.stderr].filter((part) => part.trim() !== "").join("\n");
    if (result.timedOut) return fail(`${excerpt(body)}\nCommand timed out after ${timeout} ms and was stopped.${followed.note}`.trim());
    if (result.aborted) return fail(`${excerpt(body)}\nCommand was interrupted.`.trim());
    if (result.code !== 0 && !benign) return fail(`${await shapedOutput(body, true, state)}\nExit code ${result.code}${followed.note}`.trim());
    const shown = await shapedOutput(body, false, state);
    return ok((shown || "(no output)") + (benign ? `\n(exit code 1: no match or a difference, not a failure)` : "") + followed.note);
}

export const bashTool: NativeTool<BashInput> = {
    name: "Bash",
    description: [
        "Executes a given bash command and returns its output.",
        "",
        "The working directory persists between commands, but shell state does not: each command is its own process, so environment variables and aliases do not carry over. A cd carries over only from a command that succeeds and ends inside the session's folders; otherwise the shell is reset to the project folder and the result says so.",
        "",
        "IMPORTANT: Avoid using this tool to run `find`, `grep`, `cat`, `head`, `tail`, `sed`, `awk`, or `echo` commands, unless explicitly instructed or after you have verified that a dedicated tool cannot accomplish your task. Instead, use the appropriate dedicated tool as this will provide a much better experience for the user:",
        "- File search: Use Glob (NOT find or ls)",
        "- Content search: Use Grep (NOT grep or rg)",
        "- Read files: Use Read (NOT cat/head/tail)",
        "- Edit files: Use Edit (NOT sed/awk)",
        "- Write files: Use Write (NOT echo >/cat <<EOF)",
        "- Communication: Output text directly (NOT echo/printf)",
        "",
        "# Instructions",
        "- If your command will create new directories or files, first use this tool to run `ls` to verify the parent directory exists and is the correct location.",
        '- Always quote file paths that contain spaces with double quotes in your command (e.g., cd "path with spaces/file.txt").',
        "- Try to maintain your current working directory throughout the session by using absolute paths and avoiding usage of `cd`.",
        `- You may specify an optional timeout in milliseconds (up to ${BASH_MAX_TIMEOUT_MS}ms / ${BASH_MAX_TIMEOUT_MS / 60_000} minutes). By default, your command will timeout after ${BASH_DEFAULT_TIMEOUT_MS}ms (${BASH_DEFAULT_TIMEOUT_MS / 60_000} minutes). A command still running at its timeout is moved to the background instead of stopped (except sleep), and the result gives its id.`,
        "- Write a clear, concise description of what the command does.",
        `- Output over ${BASH_MAX_OUTPUT_CHARS} characters is saved to a file: the result shows the beginning and the file's path, which you can Read or Grep. A failed command shows a head-and-tail excerpt.`,
        "- An exit code 1 from grep, rg, find, diff, test or git diff is an answer (no match, a difference), not a failure.",
        `- Use run_in_background for servers, watchers and long builds; you do not need to append '&'. Read the output with BashOutput, stop it with TaskStop. At most ${BACKGROUND_SHELLS_MOST} run at once; they are stopped when the session ends.`,
        "- Do not use `sleep` to wait for something; use run_in_background, Monitor, or poll with a bounded loop.",
        "- When issuing multiple commands: if they are independent, make multiple Bash calls in a single message to run them in parallel; if they depend on each other, chain them with '&&' in one call. Use ';' only when you do not care whether earlier commands fail. Do NOT use newlines to separate commands (newlines are ok in quoted strings).",
        "",
        "# Committing changes with git",
        "Only create commits when requested by the user. If unclear, ask first. When the user asks you to commit:",
        "- Run git status, git diff (staged and unstaged) and git log (recent messages, for the repository's style) in parallel first.",
        "- Draft a concise message that says why, not only what. Never commit files that likely contain secrets (.env, credentials.json); warn the user if they ask you to.",
        "- NEVER update the git config, NEVER run destructive git commands (push --force, reset --hard, checkout ., clean -f, branch -D) unless the user explicitly asks, NEVER skip hooks (--no-verify) unless asked. Never use git commands with the -i flag (git rebase -i, git add -i): they need interactive input.",
        "- If a pre-commit hook fails, fix the problem and create a NEW commit; do not amend unless asked.",
        "- Pass the message with a HEREDOC: git commit -m \"$(cat <<'EOF'\\n   Commit message here.\\n   EOF\\n   )\"",
        "",
        "# Creating pull requests",
        "Use the gh command for ALL GitHub-related tasks (issues, pull requests, checks, releases). When asked to open a pull request: look at git status, the diff against the base branch and every commit on the branch (not only the latest) in parallel; push with -u if needed; create it with gh pr create --title \"...\" --body with a HEREDOC (a short summary and a test plan); return the PR URL."
    ].join("\n"),
    schema: bashInput,
    gate: "shell",
    writes: true,
    async run(input, { ws, state, signal }) {
        if (input.run_in_background) return startBackground(ws, state, shellArgv(ws.platform, input.command), input, "Bash");
        // Git Bash on Windows reports /c/... in $PWD; `pwd -W` gives C:/...
        const where = ws.platform === "win32" ? "$(pwd -W 2>/dev/null || pwd)" : "$PWD";
        const wrapped = `${input.command}\n__polaris_status=$?\nprintf '\\n${CWD_MARK}%s' "${where}"\nexit $__polaris_status`;
        return runForeground(ws, state, signal, input, shellArgv(ws.platform, wrapped), CWD_MARK);
    }
};

const bashOutputInput = z.object({
    bash_id: z.string().min(1).describe("The ID of the background shell to retrieve output from"),
    filter: z
        .string()
        .max(1_000)
        .optional()
        .describe("Optional regular expression to filter the output lines. Only lines matching this regex will be included in the result. Any lines that do not match will no longer be available to read.")
});

export const bashOutputTool: NativeTool<z.infer<typeof bashOutputInput>> = {
    name: "BashOutput",
    description: [
        "- Retrieves output from a running or completed background bash shell",
        "- Takes a bash_id parameter identifying the shell",
        "- Always returns only new output since the last check",
        "- Returns stdout and stderr output along with shell status",
        "- Supports optional regex filtering to show only lines matching a pattern",
        "- Use this tool when you need to monitor or check the output of a long-running shell"
    ].join("\n"),
    schema: bashOutputInput,
    gate: "none",
    writes: false,
    async run(input, { state }) {
        const job = state.shells.get(input.bash_id);
        if (!job) {
            const ids = [...state.shells.keys()];
            return fail(`No background command with id ${input.bash_id}.${ids.length ? ` Known: ${ids.join(", ")}.` : ""}`);
        }
        const since = outputSince(job.process, job.readAt);
        job.readAt = since.next;
        let fresh = since.text;
        if (input.filter) {
            let regex: RegExp;
            try {
                regex = new RegExp(input.filter);
            } catch (error) {
                return fail(`Invalid filter: ${(error as Error).message}`);
            }
            fresh = fresh.split(/\r?\n/).filter((line) => regex.test(line)).join("\n");
        }
        const status = job.process.running() ? "running" : `exited with code ${job.process.exitCode()}`;
        if (!job.process.running()) job.reported = true;
        const lost = since.lost > 0 ? `[${since.lost} characters of older output were dropped from the buffer.]\n` : "";
        return ok(`<status>${status}</status>\n${lost}${clipMiddle(fresh, BASH_MAX_OUTPUT_CHARS) || "(no new output)"}`);
    }
};

const killInput = z.object({ shell_id: z.string().min(1).describe("The ID of the background shell to kill") });

export const killShellTool: NativeTool<z.infer<typeof killInput>> = {
    name: "KillShell",
    description: "- Kills a running background bash shell by its ID\n- Takes a shell_id parameter identifying the shell to kill\n- Returns a success or failure status\n- Use this tool when you need to terminate a long-running shell (TaskStop does the same)",
    schema: killInput,
    gate: "none",
    writes: false,
    async run(input, { state }) {
        const job = state.shells.get(input.shell_id);
        if (!job) return fail(`No background command with id ${input.shell_id}.`);
        job.process.kill();
        state.shells.delete(input.shell_id);
        return ok(`Successfully killed shell: ${input.shell_id} (${job.command.slice(0, 200)})`);
    }
};

/**
 * Background commands that ended or ran past their limit since the last look,
 * as a notice for the model; stops the overdue ones. Null when nothing
 * changed. Called before each model call, as Claude Code notifies.
 */
export function drainShells(state: SessionState, now: number = Date.now()): string | null {
    const lines: string[] = [];
    for (const [id, job] of state.shells) {
        if (job.reported) continue;
        const label = job.description ?? job.command.slice(0, 120);
        if (job.process.running() && job.deadline !== undefined && now >= job.deadline) {
            job.process.kill();
            job.reported = true;
            lines.push(`Background command "${label}" (${id}) was stopped after reaching its background time limit. Start it again with a longer timeout if the work still needs it.`);
        } else if (!job.process.running()) {
            job.reported = true;
            lines.push(`Background command "${label}" (${id}) exited with code ${job.process.exitCode() ?? "unknown"}. Read its last output with BashOutput.`);
        }
    }
    return lines.length ? `<task-notification>\n${lines.join("\n")}\n</task-notification>` : null;
}

/** Stops every background command and watch: the session is ending. */
export function stopAllBackground(state: SessionState): void {
    for (const job of state.shells.values()) {
        try {
            job.process.kill();
        } catch {
            // Already gone.
        }
    }
    state.shells.clear();
    for (const id of [...state.monitors.keys()]) stopMonitor(state, id, "The session ended.");
    state.monitors.clear();
    for (const job of state.agents.values()) job.controller?.abort(new Error("The session ended."));
    if (state.outputDir) {
        void fs.rm(state.outputDir, { recursive: true, force: true }).catch(() => undefined);
        state.outputDir = null;
    }
}

// ---------------------------------------------------------------- PowerShell

const PS_CWD_MARK = "__POLARIS_NATIVE_PS_CWD__";

/** PowerShell 7 when it is there, else Windows PowerShell; profiles never load. */
export function powerShellArgv(program: "pwsh" | "powershell", command: string): string[] {
    return [program, "-NoLogo", "-NoProfile", "-NonInteractive", "-Command", command];
}

/** The command, then its status and the folder it ended in on a marked line. */
export function wrapPowerShell(command: string): string {
    return [
        "$global:LASTEXITCODE = 0",
        command,
        "$__polaris_ok = $?",
        "$__polaris_code = if ($global:LASTEXITCODE) { $global:LASTEXITCODE } elseif ($__polaris_ok) { 0 } else { 1 }",
        `[Console]::Out.Write("\n${PS_CWD_MARK}" + (Get-Location).ProviderPath)`,
        "exit $__polaris_code"
    ].join("\n");
}

export const powerShellTool: NativeTool<BashInput> = {
    name: "PowerShell",
    description: [
        "Executes a PowerShell command in the workspace (Windows) and returns its output.",
        "Each command is its own process: variables do not carry over, but a Set-Location inside the session's folders does. Profiles are not loaded.",
        `Default timeout ${BASH_DEFAULT_TIMEOUT_MS / 60_000} minutes, up to ${BASH_MAX_TIMEOUT_MS / 60_000}; a command still running at its timeout is moved to the background.`,
        "Use run_in_background for servers and watchers, then BashOutput to read them and TaskStop to stop them. An exit code 1 from a search that matched nothing or from git diff is not a failure.",
        "Use Read, Edit, Write, Glob and Grep instead of Get-Content, Set-Content, Get-ChildItem -Recurse and Select-String."
    ].join("\n"),
    schema: bashInput,
    gate: "shell",
    writes: true,
    only: "win32",
    async run(input, { ws, state, signal }) {
        const program = (await ws.has("pwsh")) ? "pwsh" : "powershell";
        if (input.run_in_background) return startBackground(ws, state, powerShellArgv(program, input.command), input, "PowerShell");
        return runForeground(ws, state, signal, input, powerShellArgv(program, wrapPowerShell(input.command)), PS_CWD_MARK, "");
    }
};

// ---------------------------------------------------------------- TaskStop

const taskStopInput = z
    .preprocess((raw) => {
        if (!raw || typeof raw !== "object") return raw;
        const record = raw as Record<string, unknown>;
        return { task_id: record.task_id ?? record.shell_id ?? record.id };
    }, z.object({ task_id: z.string().trim().min(1).max(100).describe("The ID of the background task to stop") }))
    .describe("A background task by its id.");

export const taskStopTool: NativeTool<{ task_id: string }> = {
    name: "TaskStop",
    description:
        "- Stops a running background task by its ID: a command started with run_in_background, a Monitor watch, or a background subagent\n- Takes a task_id parameter identifying the task to stop\n- Returns a success or failure status; when no task matches, the error lists what is running",
    schema: taskStopInput as unknown as z.ZodType<{ task_id: string }>,
    gate: "none",
    writes: false,
    async run(input, { state }) {
        const job = state.shells.get(input.task_id);
        if (job) {
            job.process.kill();
            state.shells.delete(input.task_id);
            return ok(`Stopped ${input.task_id}.`);
        }
        if (stopMonitor(state, input.task_id, "Stopped with TaskStop.")) {
            state.monitors.delete(input.task_id);
            return ok(`Stopped ${input.task_id}.`);
        }
        const agent = state.agents.get(input.task_id);
        if (agent?.running) {
            agent.controller?.abort(new Error("Stopped with TaskStop."));
            return ok(`Stopped the subagent ${input.task_id} (${agent.description}).`);
        }
        const running = [
            ...[...state.shells].filter(([, shell]) => shell.process.running()).map(([id]) => id),
            ...[...state.monitors].filter(([, watch]) => !watch.ended).map(([id]) => id),
            ...[...state.agents].filter(([, entry]) => entry.running).map(([id, entry]) => `${id} (${entry.description})`)
        ];
        return fail(`No running task with id ${input.task_id}.${running.length ? ` Running: ${running.join(", ")}.` : " Nothing is running."}`);
    }
};

// ---------------------------------------------------------------- TodoWrite

const todoInput = z.object({
    todos: z
        .array(
            z.object({
                content: z.string().trim().min(1).max(500),
                status: z.enum(["pending", "in_progress", "completed"]),
                activeForm: z.string().trim().min(1).max(500)
            })
        )
        .max(100)
});

export const todoWriteTool: NativeTool<z.infer<typeof todoInput>> = {
    name: "TodoWrite",
    description: [
        "Use this tool to create and manage a structured task list for your current coding session. This helps you track progress, organize complex tasks, and demonstrate thoroughness to the user. It also helps the user understand the progress of the task and overall progress of their requests.",
        "",
        "## When to Use This Tool",
        "1. Complex multi-step tasks - when a task requires 3 or more distinct steps or actions",
        "2. Non-trivial and complex tasks - tasks that require careful planning or multiple operations",
        "3. User explicitly requests todo list - when the user directly asks you to use the todo list",
        "4. User provides multiple tasks - when users provide a list of things to be done",
        "5. After receiving new instructions - immediately capture user requirements as todos",
        "6. When you start working on a task - mark it as in_progress BEFORE beginning work",
        "7. After completing a task - mark it as completed and add any new follow-up tasks discovered during implementation",
        "",
        "## When NOT to Use This Tool",
        "Skip it when there is only a single, straightforward task, the task is trivial, it can be completed in less than 3 trivial steps, or it is purely conversational or informational.",
        "",
        "## Task States and Management",
        "- Task states: pending (not yet started), in_progress (currently working on; limit to ONE task at a time), completed (finished successfully)",
        "- Each task has two forms: content, the imperative form describing what needs to be done (e.g. \"Run tests\"), and activeForm, the present continuous form shown during execution (e.g. \"Running tests\")",
        "- Update task status in real-time as you work. Mark tasks complete IMMEDIATELY after finishing (don't batch completions).",
        "- ONLY mark a task as completed when you have FULLY accomplished it. If you encounter errors, blockers, or cannot finish, keep the task as in_progress and add a new task describing what needs to be resolved. Never mark a task completed if tests are failing, the implementation is partial, or you hit unresolved errors.",
        "- Send the whole list each time; remove tasks that are no longer relevant."
    ].join("\n"),
    schema: todoInput,
    gate: "none",
    writes: false,
    async run(input, { state }) {
        state.todos = input.todos;
        const open = input.todos.filter((todo) => todo.status !== "completed").length;
        return ok(`The task list is saved: ${input.todos.length} items, ${open} open. Keep it current as you work.`);
    }
};

// ---------------------------------------------------------------- asks

const questionInput = z.object({
    question: z
        .string()
        .trim()
        .min(1)
        .max(500)
        .describe('The complete question to ask the user. Should be clear, specific, and end with a question mark. Example: "Which library should we use for date formatting?"'),
    header: z
        .string()
        .trim()
        .max(60)
        .optional()
        .describe('Very short label displayed as a chip/tag (max 12 chars). Examples: "Auth method", "Library", "Approach".'),
    multiSelect: z
        .boolean()
        .optional()
        .describe("Set to true to allow the user to select multiple options instead of just one. Use when choices are not mutually exclusive."),
    options: z
        .array(
            z.object({
                label: z.string().trim().min(1).max(200).describe("The display text for this option that the user will see and select. Should be concise (1-5 words)."),
                description: z.string().max(500).optional().describe("Explanation of what this option means or what will happen if chosen."),
                preview: z
                    .string()
                    .max(20_000)
                    .optional()
                    .describe("Optional preview shown while the option is focused: a mockup, a code snippet or a diagram that makes the choice concrete.")
            })
        )
        .min(2)
        .max(4)
        .describe("The available choices for this question. Must have 2-4 options. Each option should be a distinct, mutually exclusive choice (unless multiSelect is enabled). There should be no 'Other' option, that will be provided automatically.")
});
const askInput = z.object({
    questions: z.array(questionInput).min(1).max(4).describe("Questions to ask the user (1-4 questions)"),
    answers: z.record(z.string(), z.string()).optional().describe("User answers collected by the permission component"),
    metadata: z.record(z.string(), z.unknown()).optional().describe("Optional metadata for tracking and analytics purposes. Not displayed to user.")
});

export const askUserQuestionTool: NativeTool<z.infer<typeof askInput>> = {
    name: "AskUserQuestion",
    description: [
        "Use this tool when you need to ask the user questions during execution. This allows you to:",
        "1. Gather user preferences or requirements",
        "2. Clarify ambiguous instructions",
        "3. Get decisions on implementation choices as you work",
        "4. Offer choices to the user about what direction to take.",
        "",
        "Usage notes:",
        "- Users will always be able to select \"Other\" to provide custom text input",
        "- Use multiSelect: true to allow multiple answers to be selected for a question",
        "- If you recommend a specific option, make that the first option in the list and add \"(Recommended)\" at the end of the label",
        "- Do not ask what you can find out by reading the code, and do not use it to ask whether a plan is ready: in plan mode, present the plan with ExitPlanMode."
    ].join("\n"),
    schema: askInput,
    gate: "ask",
    writes: false,
    async run(input, { answer }) {
        const answers = (answer?.answers ?? input.answers ?? {}) as Record<string, string>;
        const lines = input.questions.map((q) => `"${q.question}"="${answers[q.question] ?? "(no answer)"}"`);
        return ok(`User has answered your questions: ${lines.join(", ")}. You can now continue with the user's answers in mind.`);
    }
};

const planInput = z.object({
    plan: z.string().trim().min(1).max(50_000).describe("The plan you came up with, that you want to run by the user for approval. Supports markdown. The plan should be pretty concise."),
    allowedPrompts: z
        .array(z.object({ tool: z.string().max(100), prompt: z.string().max(500) }))
        .max(50)
        .optional()
        .describe("Optional: the kinds of actions the plan will need permission for, as tool and a short description.")
});

export const exitPlanModeTool: NativeTool<z.infer<typeof planInput>> = {
    name: "ExitPlanMode",
    description: [
        "Use this tool when you are in plan mode and have finished planning and are ready to code. This will prompt the user to approve your plan.",
        "IMPORTANT: Only use this tool when the task requires planning the implementation steps of a task that requires writing code. For research tasks where you're gathering information, searching files, reading files or in general trying to understand the codebase - do NOT use this tool.",
        "Before using this tool, make sure the plan is unambiguous; if there are open choices, ask with AskUserQuestion first."
    ].join("\n"),
    schema: planInput,
    gate: "ask",
    writes: false,
    async run(_input, { state }) {
        state.mode = state.modeBeforePlan && state.modeBeforePlan !== "plan" ? state.modeBeforePlan : "default";
        state.modeBeforePlan = null;
        return ok("User has approved your plan. You can now start coding. Start with updating your todo list if applicable.");
    }
};

// ---------------------------------------------------------------- Agent

export type TaskInput = AgentInput;

/** Claude Code's former name for Agent, still accepted from a model or a
 *  hook that uses it. */
export const taskTool = agentTool;
export { agentTool };

// ---------------------------------------------------------------- sets

export const NATIVE_TOOLS: readonly NativeTool<never>[] = [
    readTool,
    writeTool,
    editTool,
    notebookEditTool,
    globTool,
    grepTool,
    lspTool,
    bashTool,
    powerShellTool,
    bashOutputTool,
    killShellTool,
    taskStopTool,
    monitorTool,
    webFetchTool,
    webSearchTool,
    todoWriteTool,
    ...TASK_TOOLS,
    askUserQuestionTool,
    enterPlanModeTool,
    exitPlanModeTool,
    enterWorktreeTool,
    exitWorktreeTool,
    ...CRON_TOOLS,
    agentTool,
    sendMessageTool
] as unknown as readonly NativeTool<never>[];

/** Names a model may still call a tool by, and the tool's name now. */
export const TOOL_ALIASES: Readonly<Record<string, string>> = { Task: "Agent", TaskOutput: "BashOutput", KillBash: "KillShell" };

/** The tools offered on `platform`: PowerShell only on Windows. */
export function toolsFor(tools: readonly NativeTool<never>[], platform: NodeJS.Platform): NativeTool<never>[] {
    return tools.filter((entry) => !entry.only || entry.only === platform);
}

/** Tools a subagent never gets: the ones that steer the session itself. */
const PARENT_ONLY = new Set([
    "Agent",
    "Task",
    "SendMessage",
    "TodoWrite",
    "EnterPlanMode",
    "ExitPlanMode",
    "Monitor",
    "TaskStop",
    "TaskCreate",
    "TaskGet",
    "TaskList",
    "TaskUpdate",
    "EnterWorktree",
    "ExitWorktree",
    "CronCreate",
    "CronDelete",
    "CronList"
]);

/** What the read-only types (Explore, Plan) may use. */
export const READ_ONLY_TOOLS = new Set(["Read", "Glob", "Grep", "LSP", "Bash", "PowerShell", "BashOutput", "WebFetch", "WebSearch"]);

/**
 * The tools a subagent gets: never the asks, never another Agent, only the
 * read-only ones for Explore and Plan, and for a custom type its `tools`
 * list less its `disallowedTools`. `extra` are the session's custom and MCP
 * tools, which general-purpose and custom types also get.
 */
export function subagentTools(
    type: string | undefined,
    types: readonly SubagentType[] = [],
    extra: readonly NativeTool<never>[] = []
): readonly NativeTool<never>[] {
    const usable = [...NATIVE_TOOLS, ...extra].filter((entry) => entry.gate !== "ask" && !PARENT_ONLY.has(entry.name));
    if (type === "Explore" || type === "Plan") return NATIVE_TOOLS.filter((entry) => READ_ONLY_TOOLS.has(entry.name));
    const custom = types.find((entry) => entry.name === type);
    if (!custom) return usable;
    const listed = custom.tools && custom.tools.length > 0 && !custom.tools.includes("*") ? new Set(custom.tools) : null;
    const denied = new Set(custom.disallowedTools ?? []);
    return usable.filter((entry) => (!listed || listed.has(entry.name) || [...listed].some((name) => name.endsWith("*") && entry.name.startsWith(name.slice(0, -1)))) && !denied.has(entry.name));
}
