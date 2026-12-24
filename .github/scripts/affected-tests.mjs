#!/usr/bin/env node
// Choose the web app's test files a change can affect.
//
//   node .github/scripts/affected-tests.mjs select <base> [head]   # JSON on stdout
//   node .github/scripts/affected-tests.mjs plan <selection.json>  # shards, as GitHub output
//   node .github/scripts/affected-tests.mjs map                    # what each test reads, JSON
//   node .github/scripts/affected-tests.mjs scopes <base> [head]   # ci_only / scripts / standalone, as GitHub output
//
// A test is affected when a changed file is the test itself, is in its import
// graph, or is a file or folder the test (or code it imports) reads by path -
// `readFileSync(join(process.cwd(), "src/x.ts"))`, `readdirSync(SRC)`, a script it
// runs. Those paths are worked out statically from the syntax tree: string
// constants, template literals, `join`/`resolve`/`new URL(..., import.meta.url)`,
// `process.cwd()` (the suite runs from apps/web) and `__dirname` are folded into a
// path; a part that cannot be folded becomes a wildcard (`join(APPS, name,
// "package.json")` is every apps/*/package.json). Listing a folder depends only on
// what is added to or removed from it. A test that reads a path nothing can be
// folded from - a function parameter - stands on the folders it lists or reads
// under; with none, it is listed as unresolved and always runs.
//
// The import graph is TypeScript's own pre-processor (`ts.preProcessFile`), so
// comments and strings never count as imports, plus `vi.mock`/`vi.importActual`
// and template dynamic imports from the syntax tree. A workspace package
// (`@polaris/core`, `@polaris-app/places`) counts as its whole folder and the
// workspace packages it depends on, since tests load its build.
//
// The whole suite runs instead when a change reaches something every test loads:
// the vitest config, the setup files and everything they import, the tsconfigs,
// a dependency (the lockfile, as npm-lock-reaches.mjs decides, or a package.json),
// the workflow, the composite actions it runs, or this script. When the selection cannot be made at all - an
// unreadable base, a parse failure - it answers "full" too: not knowing is a
// reason to run.

import * as fs from "node:fs";
import * as path from "node:path";
import * as process from "node:process";
import { fileURLToPath } from "node:url";
import * as child from "node:child_process";
import { createRequire } from "node:module";

