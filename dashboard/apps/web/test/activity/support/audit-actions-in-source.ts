/**
 * Every action key the source writes to the audit trail, read off the syntax
 * tree rather than grepped, so a key written in a new way is either found or the
 * extractor is wrong in a way a reader can see.
 *
 * What counts as a write:
 *
 *  - an `action` property of an object literal handed to a call whose callee is
 *    named after auditing (`recordAudit`, `recordDeployAudit`,
 *    `prisma.auditLog.create`, a file's own `audit()` helper) - directly or
 *    nested inside that argument, as `auditLog.create({ data: { action } })` is;
 *  - an `action` property of an object literal declared or checked as an
 *    `AuditEvent`;
 *  - a dotted string argument to a call named after auditing, which is how the
 *    per-file `audit(actorId, "x.y", ...)` helpers are called.
 *
 * A template literal becomes a pattern: each `${...}` is a `*`, so
 * `docker.container.${action}` is `docker.container.*` - unless it picks between
 * two strings, which spells both keys out. An identifier resolves
 * when it names a `const` with a string initializer in the same file.
 */

import ts from "typescript";
import { join, relative } from "node:path";
import { readdirSync, readFileSync, statSync } from "node:fs";

const AUDIT_CALLEE = /audit/i;
const ACTION_KEY = /^[a-z*][A-Za-z0-9_*-]*(\.[A-Za-z0-9_*][A-Za-z0-9_*-]*)+$/;
const SKIP_DIRS = new Set([
    "node_modules",
    "generated",
    "dist",
    ".next",
    "test",
    "tests",
    "__tests__"
]);

function walk(dir: string, out: string[]): void {
    for (const name of readdirSync(dir)) {
        if (SKIP_DIRS.has(name)) continue;
        const path = join(dir, name);
        if (statSync(path).isDirectory()) walk(path, out);
        else if (
            /\.(ts|tsx)$/.test(name) &&
            !/\.(test|spec)\.tsx?$/.test(name) &&
            !name.endsWith(".d.ts")
        )
            out.push(path);
    }
}

/** The source roots: every app's and every package's `src`. */
export function sourceFiles(dashboard: string): string[] {
    const files: string[] = [];
    for (const group of ["apps", "packages"]) {
        for (const name of readdirSync(join(dashboard, group))) {
            const src = join(dashboard, group, name, "src");
            try {
                if (statSync(src).isDirectory()) walk(src, files);
            } catch {
                // A workspace without a src folder writes nothing.
            }
        }
    }
    return files;
}

function calleeName(call: ts.CallExpression): string {
    const callee = call.expression;
    if (ts.isIdentifier(callee)) return callee.text;
    if (ts.isPropertyAccessExpression(callee)) {
        return ts.isIdentifier(callee.expression) ||
            ts.isPropertyAccessExpression(callee.expression)
            ? `${callee.expression.getText()}.${callee.name.text}`
            : callee.name.text;
    }
    return "";
}

function isAuditCall(call: ts.CallExpression): boolean {
    const name = calleeName(call);
    // `useAudit`-style hooks and `auditFacets` reads are not writes, but a key
    // they mention is still a key a reader could see, so over-matching is safe.
    return AUDIT_CALLEE.test(name);
}

function typedAsAuditEvent(node: ts.ObjectLiteralExpression): boolean {
    const parent = node.parent;
    if (ts.isVariableDeclaration(parent) && parent.type)
        return /AuditEvent/.test(parent.type.getText());
    if (ts.isSatisfiesExpression(parent) || ts.isAsExpression(parent))
        return /AuditEvent/.test(parent.type.getText());
    return false;
}

interface Scope {
    readonly consts: Map<string, ts.Expression[]>;
    readonly functions: Map<string, ts.SignatureDeclaration[]>;
}

/** What a function can return, as expressions: each `return` of its own body, or
 *  an arrow's expression body. Returns of nested functions are theirs, not its. */
function returnsOf(fn: ts.SignatureDeclaration): ts.Expression[] {
    const body = (fn as ts.FunctionLikeDeclaration).body;
    if (!body) return [];
    if (!ts.isBlock(body)) return [body];
    const out: ts.Expression[] = [];
    const visit = (node: ts.Node): void => {
        if (ts.isFunctionLike(node)) return;
        if (ts.isReturnStatement(node) && node.expression) out.push(node.expression);
        ts.forEachChild(node, visit);
    };
    ts.forEachChild(body, visit);
    return out;
}

/** What one `${...}` of a template stands for: both words of a conditional
 *  between two strings, which is how an outcome is usually spelled into a key,
 *  and a `*` for anything else. */
