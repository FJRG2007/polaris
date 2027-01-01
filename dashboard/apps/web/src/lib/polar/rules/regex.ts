/**
 * A regular expression engine that cannot backtrack.
 *
 * Rule patterns are typed by people and run against whatever is sent to a
 * model, so the native engine would let one pattern hang the server. This one
 * walks every path at once (a Thompson NFA), so its time grows with the text
 * length and nothing else. It also answers what a stream needs and the native
 * engine cannot: where the earliest match that is still possible begins.
 *
 * Supported: literals, classes, ".", "^", "$", "\b", "\d \w \s" and their
 * opposites, groups, "|", "*", "+", "?" and "{m,n}". Backreferences and
 * lookarounds are refused.
 */

type Test = (code: number) => boolean;
type Assertion = "start" | "end" | "word" | "notword";
type Node =
    | { kind: "char"; test: Test }
    | { kind: "assert"; type: Assertion }
    | { kind: "seq"; items: Node[] }
    | { kind: "alt"; items: Node[] }
    | { kind: "repeat"; item: Node; min: number; max: number };

type Inst =
    | { op: "char"; test: Test }
    | { op: "assert"; type: Assertion }
    | { op: "split"; a: number; b: number }
    | { op: "jump"; to: number }
    | { op: "match" };

export class PatternError extends Error {}

const PATTERN_MOST = 500;
const PROGRAM_MOST = 4000;
const REPEAT_MOST = 500;
/** Work the searches sharing a budget may do before they give up. */
const STEPS_MOST = 40_000_000;
/** How long searches may run before anything else gets a turn. */
const TURN_MS = 10;

/** The search ran past its budget: the caller treats the text as matching. */
export class PatternBudgetError extends Error {}

/** What every search of one request spends from, whatever the number of
 *  patterns and texts. */
export class StepBudget {
    private since = performance.now();

    constructor(public left = STEPS_MOST) {}

    /** Lets the rest of the server run between two texts. */
    async breathe(): Promise<void> {
        if (performance.now() - this.since < TURN_MS) return;
        await new Promise<void>((resolve) => setImmediate(resolve));
        this.since = performance.now();
    }
}

const isDigit: Test = (c) => c >= 48 && c <= 57;
const isWord: Test = (c) => isDigit(c) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95;
const isSpace: Test = (c) => /\s/.test(String.fromCharCode(c));
const not =
    (test: Test): Test =>
    (c) =>
        !test(c);
const CLASSES: Record<string, Test> = {
    d: isDigit,
    D: not(isDigit),
    w: isWord,
    W: not(isWord),
    s: isSpace,
    S: not(isSpace)
};
const ESCAPES: Record<string, string> = { n: "\n", r: "\r", t: "\t", f: "\f", v: "\v", "0": "\0" };

function literal(ch: string, ignoreCase: boolean): Test {
    const code = ch.charCodeAt(0);
    if (!ignoreCase) return (c) => c === code;
    const lower = ch.toLowerCase().charCodeAt(0);
    const upper = ch.toUpperCase().charCodeAt(0);
    return (c) => c === code || c === lower || c === upper;
}