const WEB = "dashboard/apps/web";
const TEST_FILE = /\.(test|spec)\.[cm]?[jt]sx?$/;
const CODE_EXT = [".ts", ".tsx", ".mts", ".cts", ".d.ts", ".js", ".jsx", ".mjs", ".cjs", ".json"];
// Calls that read a path. A strong name is a read wherever it is called; a weak
// one (`stat`, `open`) only when it comes from node:fs.
const STRONG_FS_SINKS = new Set([
    "readFile", "readFileSync", "readdir", "readdirSync", "existsSync", "statSync", "lstatSync", "accessSync",
    "createReadStream", "opendir", "opendirSync", "globSync", "readlinkSync", "realpathSync", "openSync", "copyFileSync", "cpSync"
]);
const WEAK_FS_SINKS = new Set(["stat", "lstat", "access", "open", "glob", "exists", "cp", "copyFile", "readlink", "realpath", "watch"]);
const SPAWN_SINKS = new Set(["execFile", "execFileSync", "spawn", "spawnSync", "exec", "execSync", "fork", "execa", "Worker"]);
const PATH_BUILDERS = new Set(["join", "resolve", "dirname", "fileURLToPath", "normalize", "relative"]);
// Calls whose result is a temporary location, never a file in the repository.
const TEMP_SOURCES = new Set(["tmpdir", "mkdtemp", "mkdtempSync", "homedir"]);
const ANALYSE = /readFile|readdir|existsSync|statSync|createReadStream|opendir|globSync|import\.meta|__dirname|__filename|process\.cwd|\bvi\.(mock|doMock|importActual|importMock|unmock)\b|import\s*\(\s*`|require\s*\(\s*`|exec(File)?(Sync)?\s*\(|spawn(Sync)?\s*\(|\bfork\s*\(|new\s+Worker\s*\(/;

/**
 * Files every test loads, relative to the repository. Their own imports are
 * followed too (the setup files reach a good part of the app).
 */
export const GLOBAL_FILES = [
    `${WEB}/vitest.config.ts`,
    `${WEB}/tsconfig.json`,
    `${WEB}/package.json`,
    "dashboard/tsconfig.base.json",
    "dashboard/package.json",
    // How every dependency is installed.
    "dashboard/.npmrc",
    ".github/workflows/dashboard-ci.yml",
    ".github/scripts/affected-tests.mjs",
    ".github/scripts/npm-lock-reaches.mjs"
];
/** Folders whose every file every test loads. */
export const GLOBAL_PREFIXES = [`${WEB}/test/setup/`, "dashboard/patches/", ".github/actions/"];

const TEMP = Symbol("temp");
const VROOT = "/repo";
/** Folders that, alone, name a whole app rather than a file in it. */
const BASE_DIRS = new Set(["dashboard", WEB, `${WEB}/src`, "dashboard/apps", "dashboard/packages"]);


function loadTypescript(root) {
    const tries = [process.env.AFFECTED_TESTS_TYPESCRIPT, path.join(root, "dashboard", "package.json"), import.meta.url].filter(Boolean);
    for (const from of tries) {
        try {
            const at = from.startsWith("file:") ? from : path.resolve(from);
            return createRequire(at.endsWith(".json") || at.startsWith("file:") ? at : path.join(at, "noop.js"))("typescript");
        } catch {}
    }
    throw new Error("typescript is not installed (set AFFECTED_TESTS_TYPESCRIPT to a folder that has it)");
}

/** Every tracked file under the repository, as forward-slash paths relative to it. */
export function listFiles(root) {
    try {
        const out = child.execFileSync("git", ["ls-files", "-z", "--", "dashboard", ".github", "clients", "crates", "docs", "scripts"], {
            cwd: root, encoding: "utf8", maxBuffer: 1 << 28, stdio: ["ignore", "pipe", "ignore"]
        });
        return out.split("\0").filter(Boolean);
    } catch {
        const files = [];
        const walk = (dir) => {
            for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
                if (entry.name === "node_modules" || entry.name === ".git" || entry.name === ".next") continue;
                const rel = dir ? `${dir}/${entry.name}` : entry.name;
                if (entry.isDirectory()) walk(rel);
                else files.push(rel);
            }
        };
        walk("");
        return files;
    }
}

/**
 * The import graph and the paths read, for the tree at `root`.
 * @param {string} root the repository root
 * @param {{ files?: string[] }} [options]
 */
export function buildIndex(root, options = {}) {
    const ts = loadTypescript(root);
    const files = options.files ?? listFiles(root);
    const fileSet = new Set(files);
    const dirSet = new Set();
    for (const file of files) for (let at = file.lastIndexOf("/"); at > 0; at = file.lastIndexOf("/", at - 1)) {
        const dir = file.slice(0, at);
        if (dirSet.has(dir)) break;
        dirSet.add(dir);
    }
    // Paths are folded against a fixed stand-in for the checkout, so the answer
    // is the same on any machine; only reading a file uses the real one.
    const abs = (rel) => path.posix.join(VROOT, rel);
    const toRel = (absolute) => {
        const rel = path.posix.relative(VROOT, absolute);
        return rel.startsWith("..") || path.posix.isAbsolute(rel) ? null : rel;
    };

    // Workspace packages: name -> folder, and the workspaces each depends on.
    const workspaces = new Map();
    for (const file of files) {
        const match = /^dashboard\/(packages|apps|services)\/[^/]+\/package\.json$/.exec(file);
        if (!match) continue;
        try {
            const manifest = JSON.parse(fs.readFileSync(path.join(root, file), "utf8"));
            if (manifest.name) workspaces.set(manifest.name, { dir: path.posix.dirname(file), manifest });
        } catch {}
    }
    const workspaceDeps = new Map();
    for (const [name, { manifest }] of workspaces) {
        const deps = new Set();
        for (const field of ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"]) {
            for (const dep of Object.keys(manifest[field] ?? {})) if (workspaces.has(dep) && dep !== name) deps.add(dep);
        }
        workspaceDeps.set(name, deps);
    }
    /** A workspace and everything it depends on, transitively, as folders. */
    const workspaceClosure = (name) => {
        const seen = new Set();
        const queue = [name];
        while (queue.length) {
            const next = queue.pop();
            if (seen.has(next)) continue;
            seen.add(next);
            for (const dep of workspaceDeps.get(next) ?? []) queue.push(dep);
        }
        return [...seen].map((each) => workspaces.get(each).dir);
    };
    const workspaceOf = (specifier) => {
        let best = null;
        for (const name of workspaces.keys()) {
            if ((specifier === name || specifier.startsWith(`${name}/`)) && (!best || name.length > best.length)) best = name;
        }
        return best;
    };

    // `paths` aliases from the nearest tsconfig.json.
    const aliasCache = new Map();
    const aliasesFor = (dir) => {
        if (aliasCache.has(dir)) return aliasCache.get(dir);
        let result = [];
        const config = `${dir}/tsconfig.json`;
        if (fileSet.has(config)) {
            const parsed = ts.parseConfigFileTextToJson(config, fs.readFileSync(path.join(root, config), "utf8"));
            const options = parsed.config?.compilerOptions ?? {};
            const base = path.posix.join(dir, options.baseUrl ?? ".");
            result = Object.entries(options.paths ?? {}).map(([pattern, targets]) => ({
                pattern, targets: targets.map((target) => path.posix.join(base, target))
            }));
        } else if (dir.includes("/")) result = aliasesFor(path.posix.dirname(dir));
        aliasCache.set(dir, result);
        return result;
    };

    const resolveFile = (candidate) => {
        const tries = [candidate];
        const ext = /\.(m|c)?jsx?$/.exec(candidate);
        if (ext) {
            const stem = candidate.slice(0, -ext[0].length);
            tries.push(`${stem}.ts`, `${stem}.tsx`, `${stem}.mts`, `${stem}.cts`, `${stem}.d.ts`);
        }
        for (const each of CODE_EXT) tries.push(candidate + each);
        for (const each of CODE_EXT) tries.push(`${candidate}/index${each}`);
        for (const each of tries) if (fileSet.has(each)) return each;
        return null;
    };

    /**
     * Where an import specifier from `from` lands: a file, a workspace's folders,
     * nothing (an installed package), or unresolved.
     */
    const resolveSpecifier = (from, raw) => {
        const specifier = raw.replace(/[?#].*$/, "");
        if (!specifier || /^(node:|data:|https?:|virtual:)/.test(specifier)) return { external: true };
        const fromDir = path.posix.dirname(from);
        if (specifier.startsWith(".") || specifier.startsWith("/")) {
            const target = specifier.startsWith("/") ? specifier.slice(1) : path.posix.join(fromDir, specifier);
            if (target.includes("node_modules/")) return { external: true };
            const file = resolveFile(target);
            return file ? { file } : { unresolved: specifier, missing: target };
        }
        // vitest's own alias, which applies to every file a test loads.
        if (specifier.startsWith("@/")) {
            const file = resolveFile(`${WEB}/src/${specifier.slice(2)}`);
            if (file) return { file };
        }
        for (const { pattern, targets } of aliasesFor(fromDir)) {
            const star = pattern.indexOf("*");
            const head = star < 0 ? pattern : pattern.slice(0, star);
            const tail = star < 0 ? "" : pattern.slice(star + 1);
            if (star < 0 ? specifier !== pattern : !(specifier.startsWith(head) && specifier.endsWith(tail))) continue;
            const middle = star < 0 ? "" : specifier.slice(head.length, specifier.length - tail.length);
            for (const target of targets) {
                const file = resolveFile(target.replace("*", middle));
                if (file) return { file };
            }
            return { unresolved: specifier, missing: targets[0]?.replace("*", middle) };
        }
        const workspace = workspaceOf(specifier);
        if (workspace) return { workspace };
        return { external: true };
    };


    /** One file's imports and the repository paths it reads. */
    const analyse = (rel) => {
        const text = fs.readFileSync(path.join(root, rel), "utf8");
        const imports = [];
        const reads = [];
        let unresolvedSink = false;
        const unresolvedAt = [];
        const info = ts.preProcessFile(text, true, true);
        // `import("x")` loads x only when that line runs; everything else loads with the file.
        const lazyAt = (pos) => /\bimport\s*\(\s*$/.test(text.slice(Math.max(0, pos - 40), pos).replace(/["'`]$/, ""));
        // `import type` and `export type ... from` are erased before anything runs.
        const typeOnlyAt = (pos) => /(?:^|[;}])\s*(?:import|export)\s+type\s[^;]*\bfrom\s*["']?$/.test(text.slice(Math.max(0, pos - 4000), pos));
        const found = info.importedFiles
            .filter((each) => !typeOnlyAt(each.pos))
            .map((each) => ({ spec: each.fileName, pos: each.pos, lazy: lazyAt(each.pos) }));
        for (const each of info.referencedFiles) found.push({ spec: each.fileName.startsWith(".") ? each.fileName : `./${each.fileName}`, pos: each.pos, lazy: false });
        imports.push(...found);
        if (!ANALYSE.test(text)) return { imports, reads, unresolvedSink };

        const kind = /\.(m|c)?jsx?$/.test(rel) ? ts.ScriptKind.JSX : rel.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
        const source = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true, kind);
        const fileAbs = abs(rel);
        const dirAbs = path.posix.dirname(fileAbs);
        const cwdAbs = abs(WEB);
        // Test code: a test file or anything under the suite's own folder (helpers).
        const isTest = TEST_FILE.test(rel) || rel.startsWith(`${WEB}/test/`);

        // Every binding a name can have in this file: `const x = <expr>` anywhere,
        // and `for (const x of <iterable>)`. Names imported from node:fs and node:path.
        const bindings = new Map();
        const bind = (name, value) => {
            if (!bindings.has(name)) bindings.set(name, []);
            bindings.get(name).push(value);
        };
        const fsNames = new Set();
        const pathNames = new Set();
        const namespaceOf = new Map();
        const scan = (node) => {
            if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
                const from = node.moduleSpecifier.text.replace(/^node:/, "");
                const target = /^fs(\/promises)?$/.test(from) ? fsNames : /^(path(\/posix)?|url)$/.test(from) ? pathNames : null;
                const clause = node.importClause;
                if (target && clause) {
                    if (clause.name) namespaceOf.set(clause.name.text, target);
                    const named = clause.namedBindings;
                    if (named && ts.isNamespaceImport(named)) namespaceOf.set(named.name.text, target);
                    if (named && ts.isNamedImports(named)) for (const each of named.elements) target.add(each.name.text);
                }
            }
            if (ts.isVariableDeclaration(node) && node.initializer) {
                if (ts.isIdentifier(node.name)) bind(node.name.text, { expr: node.initializer });
                else if (ts.isObjectBindingPattern(node.name)) {
                    // `const { readFile } = await import("node:fs/promises")`
                    const from = /import\(\s*["'](?:node:)?([a-z/]+)["']/.exec(node.initializer.getText(source))?.[1];
                    const target = from && /^fs(\/promises)?$/.test(from) ? fsNames : from && /^(path(\/posix)?|url)$/.test(from) ? pathNames : null;
                    if (target) for (const each of node.name.elements) if (ts.isIdentifier(each.name)) target.add(each.name.text);
                }
            }
            if (ts.isForOfStatement(node) && ts.isVariableDeclarationList(node.initializer)) {
                const [declaration] = node.initializer.declarations;
                if (declaration && ts.isIdentifier(declaration.name)) bind(declaration.name.text, { iterable: node.expression });
            }
            // `home = mkdtempSync(...)` in a beforeEach.
            if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isIdentifier(node.left)) bind(node.left.text, { expr: node.right });
            if (ts.isFunctionDeclaration(node) && node.name) functions.set(node.name.text, node);
            if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer))) {
                functions.set(node.name.text, node.initializer);
            }
            if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
                if (!callSites.has(node.expression.text)) callSites.set(node.expression.text, []);
                callSites.get(node.expression.text).push(node);
            }
            ts.forEachChild(node, scan);
        };
        const functions = new Map();
        const callSites = new Map();
        scan(source);
        /** The name a function is called by, or null for a callback. */
        const functionName = (fn) => {
            if (ts.isFunctionDeclaration(fn) && fn.name) return fn.name.text;
            if (fn.parent && ts.isVariableDeclaration(fn.parent) && ts.isIdentifier(fn.parent.name)) return fn.parent.name.text;
            return null;
        };
        /** The expression a function returns, when it is one expression or one `return`. */
        const returned = (fn) => {
            if (!fn.body) return null;
            if (!ts.isBlock(fn.body)) return fn.body;
            const returns = fn.body.statements.filter(ts.isReturnStatement);
            return returns.length === 1 ? returns[0].expression ?? null : null;
        };

        const calleeName = (expr) => ts.isIdentifier(expr) ? expr.text : ts.isPropertyAccessExpression(expr) ? expr.name.text : null;
        const rootName = (expr) => {
            while (ts.isPropertyAccessExpression(expr)) expr = expr.expression;
            return ts.isIdentifier(expr) ? expr.text : null;
        };
        /** Is this call one of `names` from the module set `from` (or, for a strong name, any)? */
        const fromModule = (call, names) => {
            const expr = call.expression;
            if (ts.isIdentifier(expr)) return names.has(expr.text);
            if (ts.isPropertyAccessExpression(expr)) return namespaceOf.get(rootName(expr)) === names;
            return false;
        };
        const isPathCall = (call, name) => PATH_BUILDERS.has(name) && fromModule(call, pathNames);

        const MAX = 24;
        const product = (lists) => {
            let out = [[]];
            for (const list of lists) {
                const next = [];
                for (const head of out) for (const item of list) if (next.length < MAX) next.push([...head, item]);
                out = next;
            }
            return out;
        };
        const textOf = (value) => typeof value === "string" ? value : value.p;
        const evaluating = new Set();
        const EMPTY = new Map();
        const ARRAY_METHODS = new Set(["filter", "map", "flatMap", "sort", "slice", "flat", "concat", "toSorted", "reverse"]);
        /**
         * What iterating over a local function's result yields: a folder walk
         * (`for (const file of sources(root))`) gives files under the folder it
         * is handed, so its elements are everything under its path arguments.
         */
        const walked = (expr, depth = 0) => {
            if (ts.isCallExpression(expr) && ts.isPropertyAccessExpression(expr.expression) && expr.expression.name.text === "map") {
                // `[...].map((root) => join(APPS, root))`: the callback applied to each element.
                const [callback] = expr.arguments;
                const elements = walked(expr.expression.expression, depth);
                if (!callback || !(ts.isArrowFunction(callback) || ts.isFunctionExpression(callback)) || callback.parameters.length < 1 || !ts.isIdentifier(callback.parameters[0].name)) return [];
                const body = returned(callback);
                if (!body) return [];
                return elements.flatMap((element) => evaluate(body, new Map([[callback.parameters[0].name.text, [element]]])));
            }
            while (ts.isCallExpression(expr) && ts.isPropertyAccessExpression(expr.expression) && ARRAY_METHODS.has(expr.expression.name.text) && expr.expression.name.text !== "flatMap") {
                expr = expr.expression.expression;
            }
            if (ts.isParenthesizedExpression(expr) || ts.isAwaitExpression(expr) || ts.isSpreadElement(expr)) return walked(expr.expression, depth);
            if (ts.isArrayLiteralExpression(expr)) return expr.elements.flatMap((each) => ts.isSpreadElement(each) ? walked(each.expression, depth) : evaluate(each));
            if (ts.isIdentifier(expr) && depth < 4) {
                const found = bindings.get(expr.text);
                if (found?.length === 1 && found[0].expr) return walked(found[0].expr, depth + 1);
                return [];
            }
            if (!ts.isCallExpression(expr) || !ts.isIdentifier(expr.expression) || !functions.has(expr.expression.text)) return [];
            const under = expr.arguments.flatMap((arg) => evaluate(arg)).filter((value) => typeof value === "object");
            return under.map((value) => ({ p: `${value.p}/\0` }));
        };
        /** The function whose parameter this identifier is, and its position. */
        const parameterOf = (identifier) => {
            for (let at = identifier.parent; at; at = at.parent) {
                if (!ts.isFunctionLike(at) || !at.parameters) continue;
                const index = at.parameters.findIndex((each) => ts.isIdentifier(each.name) && each.name.text === identifier.text);
                if (index >= 0) return { fn: at, index };
            }
            return null;
        };
        const inside = (node, fn) => {
            for (let at = node; at; at = at.parent) if (at === fn) return true;
            return false;
        };
        /**
         * A parameter has the values its callers pass. A call from inside the
         * function itself (a folder walk recursing) is everything under what the
         * outer calls pass.
         */
        const parameterValues = (fn, index) => {
            const name = functionName(fn);
            if (!name || evaluating.has(fn) || evaluating.size > 12) return [];
            evaluating.add(fn);
            const values = [];
            let unknown = false;
            let recursive = false;
            for (const call of callSites.get(name) ?? []) {
                if (inside(call, fn)) {
                    recursive = true;
                    continue;
                }
                const got = call.arguments[index] ? evaluate(call.arguments[index]) : [];
                if (!got.length) unknown = true;
                values.push(...got);
            }
            evaluating.delete(fn);
            if (unknown || !values.length) return [];
            if (!recursive) return values;
            return [...values, ...values.filter((value) => typeof value === "object").map((value) => ({ p: `${value.p}/\0` }))];
        };
        /**
         * Every value an expression can have: a string, a path `{ p }` (absolute,
         * `\0` where a part could not be folded) or TEMP; [] when nothing is known.
         */
        const evaluate = (node, env = EMPTY) => {
            if (!node) return [];
            const inner = (child) => evaluate(child, env);
            if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return [node.text];
            if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node) || ts.isAwaitExpression(node) || (ts.isSatisfiesExpression && ts.isSatisfiesExpression(node))) {
                return inner(node.expression);
            }
            if (ts.isConditionalExpression(node)) return [...inner(node.whenTrue), ...inner(node.whenFalse)];
            if (ts.isTemplateExpression(node)) {
                const parts = [[node.head.text]];
                for (const span of node.templateSpans) parts.push(inner(span.expression), [span.literal.text]);
                return concat(parts);
            }
            if (ts.isBinaryExpression(node)) {
                const op = node.operatorToken.kind;
                if (op === ts.SyntaxKind.PlusToken) return concat([inner(node.left), inner(node.right)]);
                if (op === ts.SyntaxKind.QuestionQuestionToken || op === ts.SyntaxKind.BarBarToken) return [...inner(node.left), ...inner(node.right)];
                return [];
            }
            if (ts.isIdentifier(node)) {
                if (node.text === "__dirname") return [{ p: dirAbs }];
                if (node.text === "__filename") return [{ p: fileAbs }];
                if (env.has(node.text)) return env.get(node.text);
                const param = parameterOf(node);
                if (param) return parameterValues(param.fn, param.index);
                const found = bindings.get(node.text);
                if (!found || evaluating.has(node.text)) return [];
                evaluating.add(node.text);
                const values = [];
                let unknown = false;
                for (const each of found) {
                    let got = [];
                    if (each.expr) got = inner(each.expr);
                    else if (ts.isArrayLiteralExpression(each.iterable)) got = each.iterable.elements.flatMap((each) => evaluate(each));
                    else if (ts.isCallExpression(each.iterable) && /^readdir(Sync)?$/.test(calleeName(each.iterable.expression) ?? "")) got = ["\0"];
                    else got = walked(each.iterable);
                    if (!got.length) unknown = true;
                    values.push(...got);
                }
                evaluating.delete(node.text);
                // One binding nothing is known about makes the name unknown, not narrower.
                return unknown ? [] : values;
            }
            if (ts.isPropertyAccessExpression(node)) {
                const text = node.getText(source);
                if (text === "import.meta.url") return [`file://${fileAbs}`];
                if (text === "import.meta.dirname") return [{ p: dirAbs }];
                if (text === "import.meta.filename") return [{ p: fileAbs }];
                if (node.name.text === "pathname" || node.name.text === "href") return inner(node.expression).map(fromUrl);
                return [];
            }
            if (ts.isNewExpression(node) && calleeName(node.expression) === "URL") {
                const [relArg, baseArg] = node.arguments ?? [];
                if (!baseArg) return [];
                return product([orUnknown(inner(relArg)), inner(baseArg)]).map(([r, b]) => urlJoin(r, b)).filter(Boolean);
            }
            if (ts.isCallExpression(node)) {
                const name = calleeName(node.expression);
                if (node.expression.getText(source) === "process.cwd") return [{ p: cwdAbs }];
                if (name && TEMP_SOURCES.has(name)) return [TEMP];
                const local = ts.isIdentifier(node.expression) ? functions.get(node.expression.text) : null;
                if (local && !evaluating.has(local) && evaluating.size <= 12) {
                    const result = returned(local);
                    if (!result) return [];
                    const bound = new Map();
                    local.parameters.forEach((each, at) => {
                        if (ts.isIdentifier(each.name)) bound.set(each.name.text, orUnknown(node.arguments[at] ? inner(node.arguments[at]) : []));
                    });
                    evaluating.add(local);
                    const values = evaluate(result, bound);
                    evaluating.delete(local);
                    return values;
                }
                if (name === "String") return inner(node.arguments[0]);
                if (name === "toString" && ts.isPropertyAccessExpression(node.expression)) return inner(node.expression.expression);
                if (name === "fileURLToPath") return inner(node.arguments[0]).map(fromUrl);
                if (name === "realpath" || name === "realpathSync") return inner(node.arguments[0]);
                // An installed package's file, not one of this tree.
                if (name === "resolve" && ts.isPropertyAccessExpression(node.expression) && rootName(node.expression) === "require") return [TEMP];
                if (name === "dirname" && isPathCall(node, name)) return inner(node.arguments[0]).map((v) => v === TEMP ? TEMP : { p: path.posix.dirname(textOf(fromUrl(v))) });
                if ((name === "join" || name === "resolve" || name === "normalize") && isPathCall(node, name)) return joinPaths(node.arguments.map((each) => evaluate(each)), name === "resolve");
                return [];
            }
            return [];
        };
        /** An unknown part folds to the wildcard. */
        const orUnknown = (list) => list.length ? list : ["\0"];
        const concat = (lists) => {
            if (lists.every((list) => !list.length)) return [];
            const out = [];
            for (const parts of product(lists.map(orUnknown))) {
                if (parts.includes(TEMP)) { out.push(TEMP); continue; }
                const joined = parts.map(textOf).join("");
                if (!joined || joined.startsWith("\0")) continue;
                out.push(parts.some((part) => typeof part === "object") ? { p: joined } : joined);
            }
            return out;
        };
        const joinPaths = (lists, isResolve) => {
            if (!lists.length || !lists[0].length) return [];
            return product(lists.map(orUnknown)).map((parts) => {
                if (parts.includes(TEMP)) return TEMP;
                const strings = parts.map((part) => textOf(fromUrl(part)));
                let joined = isResolve ? path.posix.resolve(cwdAbs, ...strings) : path.posix.join(...strings);
                if (!path.posix.isAbsolute(joined)) joined = path.posix.join(cwdAbs, joined);
                return { p: joined };
            });
        };
        const fromUrl = (value) => {
            if (value === TEMP) return TEMP;
            const text = textOf(value);
            return text.startsWith("file://") ? { p: text.slice(7) } : value;
        };
        const urlJoin = (relValue, baseValue) => {
            if (relValue === TEMP || baseValue === TEMP) return TEMP;
            const base = textOf(baseValue);
            if (!base.startsWith("file://")) return null;
            const baseDir = base.endsWith("/") ? base.slice(7, -1) : path.posix.dirname(base.slice(7));
            return `file://${path.posix.join(baseDir, textOf(relValue))}`;
        };

        /**
         * Record a value used as a path. `list` reads only a folder's entries;
         * `content` reads the file (or, for a folder, anything under it).
         * Returns false when the value names nothing that can be tied to the tree.
         */
        const record = (value, readKind, { relativeTo = cwdAbs, filesOnly = false } = {}) => {
            if (value === TEMP) return true;
            let text = textOf(value);
            if (text.startsWith("file://")) text = text.slice(7);
            else if (/^[a-z][a-z0-9+.-]*:/i.test(text)) return true; // A URL or a scheme, not a file.
            if (text.startsWith("\0")) return false;
            if (!path.posix.isAbsolute(text)) {
                // A relative string is a path only when it looks like one.
                if (/\s/.test(text) || text.length > 300) return true;
                text = path.posix.join(relativeTo, text);
            }
            const cut = text.indexOf("\0");
            const anchor = (cut < 0 ? text : text.slice(0, cut)).replace(/\/+$/, "");
            const relAnchor = toRel(anchor.endsWith("/") || cut < 0 ? anchor : anchor);
            if (relAnchor === null) return true; // Outside the repository: the system, a temp dir.
            if (relAnchor === "" || relAnchor === ".") return false;
            const pattern = toRel(text.replace(/\/+$/, "")) ?? relAnchor;
            const isDir = cut < 0 && dirSet.has(pattern);
            // Outside test code, a folder with nothing folded under it (`join(process.cwd(),
            // name)`) is a runtime location, not a file of this tree.
            if (!isTest && cut >= 0 && BASE_DIRS.has(path.posix.dirname(`${pattern.slice(0, pattern.indexOf("\0"))}x`))) return true;
            // A bare word handed to a command is a path only when it is a file here.
            if (filesOnly && (cut >= 0 || !fileSet.has(pattern))) return true;
            if (isDir) reads.push({ pattern: `${pattern}/\0`, kind: readKind === "list" ? "list" : "content" });
            else reads.push({ pattern, kind: "content" });
            return true;
        };

        const visit = (node) => {
            if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
                const name = calleeName(node.expression);
                const args = node.arguments ?? [];
                const isVi = ts.isPropertyAccessExpression(node.expression) && rootName(node.expression) === "vi";
                if (isVi && VI_MODULE_CALLS.has(name) && args[0]) {
                    // The mocked module itself is loaded only by whoever imports it; what
                    // its factory imports is loaded only when that module is.
                    for (const value of evaluate(args[0])) {
                        if (typeof value !== "string" || value.includes("\0")) continue;
                        imports.push({ spec: value, lazy: true });
                        if (args[1]) for (const each of found) if (each.pos >= args[1].pos && each.pos < args[1].end) each.mockOf = value;
                    }
                } else if ((node.expression.kind === ts.SyntaxKind.ImportKeyword || name === "require") && args[0] && !ts.isStringLiteralLike(args[0])) {
                    // A computed import: whatever it can name under the part that folds.
                    for (const value of evaluate(args[0])) {
                        if (value === TEMP) continue;
                        const spec = textOf(value);
                        if (spec.startsWith(".")) record({ p: path.posix.join(dirAbs, spec) }, "content");
                        else if (spec.startsWith("@/")) record({ p: path.posix.join(abs(WEB), "src", spec.slice(2)) }, "content");
                        else if (typeof value === "object") record(value, "content");
                    }
                } else if (name && (STRONG_FS_SINKS.has(name) || (WEAK_FS_SINKS.has(name) && fromModule(node, fsNames))) && args[0]) {
                    const values = evaluate(args[0]);
                    const readKind = LIST_SINKS.has(name) ? "list" : "content";
                    let tied = values.length > 0;
                    for (const value of values) if (!record(value, readKind)) tied = false;
                    if (!tied) {
                        unresolvedSink = true;
                        unresolvedAt.push(`${name}(${args[0].getText(source).slice(0, 80)})`);
                    }
                } else if (name && SPAWN_SINKS.has(name)) {
                    for (const arg of args) {
                        const items = ts.isArrayLiteralExpression(arg) ? arg.elements : [arg];
                        for (const item of items) for (const value of evaluate(item)) {
                            if (typeof value === "string") {
                                for (const word of value.split(/\s+/)) if (/[./]/.test(word) && !word.includes("\0") && !word.startsWith("-")) record(word, "content", { filesOnly: true });
                            } else if (value !== TEMP && !/\s/.test(value.p)) record(value, "content");
                        }
                    }
                } else if (name && (isPathCall(node, name) || name === "URL" || name === "fileURLToPath")) {
                    // A path built and handed elsewhere (a worker, a helper): only a file counts.
                    for (const value of evaluate(node)) {
                        if (value === TEMP) continue;
                        const target = toRel(textOf(fromUrl(value)));
                        if (target && fileSet.has(target)) reads.push({ pattern: target, kind: "content" });
                    }
                }
            }
            ts.forEachChild(node, visit);
        };
        visit(source);
        return { imports, reads, unresolvedSink: unresolvedSink && isTest, unresolvedAt };
    };

    // The graph, from every web test file outward.
    const tests = files.filter((file) => file.startsWith(`${WEB}/`) && TEST_FILE.test(file) && !file.includes("/node_modules/"));
    const nodes = new Map();
    const unresolvedImports = [];
    const node = (rel) => {
        if (nodes.has(rel)) return nodes.get(rel);
        const entry = { files: new Set(), lazy: new Set(), mocks: new Map(), workspaces: new Set(), reads: [], unresolvedSink: false, unreadable: false };
        nodes.set(rel, entry);
        if (!/\.(m|c)?[jt]sx?$/.test(rel) || rel.endsWith(".d.ts") && rel.includes("/node_modules/")) return entry;
        let result;
        try {
            result = analyse(rel);
        } catch (error) {
            if (process.env.AFFECTED_TESTS_DEBUG) process.stderr.write(`${rel}: ${error.stack}
`);
            // A file the parser cannot read is a file nothing can be said about.
            entry.unreadable = true;
            return entry;
        }
        // A path read nothing could be folded from stands for the folders this
        // file lists or reads under: the file it reads was almost always found
        // there. With none, nothing can be said and the file is unresolved.
        const loose = result.reads.some((read) => read.kind === "list" || read.pattern.includes("\0"));
        entry.reads = result.unresolvedSink ? result.reads.map((read) => read.kind === "list" ? { ...read, kind: "content" } : read) : result.reads;
        entry.unresolvedSink = result.unresolvedSink && !loose;
        if (entry.unresolvedSink) entry.unresolvedAt = result.unresolvedAt;
        for (const { spec: specifier, lazy, mockOf } of result.imports) {
            const target = resolveSpecifier(rel, specifier);
            if (target.file && mockOf) {
                const mocked = resolveSpecifier(rel, mockOf).file ?? mockOf;
                if (!entry.mocks.has(mocked)) entry.mocks.set(mocked, new Set());
                entry.mocks.get(mocked).add(target.file);
            } else if (target.file) (lazy ? entry.lazy : entry.files).add(target.file);
            else if (target.workspace) entry.workspaces.add(target.workspace);
            else if (target.unresolved) {
                // A module that is not there (a mock of a moved file): the test is
                // affected when something appears under that name.
                unresolvedImports.push({ from: rel, specifier: target.unresolved });
                if (target.missing) entry.reads.push({ pattern: `${target.missing}\0`, kind: "content" });
            }
        }
        return entry;
    };

    /**
     * Everything a set of entry files reaches. With `eagerOnly`, only what loads
     * with them (the setup files): what they load lazily is returned apart, by
     * the module whose use loads it.
     */
    const closure = (entries, { eagerOnly = false } = {}) => {
        const lazyGroups = [];
        const files = new Set();
        const reads = [];
        const workspaceNames = new Set();
        let unresolvedSink = false;
        let unreadable = false;
        const stack = [...entries];
        while (stack.length) {
            const rel = stack.pop();
            if (files.has(rel)) continue;
            files.add(rel);
            const entry = node(rel);
            for (const file of entry.files) stack.push(file);
            if (eagerOnly) {
                if (entry.lazy.size) lazyGroups.push({ owner: rel, targets: [...entry.lazy] });
                for (const [mocked, targets] of entry.mocks) lazyGroups.push({ owner: mocked, targets: [...targets] });
            } else {
                for (const file of entry.lazy) stack.push(file);
                for (const targets of entry.mocks.values()) for (const file of targets) stack.push(file);
            }
            reads.push(...entry.reads);
            if (entry.unresolvedSink) unresolvedSink = true;
            if (entry.unreadable) unreadable = true;
            for (const name of entry.workspaces) workspaceNames.add(name);
        }
        const workspaceDirs = new Set();
        for (const name of workspaceNames) for (const dir of workspaceClosure(name)) workspaceDirs.add(`${dir}/`);
        return { files, reads: compileReads(reads), workspaceDirs, unresolved: unreadable || unresolvedSink, lazyGroups };
    };

    // What the vitest config loads before every test: its setupFiles and globalSetup.
    const config = `${WEB}/vitest.config.ts`;
    const setupEntries = [config];
    if (fileSet.has(config)) {
        for (const match of fs.readFileSync(path.join(root, config), "utf8").matchAll(/["'](\.\/[^"']+)["']/g)) {
            const file = resolveFile(path.posix.join(WEB, match[1]));
            if (file) setupEntries.push(file);
        }
    }
    const global = closure(setupEntries.filter((file) => fileSet.has(file)), { eagerOnly: true });
    for (const file of GLOBAL_FILES) global.files.add(file);
    // A module the setup loads lazily is loaded for a test that uses the module
    // owning that import (or the mocked module a factory stands for): it counts
    // for those tests, not for every test. The app host hands its services to the
    // apps through @polaris/app-host, so its owner is also every test that
    // reaches that package.
    const lazyGroups = global.lazyGroups.map(({ owner, targets }) => ({
        owners: [owner, ...(LAZY_PROVIDERS[owner] ?? [])],
        reach: closure(targets.filter((target) => !global.files.has(target)))
    }));
    global.reads.push(...compileReads(GLOBAL_PREFIXES.map((prefix) => ({ pattern: `${prefix}\0`, kind: "content" }))));

    const perTest = new Map();
    const unresolvedTests = [];
    for (const test of tests) {
        const result = closure([test]);
        if (result.unresolved) unresolvedTests.push(test);
        perTest.set(test, result);
    }
    for (const test of tests) {
        const result = perTest.get(test);
        result.lazy = lazyGroups.filter(({ owners }) => owners.some((owner) => owner.endsWith("/") ? [...result.workspaceDirs].includes(owner) : result.files.has(owner))).map(({ reach }) => reach);
    }
    return { tests, perTest, global, unresolvedTests, unresolvedImports, workspaces, nodes, fileSet, dirSet };
}

/** A setup module whose lazy services reach tests through a package, not an import. */
const LAZY_PROVIDERS = { [`${WEB}/src/lib/app-host/server.ts`]: ["dashboard/packages/app-host/"] };
const VI_MODULE_CALLS = new Set(["mock", "doMock", "importActual", "importMock", "unmock", "doUnmock"]);
const LIST_SINKS = new Set(["readdir", "readdirSync", "opendir", "opendirSync", "existsSync", "exists", "glob", "globSync"]);

/** Turn `\0` patterns into matchers once. */
function compileReads(reads) {
    const seen = new Set();
    const out = [];
    for (const read of reads) {
        const key = `${read.kind}:${read.pattern}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const parts = read.pattern.split("\0");
        const regex = parts.length > 1 ? new RegExp(`^${parts.map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`) : null;
        out.push({ ...read, test: regex ? (file) => regex.test(file) : (file) => file === read.pattern });
    }
    return out;
}

/**
 * Does a change to `file` reach a closure? A folder's listing changes only when
 * something under it is added or removed. Through a workspace package a file
 * counts only when the package ships it: its own tests and Markdown never reach
 * the code that imports it.
 */
function reaches(result, file, addedOrRemoved, listingChanges) {
    if (result.files.has(file)) return true;
    for (const read of result.reads) {
        if (read.kind === "list") {
            if (addedOrRemoved(file) && read.test(file) && listingChanges(read.pattern, file)) return true;
        } else if (read.test(file)) return true;
    }
    for (const reach of result.lazy ?? []) if (reaches(reach, file, addedOrRemoved, listingChanges)) return true;
    for (const dir of result.workspaceDirs) {
        if (!file.startsWith(dir)) continue;
        const inside = file.slice(dir.length);
        if (!/(^|\/)(test|tests|__tests__)\//.test(inside) && !TEST_FILE.test(inside) && !/\.md$/.test(inside)) return true;
    }
    return false;
}

/**
 * The tests a change selects.
 * @param {ReturnType<typeof buildIndex>} index
 * @param {string[]} changed paths relative to the repository
 * @param {{ lockReaches?: boolean, addedOrRemoved?: string[], versionOnly?: string[] }} [options]
 *   addedOrRemoved defaults to every changed path (the conservative answer);
 *   versionOnly is the package.json files whose only change is `version`
 * @returns {{ mode: "full" | "selected" | "none", reason: string, tests: string[], unresolved: string[] }}
 */
export function select(index, changed, { lockReaches = false, addedOrRemoved, versionOnly = [] } = {}) {
    const all = index.tests;
    const full = (reason) => ({ mode: "full", reason, tests: all, unresolved: index.unresolvedTests });
    if (lockReaches) return full("the lockfile changes an installed dependency");
    const structural = addedOrRemoved ? new Set(addedOrRemoved) : null;
    const isStructural = (file) => !structural || structural.has(file);
    /**
     * Does adding or removing `file` change the listing of the folder a `list`
     * read names? Only when it adds or removes an entry of that folder: the file
     * itself, or a folder it was the first (or last) thing in.
     */
    const listingChanges = (pattern, file) => {
        if (!structural || !index.fileSet) return true;
        const parts = pattern.split("\0");
        if (parts.length !== 2 || !parts[0].endsWith("/") || parts[1]) return true;
        const rest = file.slice(parts[0].length);
        const cut = rest.indexOf("/");
        if (cut < 0) return true;
        const child = parts[0] + rest.slice(0, cut);
        if (!index.dirSet.has(child)) return true; // Gone, so its entry went with it.
        // Still there: it changed the listing only if nothing in it is older than this change.
        if (!seenChildren.has(child)) {
            let fresh = true;
            for (const each of index.fileSet) if (each.startsWith(`${child}/`) && !structural.has(each)) { fresh = false; break; }
            seenChildren.set(child, fresh);
        }
        return seenChildren.get(child);
    };
    const seenChildren = new Map();
    for (const file of changed) {
        // The lockfile is judged by what it installs (lockReaches), not by its bytes.
        if (file === "dashboard/package-lock.json") continue;
        // The setup reads each app's `polaris` manifest, never its version.
        if (versionOnly.includes(file)) continue;
        if (reaches(index.global, file, isStructural, listingChanges)) return full(`${file} is loaded by every test`);
    }
    const chosen = new Set(index.unresolvedTests);
    for (const test of all) {
        if (chosen.has(test)) continue;
        const result = index.perTest.get(test);
        if (changed.some((file) => file === test || reaches(result, file, isStructural, listingChanges))) chosen.add(test);
    }
    // A snapshot file is read by the runner for its test, never by an import.
    for (const file of changed) {
        const snapshot = /^(.*\/)__snapshots__\/([^/]+)\.snap$/.exec(file);
        if (snapshot && index.perTest.has(snapshot[1] + snapshot[2])) chosen.add(snapshot[1] + snapshot[2]);
    }
    const tests = all.filter((test) => chosen.has(test));
    return {
        mode: tests.length ? "selected" : "none",
        reason: `${tests.length} of ${all.length} test files reach the change`,
        tests,
        unresolved: index.unresolvedTests
    };
}

function git(root, args) {
    return child.execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 1 << 28 });
}

/** Changed paths between two commits, and which of them were added or removed. */
export function changedFiles(root, base, head) {
    const parts = git(root, ["diff", "--name-status", "--no-renames", "-z", base, head]).split("\0").filter(Boolean);
    const changed = [];
    const addedOrRemoved = [];
    for (let at = 0; at + 1 < parts.length; at += 2) {
        changed.push(parts[at + 1]);
        if (parts[at] === "A" || parts[at] === "D") addedOrRemoved.push(parts[at + 1]);
    }
    return { changed, addedOrRemoved };
}

/** Is `version` the only field of a package.json that differs between the two commits? */
export function onlyVersionChanged(root, base, head, file) {
    try {
        const read = (rev) => JSON.parse(git(root, ["show", `${rev}:${file}`]));
        const { version: before, ...restBefore } = read(base);
        const { version: after, ...restAfter } = read(head);
        return JSON.stringify(restBefore) === JSON.stringify(restAfter);
    } catch {
        return false;
    }
}

/** Test files each shard job takes on; the setup is about two minutes a job. */
const FILES_PER_SHARD = 400;
const MAX_SHARDS = 8;
/** Past this share of the suite, a list buys nothing over the whole suite. */
const FULL_SHARE = 0.7;
/** The tests the MLS job runs (dashboard-ci.yml's web-mls-native). */
const MLS_TESTS = /^test\/chat\/e2ee\/|^test\/design\/list-table-layout\.test\.tsx$/;

/**
 * What the script tests read: dashboard/scripts/test (`npm run test:scripts`)
 * reads the workflows, the composite actions and dependabot.yml as text, and the
 * .github/scripts tests test those scripts. A change to any of them runs both
 * (BUG-0277: a change to a release workflow alone skipped them, and main went red).
 */
const SCRIPT_TEST_INPUTS = /^(\.github\/(workflows|scripts|actions)\/|\.github\/dependabot\.yml$|dashboard\/scripts\/)/;
/**
 * The .github files Dashboard CI's own jobs run or read: a change to one of these
 * is a change to how every job runs, so it never counts as "only CI files".
 */
const DASHBOARD_CI_INPUTS = /^\.github\/(workflows\/(dashboard-ci|chat-e2ee-e2e)\.yml$|actions\/|scripts\/(ci-workspaces|npm-lock-reaches|affected-tests|ci-tree-pass)\.mjs$)/;

/**
 * Which jobs a change needs beyond the web selection.
 *   ci_only: every changed path is under .github/ and none is something Dashboard
 *            CI's jobs run, so typecheck, lint, the packages' tests, the
 *            standalone apps and the build have nothing to check.
 *   scripts: the script tests' inputs changed.
 * Unknown changes (`changed` null) answer the conservative way: not CI only, scripts reached.
 * @param {string[] | null} changed
 */
export function scopes(changed) {
    if (!changed) return { ci_only: false, scripts: true };
    return {
        ci_only: changed.length > 0 && changed.every((file) => file.startsWith(".github/") && !DASHBOARD_CI_INPUTS.test(file)),
        scripts: changed.some((file) => SCRIPT_TEST_INPUTS.test(file))
    };
}

/** The apps Dashboard CI's `apps` job checks, by workspace name (STANDALONE_APPS in dashboard-ci.yml). */
export const STANDALONE_APPS = ["@polaris/extension", "@polaris/companion", "@polaris/streamdeck", "@polaris/site"];

/** Files at the dashboard's root every workspace's install, typecheck or lint reads. */
const DASHBOARD_ROOT_INPUTS = /^dashboard\/(package\.json|\.npmrc|tsconfig[^/]*\.json|eslint[^/]*|\.prettierrc[^/]*|prettier[^/]*|patches\/.*)$/;

/**
 * The workspace folders the standalone apps reach: their own, and every @polaris/*
 * workspace they depend on, transitively.
 * @param {Map<string, { dir: string, deps: string[] }>} workspaces by package name
 * @returns {string[]}
 */
export function standaloneDirs(workspaces) {
    const seen = new Set();
    const queue = STANDALONE_APPS.filter((name) => workspaces.has(name));
    while (queue.length) {
        const name = queue.shift();
        if (seen.has(name)) continue;
        seen.add(name);
        for (const dep of workspaces.get(name).deps) if (workspaces.has(dep)) queue.push(dep);
    }
    return [...seen].map((name) => workspaces.get(name).dir).sort();
}

/**
 * Whether a change reaches the standalone apps, so their job has something to check
 * (BUG-0384: it ran on every push and pull request that touched the dashboard).
 *   changed     the changed paths, or null when they cannot be read (answers true)
 *   dirs        standaloneDirs()
 *   lockReaches whether the lockfile change alters what those workspaces install
 * @param {string[] | null} changed
 * @param {string[]} dirs
 * @param {() => boolean} lockReaches
 */
export function reachesStandalone(changed, dirs, lockReaches) {
    if (!changed) return true;
    return changed.some((file) => {
        if (dirs.some((dir) => file.startsWith(`${dir}/`))) return true;
        if (DASHBOARD_ROOT_INPUTS.test(file) || DASHBOARD_CI_INPUTS.test(file)) return true;
        if (file === "dashboard/package-lock.json") return lockReaches();
        return false;
    });
}

/** Every dashboard workspace on disk, by package name, with its @polaris/* dependencies. */
function readWorkspaces(root) {
    const workspaces = new Map();
    for (const group of ["apps", "packages", "services"]) {
        const base = path.join(root, "dashboard", group);
        if (!fs.existsSync(base)) continue;
        for (const name of fs.readdirSync(base)) {
            const file = path.join(base, name, "package.json");
            if (!fs.existsSync(file)) continue;
            const manifest = JSON.parse(fs.readFileSync(file, "utf8"));
            const deps = Object.keys({ ...manifest.dependencies, ...manifest.devDependencies, ...manifest.peerDependencies, ...manifest.optionalDependencies });
            workspaces.set(manifest.name, { dir: `dashboard/${group}/${name}`, deps: deps.filter((dep) => dep.startsWith("@polaris/")) });
        }
    }
    return workspaces;
}

/**
 * How the web suite is laid out for a selection: GitHub output lines.
 * @param {{ mode: string, reason: string, tests: string[], total: number }} selection
 */
export function plan(selection) {
    let { mode, tests } = selection;
    let reason = selection.reason;
    if (mode === "selected" && selection.total && tests.length >= selection.total * FULL_SHARE) {
        mode = "full";
        reason = `${reason}, so the whole suite runs`;
    }
    const count = mode === "full" ? selection.total || Infinity : tests.length;
    const total = mode === "none" ? 0 : mode === "full" ? MAX_SHARDS : Math.min(MAX_SHARDS, Math.max(1, Math.ceil(count / FILES_PER_SHARD)));
    const mls = mode === "full" || tests.some((test) => MLS_TESTS.test(test));
    return {
        mode,
        reason,
        // Never empty: a matrix of nothing is an error even on a job that is skipped.
        shards: JSON.stringify(Array.from({ length: Math.max(total, 1) }, (_, at) => at + 1)),
        shard_total: String(total),
        mls: String(mls)
    };
}

function main() {
    const [command, base, head = "HEAD"] = process.argv.slice(2);
    const root = git(process.cwd(), ["rev-parse", "--show-toplevel"]).trim();
    if (command === "plan") {
        const selection = JSON.parse(fs.readFileSync(base, "utf8"));
        const lines = Object.entries(plan(selection)).map(([key, value]) => `${key}=${String(value).replace(/\n/g, " ")}`);
        process.stdout.write(`${lines.join("\n")}\n`);
        return;
    }
    if (command === "scopes") {
        let changed = null;
        try {
            if (base) changed = changedFiles(root, base, head).changed;
        } catch {}
        let standalone = true;
        try {
            const dirs = standaloneDirs(readWorkspaces(root));
            const lockReaches = () => {
                const script = path.join(path.dirname(fileURLToPath(import.meta.url)), "npm-lock-reaches.mjs");
                const workspaces = ["", ...dirs.map((dir) => dir.replace(/^dashboard\//, ""))];
                return child.execFileSync(process.execPath, [script, base, head, ...workspaces], { cwd: root, encoding: "utf8" }).trim() !== "false";
            };
            standalone = dirs.length === 0 || reachesStandalone(changed, dirs, lockReaches);
        } catch {}
        const answer = { ...scopes(changed), standalone };
        process.stdout.write(Object.entries(answer).map(([key, value]) => `${key}=${value}\n`).join(""));
        return;
    }
    if (command === "map") {
        const index = buildIndex(root);
        const reads = {};
        for (const test of index.tests) {
            const own = index.perTest.get(test).reads.map((read) => `${read.kind === "list" ? "list " : ""}${read.pattern.replace(/\0/g, "*")}`);
            if (own.length) reads[test] = own.sort();
        }
        const summary = {
            tests: index.tests.length,
            unresolved: index.unresolvedTests,
            unresolvedImports: index.unresolvedImports,
            global: { files: index.global.files.size, reads: index.global.reads.map((read) => read.pattern.replace(/\0/g, "*")), workspaces: [...index.global.workspaceDirs] },
            reads
        };
        process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
        return;
    }
    if (command !== "select" || !base) {
        process.stderr.write("usage: affected-tests.mjs select <base> [head] | plan <selection.json> | map\n");
        process.exit(2);
    }
    let result;
    try {
        const { changed, addedOrRemoved } = changedFiles(root, base, head);
        let lockReaches = false;
        if (changed.includes("dashboard/package-lock.json")) {
            const script = path.join(path.dirname(fileURLToPath(import.meta.url)), "npm-lock-reaches.mjs");
            lockReaches = child.execFileSync(process.execPath, [script, base, head], { cwd: root, encoding: "utf8" }).trim() !== "false";
        }
        const versionOnly = changed.filter((file) => file.endsWith("/package.json") && onlyVersionChanged(root, base, head, file));
        const index = buildIndex(root);
        result = { ...select(index, changed, { lockReaches, addedOrRemoved, versionOnly }), changed: changed.length, total: index.tests.length };
    } catch (error) {
        result = { mode: "full", reason: `the selection could not be made: ${String(error.message).split("\n")[0]}`, tests: [], unresolved: [], changed: 0, total: 0 };
    }
    // Paths relative to the web app, which is where vitest runs.
    result.tests = result.tests.map((test) => test.slice(WEB.length + 1));
    result.unresolved = result.unresolved.map((test) => test.slice(WEB.length + 1));
    process.stdout.write(`${JSON.stringify(result)}\n`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
