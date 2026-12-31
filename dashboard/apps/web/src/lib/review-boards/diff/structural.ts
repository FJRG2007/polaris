/**
 * A structural diff: two files are read as trees of tokens grouped by their
 * brackets, and the trees are compared. Whitespace and reflowing are not
 * changes, a moved closing brace is matched with its own opening one, and the
 * words that changed are marked inside their lines.
 *
 * The idea is difftastic's (and so diffr's): compare syntax rather than lines.
 * The trees here come from a language-neutral tokenizer rather than from a
 * grammar per language.
 */

export interface Token {
    readonly text: string;
    /** 1-based line the token starts on. */
    readonly line: number;
    readonly column: number;
}

interface Node {
    /** The token, or the opening bracket of a group. */
    readonly token: Token;
    readonly close?: Token;
    readonly children?: Node[];
    /** Equal for equal subtrees. */
    readonly key: string;
}

export interface Span {
    readonly start: number;
    readonly end: number;
}

export interface DiffRow {
    readonly kind: "same" | "changed" | "removed" | "added";
    readonly base?: number;
    readonly head?: number;
    /** Changed columns of each side's line. */
    readonly baseSpans?: readonly Span[];
    readonly headSpans?: readonly Span[];
}

const HASH_COMMENT = /\.(py|rb|sh|bash|zsh|yml|yaml|toml|pl|r|tf|ex|exs|ps1)$|(^|\/)(Dockerfile|Makefile)$/i;
/** Indentation is meaning there, so a line's indent is a token of its own. */
const INDENTED = /\.(py|yml|yaml|haml|pug|coffee|nim|fs)$/i;

export function tokenize(source: string, path: string): Token[] {
    const comments = ["\\/\\*[\\s\\S]*?\\*\\/", HASH_COMMENT.test(path) ? "#[^\\n]*" : "\\/\\/[^\\n]*"];
    const pattern = new RegExp(
        [
            ...comments,
            '"""[\\s\\S]*?"""',
            "`(?:\\\\[\\s\\S]|[^`\\\\])*`",
            '"(?:\\\\.|[^"\\\\\\n])*"',
            "'(?:\\\\.|[^'\\\\\\n])*'",
            "[\\p{L}\\p{N}_$]+",
            "===|!==|=>|->|::|\\?\\?|\\?\\.|&&|\\|\\||==|!=|<=|>=|\\+=|-=|\\*=|\\/=|\\+\\+|--|\\.\\.\\.",
            "\\n",
            "[^\\s]"
        ].join("|"),
        "gu"
    );
    const indented = INDENTED.test(path);
    const tokens: Token[] = [];
    let line = 1;
    let lineStart = 0;
    let fresh = true;
    for (const match of source.matchAll(pattern)) {
        const text = match[0];
        const at = match.index;
        if (text === "\n") {
            line += 1;
            lineStart = at + 1;
            fresh = true;
            continue;
        }
        if (indented && fresh && at > lineStart)
            tokens.push({ text: source.slice(lineStart, at), line, column: 0 });
        fresh = false;
        tokens.push({ text, line, column: at - lineStart });
        for (let next = text.indexOf("\n"); next !== -1; next = text.indexOf("\n", next + 1)) {
            line += 1;
            lineStart = at + next + 1;
        }
    }
    return tokens;
}

const CLOSERS: Record<string, string> = { "(": ")", "[": "]", "{": "}" };

function tree(tokens: readonly Token[]): Node[] {
    let at = 0;
    const read = (closer: string | null): { nodes: Node[]; close?: Token } => {
        const nodes: Node[] = [];
        while (at < tokens.length) {
            const token = tokens[at++]!;
            if (closer && token.text === closer) return { nodes, close: token };
            const expected = CLOSERS[token.text];
            if (expected) {
                const inner = read(expected);
                nodes.push({
                    token,
                    close: inner.close,
                    children: inner.nodes,
                    key: `${token.text}${inner.nodes.map((node) => node.key).join("\u0001")}${expected}`
                });
            } else nodes.push({ token, key: token.text });
        }
        return { nodes };
    };
    return read(null).nodes;
}

/** The longest common run of two lists, as index pairs. Common ends are taken
 *  first; a middle too large for the table keeps only its unique anchors. */
export function commonPairs(a: readonly string[], b: readonly string[]): [number, number][] {
    let start = 0;
    while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
    let endA = a.length;
    let endB = b.length;
    while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
        endA -= 1;
        endB -= 1;
    }
    const pairs: [number, number][] = [];
    for (let i = 0; i < start; i += 1) pairs.push([i, i]);
    const rows = endA - start;
    const cols = endB - start;
    if (rows > 0 && cols > 0) {
        if (rows * cols <= 4_000_000) {
            const table = new Uint32Array((rows + 1) * (cols + 1));
            const width = cols + 1;
            for (let i = rows - 1; i >= 0; i -= 1)
                for (let j = cols - 1; j >= 0; j -= 1)
                    table[i * width + j] =
                        a[start + i] === b[start + j]
                            ? table[(i + 1) * width + j + 1]! + 1
                            : Math.max(table[(i + 1) * width + j]!, table[i * width + j + 1]!);
            for (let i = 0, j = 0; i < rows && j < cols; ) {
                if (a[start + i] === b[start + j]) pairs.push([start + i++, start + j++]);
                else if (table[(i + 1) * width + j]! >= table[i * width + j + 1]!) i += 1;
                else j += 1;
            }
        } else {
            // Patience: match the items that appear once on each side, in order.
            const once = (list: readonly string[], from: number, to: number) => {
                const seen = new Map<string, number>();
                for (let i = from; i < to; i += 1) seen.set(list[i]!, seen.has(list[i]!) ? -1 : i);
                return seen;
            };
            const inB = once(b, start, endB);
            let last = start - 1;
            for (const [value, i] of once(a, start, endA)) {
                const j = inB.get(value) ?? -1;
                if (i >= 0 && j > last) {
                    pairs.push([i, j]);
                    last = j;
                }
            }
        }
    }
    for (let i = 0; i < a.length - endA; i += 1) pairs.push([endA + i, endB + i]);
    return pairs;
}