function spanValues(node: ts.Expression): string[] {
    while (ts.isParenthesizedExpression(node)) node = node.expression;
    if (ts.isConditionalExpression(node)) {
        const branches = [node.whenTrue, node.whenFalse];
        if (
            branches.every(
                (branch) => ts.isStringLiteral(branch) || ts.isNoSubstitutionTemplateLiteral(branch)
            )
        ) {
            return branches.map((branch) => (branch as ts.StringLiteral).text);
        }
    }
    return ["*"];
}

/**
 * Every key or pattern an expression can evaluate to: a string, a template, both
 * branches of a conditional, a same-file const, or what a same-file function
 * returns - which is how a route that picks between `drive.view` and
 * `drive.download` is usually written.
 */
function keysOf(node: ts.Expression, scope: Scope, depth = 0): string[] {
    if (depth > 4) return [];
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return [node.text];
    if (ts.isTemplateExpression(node)) {
        return node.templateSpans.reduce(
            (heads, span) =>
                spanValues(span.expression).flatMap((value) =>
                    heads.map((head) => head + value + span.literal.text)
                ),
            [node.head.text]
        );
    }
    if (
        ts.isParenthesizedExpression(node) ||
        ts.isAsExpression(node) ||
        ts.isSatisfiesExpression(node)
    ) {
        return keysOf(node.expression, scope, depth);
    }
    if (ts.isConditionalExpression(node)) {
        return [...keysOf(node.whenTrue, scope, depth), ...keysOf(node.whenFalse, scope, depth)];
    }
    if (
        ts.isBinaryExpression(node) &&
        node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken
    ) {
        return [...keysOf(node.left, scope, depth), ...keysOf(node.right, scope, depth)];
    }
    if (ts.isIdentifier(node)) {
        return (scope.consts.get(node.text) ?? []).flatMap((value) =>
            keysOf(value, scope, depth + 1)
        );
    }
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
        return (scope.functions.get(node.expression.text) ?? [])
            .flatMap(returnsOf)
            .flatMap((value) => keysOf(value, scope, depth + 1));
    }
    if (ts.isAwaitExpression(node)) return keysOf(node.expression, scope, depth);
    return [];
}

export interface FoundAction {
    readonly key: string;
    readonly file: string;
}

export function auditActionsIn(file: string, text: string): string[] {
    const source = ts.createSourceFile(
        file,
        text,
        ts.ScriptTarget.Latest,
        true,
        file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS
    );
    const scope: Scope = { consts: new Map(), functions: new Map() };
    const found = new Set<string>();
    const add = <T>(map: Map<string, T[]>, name: string, value: T): void => {
        map.set(name, [...(map.get(name) ?? []), value]);
    };

    const collect = (node: ts.Node): void => {
        if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
            const list = node.parent;
            if (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer)) {
                add(scope.functions, node.name.text, node.initializer);
            } else if (ts.isVariableDeclarationList(list) && list.flags & ts.NodeFlags.Const) {
                add(scope.consts, node.name.text, node.initializer);
            }
        }
        if (ts.isFunctionDeclaration(node) && node.name) add(scope.functions, node.name.text, node);
        ts.forEachChild(node, collect);
    };
    collect(source);

    const take = (keys: string[]): void => {
        for (const key of keys) if (ACTION_KEY.test(key)) found.add(key);
    };

    const actionProperties = (node: ts.Node): void => {
        if (ts.isPropertyAssignment(node) && node.name.getText() === "action")
            take(keysOf(node.initializer, scope));
        if (ts.isShorthandPropertyAssignment(node) && node.name.text === "action") {
            take(keysOf(node.name, scope));
        }
        ts.forEachChild(node, actionProperties);
    };

    const visit = (node: ts.Node): void => {
        if (ts.isCallExpression(node) && isAuditCall(node)) {
            for (const arg of node.arguments) {
                if (ts.isObjectLiteralExpression(arg)) actionProperties(arg);
                else take(keysOf(arg, scope));
            }
        }
        if (ts.isObjectLiteralExpression(node) && typedAsAuditEvent(node)) actionProperties(node);
        ts.forEachChild(node, visit);
    };
    visit(source);
    return [...found];
}

/** Every key written anywhere under the dashboard, with the first file that writes it. */
export function auditActionsInSource(dashboard: string): FoundAction[] {
    const byKey = new Map<string, string>();
    for (const file of sourceFiles(dashboard)) {
        const text = readFileSync(file, "utf8");
        if (!AUDIT_CALLEE.test(text)) continue;
        for (const key of auditActionsIn(file, text)) {
            if (!byKey.has(key)) byKey.set(key, relative(dashboard, file).replaceAll("\\", "/"));
        }
    }
    return [...byKey]
        .map(([key, file]) => ({ key, file }))
        .sort((a, b) => a.key.localeCompare(b.key));
}