function parse(source: string, ignoreCase: boolean): Node {
    let at = 0;
    let depth = 0;
    const fail = (why: string): never => {
        throw new PatternError(why);
    };
    const hex = (length: number): string => {
        const digits = source.slice(at, at + length);
        if (!new RegExp(`^[0-9a-fA-F]{${length}}$`).test(digits)) fail("bad escape");
        at += length;
        return String.fromCharCode(parseInt(digits, 16));
    };
    /** The character or class after a backslash. */
    const escaped = (): string | Test => {
        const ch = source[at++];
        if (ch === undefined) return fail("trailing backslash");
        if (CLASSES[ch]) return CLASSES[ch];
        if (ch === "x") return hex(2);
        if (ch === "u") return hex(4);
        if (ESCAPES[ch] !== undefined) return ESCAPES[ch];
        if (/[1-9k]/.test(ch)) return fail("backreferences are not supported");
        if (/[a-zA-Z]/.test(ch)) return fail(`unsupported escape \\${ch}`);
        return ch;
    };
    const set = (): Test => {
        const negated = source[at] === "^";
        if (negated) at++;
        const tests: Test[] = [];
        let first = true;
        while (at < source.length && (source[at] !== "]" || first)) {
            first = false;
            const ch = source[at++]!;
            const item = ch === "\\" ? (source[at] === "b" ? (at++, "\b") : escaped()) : ch;
            if (typeof item !== "string") {
                tests.push(item);
                continue;
            }
            if (source[at] === "-" && source[at + 1] !== undefined && source[at + 1] !== "]") {
                at++;
                const next = source[at++]!;
                const to = next === "\\" ? escaped() : next;
                if (typeof to !== "string") return fail("bad range");
                const low = item.charCodeAt(0);
                const high = to.charCodeAt(0);
                if (high < low) return fail("bad range");
                const inside: Test = (c) => c >= low && c <= high;
                tests.push(
                    ignoreCase
                        ? (c) => {
                              const s = String.fromCharCode(c);
                              return (
                                  inside(c) ||
                                  inside(s.toLowerCase().charCodeAt(0)) ||
                                  inside(s.toUpperCase().charCodeAt(0))
                              );
                          }
                        : inside
                );
            } else tests.push(literal(item, ignoreCase));
        }
        if (source[at] !== "]") return fail("unclosed class");
        at++;
        const any: Test = (c) => tests.some((test) => test(c));
        return negated ? not(any) : any;
    };
    const alternation = (): Node => {
        const items = [sequence()];
        while (source[at] === "|") {
            at++;
            items.push(sequence());
        }
        return items.length === 1 ? items[0]! : { kind: "alt", items };
    };
    const atom = (): Node => {
        const ch = source[at++]!;
        if (ch === "(") {
            if (source[at] === "?") {
                if (source[at + 1] !== ":")
                    return fail("lookarounds and named groups are not supported");
                at += 2;
            }
            if (++depth > 20) return fail("too deeply nested");
            const inner = alternation();
            depth--;
            if (source[at++] !== ")") return fail("unclosed group");
            return inner;
        }
        if (ch === "[") return { kind: "char", test: set() };
        if (ch === ".") return { kind: "char", test: (c) => c !== 10 && c !== 13 };
        if (ch === "^") return { kind: "assert", type: "start" };
        if (ch === "$") return { kind: "assert", type: "end" };
        if (ch === "\\") {
            if (source[at] === "b" || source[at] === "B") {
                return { kind: "assert", type: source[at++] === "b" ? "word" : "notword" };
            }
            const item = escaped();
            return {
                kind: "char",
                test: typeof item === "string" ? literal(item, ignoreCase) : item
            };
        }
        if (ch === "*" || ch === "+" || ch === "?") return fail("nothing to repeat");
        return { kind: "char", test: literal(ch, ignoreCase) };
    };
    const sequence = (): Node => {
        const items: Node[] = [];
        while (at < source.length && source[at] !== "|" && source[at] !== ")") {
            let node = atom();
            for (;;) {
                const ch = source[at];
                let min = 0;
                let max = Infinity;
                if (ch === "+") min = 1;
                else if (ch === "?") max = 1;
                else if (ch === "{") {
                    const bounds = /^\{(\d+)(,(\d*))?\}/.exec(source.slice(at));
                    if (!bounds) break;
                    min = Number(bounds[1]);
                    max = bounds[2] === undefined ? min : bounds[3] ? Number(bounds[3]) : Infinity;
                    if (
                        min > REPEAT_MOST ||
                        (max !== Infinity && (max > REPEAT_MOST || max < min))
                    ) {
                        return fail("bad repeat count");
                    }
                    at += bounds[0].length - 1;
                } else if (ch !== "*") break;
                at++;
                // A lazy mark changes which match is preferred, not whether one exists.
                if (source[at] === "?") at++;
                node = { kind: "repeat", item: node, min, max };
            }
            items.push(node);
        }
        return { kind: "seq", items };
    };
    const tree = alternation();
    if (at < source.length) fail("unmatched )");
    return tree;
}

function emit(node: Node, program: Inst[]): void {
    if (program.length > PROGRAM_MOST) throw new PatternError("pattern too large");
    if (node.kind === "char") program.push({ op: "char", test: node.test });
    else if (node.kind === "assert") program.push({ op: "assert", type: node.type });
    else if (node.kind === "seq") node.items.forEach((item) => emit(item, program));
    else if (node.kind === "alt") {
        const exits: Array<{ op: "jump"; to: number }> = [];
        node.items.forEach((item, index) => {
            if (index === node.items.length - 1) return emit(item, program);
            const split = { op: "split" as const, a: program.length + 1, b: 0 };
            program.push(split);
            emit(item, program);
            const exit = { op: "jump" as const, to: 0 };
            program.push(exit);
            exits.push(exit);
            split.b = program.length;
        });
        exits.forEach((exit) => (exit.to = program.length));
    } else {
        for (let i = 0; i < node.min; i++) emit(node.item, program);
        if (node.max === Infinity) {
            const start = program.length;
            const split = { op: "split" as const, a: start + 1, b: 0 };
            program.push(split);
            emit(node.item, program);
            program.push({ op: "jump", to: start });
            split.b = program.length;
        } else {
            const splits: Array<{ op: "split"; a: number; b: number }> = [];
            for (let i = node.min; i < node.max; i++) {
                const split = { op: "split" as const, a: program.length + 1, b: 0 };
                program.push(split);
                splits.push(split);
                emit(node.item, program);
            }
            splits.forEach((split) => (split.b = program.length));
        }
    }
}

export interface Span {
    start: number;
    end: number;
}

interface Threads {
    pcs: number[];
    starts: number[];
}