function leaves(node: Node, into: Token[]): void {
    into.push(node.token);
    node.children?.forEach((child) => leaves(child, into));
    if (node.close) into.push(node.close);
}

function compare(a: readonly Node[], b: readonly Node[], matched: [Token, Token][]): void {
    let fromA = 0;
    let fromB = 0;
    const gap = (toA: number, toB: number) => {
        // Between two equal subtrees: groups that open the same way are the
        // same group edited, so they are compared inside.
        const left = a.slice(fromA, toA);
        const right = b.slice(fromB, toB);
        const opener = (node: Node) => (node.children ? node.token.text : `\u0000${node.key}`);
        const pairs = commonPairs(left.map(opener), right.map(opener));
        for (const [i, j] of pairs) {
            const x = left[i]!;
            const y = right[j]!;
            matched.push([x.token, y.token]);
            if (x.close && y.close) matched.push([x.close, y.close]);
            if (x.children && y.children) compare(x.children, y.children, matched);
        }
    };
    for (const [i, j] of commonPairs(
        a.map((node) => node.key),
        b.map((node) => node.key)
    )) {
        gap(i, j);
        const x: Token[] = [];
        const y: Token[] = [];
        leaves(a[i]!, x);
        leaves(b[j]!, y);
        x.forEach((token, k) => matched.push([token, y[k]!]));
        fromA = i + 1;
        fromB = j + 1;
    }
    gap(a.length, b.length);
}

export function splitLines(source: string): string[] {
    if (!source) return [];
    const lines = source.split("\n");
    if (lines[lines.length - 1] === "") lines.pop();
    return lines.map((line) => line.replace(/\r$/, ""));
}

function spansByLine(tokens: readonly Token[], matched: Set<Token>): Map<number, Span[]> {
    const lines = new Map<number, Span[]>();
    for (const token of tokens) {
        if (matched.has(token)) continue;
        token.text.split("\n").forEach((part, index) => {
            const start = index === 0 ? token.column : 0;
            const spans = lines.get(token.line + index) ?? [];
            const previous = spans[spans.length - 1];
            if (previous && start - previous.end <= 1)
                spans[spans.length - 1] = { start: previous.start, end: start + part.length };
            else spans.push({ start, end: start + part.length });
            lines.set(token.line + index, spans);
        });
    }
    return lines;
}

/** The two files side by side, one row per line. */
export function structuralDiff(base: string, head: string, path: string): DiffRow[] {
    const baseText = base.replace(/\r\n/g, "\n");
    const headText = head.replace(/\r\n/g, "\n");
    const baseTokens = tokenize(baseText, path);
    const headTokens = tokenize(headText, path);
    const matched: [Token, Token][] = [];
    compare(tree(baseTokens), tree(headTokens), matched);

    const baseLines = splitLines(baseText);
    const headLines = splitLines(headText);
    const baseSpans = spansByLine(baseTokens, new Set(matched.map((pair) => pair[0])));
    const headSpans = spansByLine(headTokens, new Set(matched.map((pair) => pair[1])));

    // Lines that hold matched tokens are paired; identical blank and untokened
    // lines are then picked up between those anchors.
    const anchors: [number, number][] = [];
    let lastBase = 0;
    let lastHead = 0;
    for (const [a, b] of matched.sort((x, y) => x[0].line - y[0].line || x[0].column - y[0].column)) {
        if (a.line > lastBase && b.line > lastHead) {
            anchors.push([a.line, b.line]);
            lastBase = a.line;
            lastHead = b.line;
        }
    }
    anchors.push([baseLines.length + 1, headLines.length + 1]);

    const rows: DiffRow[] = [];
    const emit = (line: number | undefined, other: number | undefined) => {
        const left = line === undefined ? undefined : baseSpans.get(line);
        const right = other === undefined ? undefined : headSpans.get(other);
        if (line !== undefined && other !== undefined)
            rows.push({
                kind: left || right ? "changed" : "same",
                base: line,
                head: other,
                baseSpans: left,
                headSpans: right
            });
        else if (line !== undefined)
            // A line whose every token found a partner elsewhere only moved
            // its line break: it is not removed.
            rows.push({ kind: left ? "removed" : "same", base: line, baseSpans: left });
        else rows.push({ kind: right ? "added" : "same", head: other, headSpans: right });
    };
    let base_ = 1;
    let head_ = 1;
    for (const [a, b] of anchors) {
        const left = baseLines.slice(base_ - 1, a - 1).map((line) => line.trim());
        const right = headLines.slice(head_ - 1, b - 1).map((line) => line.trim());
        let i = 0;
        let j = 0;
        for (const [x, y] of [...commonPairs(left, right), [left.length, right.length] as [number, number]]) {
            while (i < x && j < y) emit(base_ + i++, head_ + j++);
            while (i < x) emit(base_ + i++, undefined);
            while (j < y) emit(undefined, head_ + j++);
            if (x < left.length) emit(base_ + i++, head_ + j++);
        }
        if (a <= baseLines.length) emit(a, b);
        base_ = a + 1;
        head_ = b + 1;
    }
    return rows;
}