export class SafeRegex {
    private readonly program: Inst[] = [];
    private readonly seen: Int32Array;
    private stamp = 0;
    private budget = new StepBudget(0);

    constructor(
        readonly source: string,
        options: { ignoreCase?: boolean } = {}
    ) {
        if (source.length > PATTERN_MOST) throw new PatternError("pattern too long");
        emit(parse(source, options.ignoreCase ?? false), this.program);
        this.program.push({ op: "match" });
        this.seen = new Int32Array(this.program.length);
    }

    /** Follows every step that reads nothing from `pc`. `open` collects the
     *  start of a thread waiting on what comes after the text. */
    private add(
        list: Threads,
        pc: number,
        start: number,
        text: string,
        at: number,
        open?: number[]
    ): void {
        const stack = [pc];
        while (stack.length) {
            const here = stack.pop()!;
            if (this.seen[here] === this.stamp) continue;
            this.seen[here] = this.stamp;
            this.budget.left--;
            const inst = this.program[here]!;
            if (inst.op === "jump") stack.push(inst.to);
            else if (inst.op === "split") stack.push(inst.b, inst.a);
            else if (inst.op === "assert") {
                if (open && at === text.length && inst.type !== "start") open.push(start);
                const before = at > 0 && isWord(text.charCodeAt(at - 1));
                const after = at < text.length && isWord(text.charCodeAt(at));
                const passes =
                    inst.type === "start"
                        ? at === 0 || text.charCodeAt(at - 1) === 10
                        : inst.type === "end"
                          ? at === text.length || text.charCodeAt(at) === 10
                          : inst.type === "word"
                            ? before !== after
                            : before === after;
                if (passes) stack.push(here + 1);
            } else {
                list.pcs.push(here);
                list.starts.push(start);
            }
        }
    }

    /** The leftmost, longest, non-empty match starting from `from` to `last`. */
    private search(text: string, from: number, last = text.length): Span | null {
        let best: Span | null = null;
        let current: Threads = { pcs: [], starts: [] };
        this.stamp++;
        for (let at = from; at <= text.length; at++) {
            if (!best && at <= last) this.add(current, 0, at, text, at);
            const next: Threads = { pcs: [], starts: [] };
            this.stamp++;
            const code = at < text.length ? text.charCodeAt(at) : -1;
            for (let i = 0; i < current.pcs.length; i++) {
                const start = current.starts[i]!;
                if (best && start > best.start) continue;
                const inst = this.program[current.pcs[i]!]!;
                if (inst.op === "match") {
                    if (
                        at > start &&
                        (!best || start < best.start || (start === best.start && at > best.end))
                    ) {
                        best = { start, end: at };
                    }
                } else if (inst.op === "char" && code >= 0 && inst.test(code)) {
                    this.add(next, current.pcs[i]! + 1, start, text, at + 1);
                }
            }
            if (this.budget.left < 0) throw new PatternBudgetError("pattern ran too long");
            current = next;
            if ((best || at >= last) && current.pcs.length === 0) break;
        }
        return best;
    }

    /** Every match, left to right and not overlapping. */
    matches(text: string, budget = new StepBudget(), most = 1000): Span[] {
        this.budget = budget;
        const found: Span[] = [];
        for (let from = 0; from < text.length && found.length < most;) {
            const span = this.search(text, from);
            if (!span) break;
            found.push(span);
            from = span.end;
        }
        return found;
    }

    /** How far the longest match starting at the text's first character goes;
     *  0 when none does. */
    matchLength(text: string, budget = new StepBudget()): number {
        this.budget = budget;
        const first = this.search(text, 0, 0);
        return first ? first.end : 0;
    }

    /**
     * Where the earliest match that more text could still complete or lengthen
     * begins; `text.length` when nothing is pending.
     */
    pendingFrom(text: string, budget = new StepBudget()): number {
        this.budget = budget;
        const open: number[] = [];
        let current: Threads = { pcs: [], starts: [] };
        this.stamp++;
        for (let at = 0; at < text.length; at++) {
            // Older starts were added first, so they keep a shared state.
            this.add(current, 0, at, text, at, open);
            const next: Threads = { pcs: [], starts: [] };
            this.stamp++;
            const code = text.charCodeAt(at);
            for (let i = 0; i < current.pcs.length; i++) {
                const inst = this.program[current.pcs[i]!]!;
                if (inst.op === "char" && inst.test(code)) {
                    this.add(next, current.pcs[i]! + 1, current.starts[i]!, text, at + 1, open);
                }
            }
            // Too costly to tell: everything is held.
            if (this.budget.left < 0) return 0;
            current = next;
        }
        let from = text.length;
        for (let i = 0; i < current.pcs.length; i++) {
            if (this.program[current.pcs[i]!]!.op === "char")
                from = Math.min(from, current.starts[i]!);
        }
        for (const start of open) from = Math.min(from, start);
        return from;
    }
}
