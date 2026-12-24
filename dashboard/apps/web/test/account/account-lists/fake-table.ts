/**
 * A table held in memory that answers the parts of a Prisma `findMany` the
 * account lists use - `where` (AND, OR, NOT, equality, null, equals and
 * contains with or without case, not, in, gt/gte/lt/lte), `orderBy` on one or
 * more columns and `take` - so a test reads what a query really returns
 * rather than what it was spelled as.
 */

type Row = Record<string, unknown>;
type Where = Record<string, unknown>;

function compare(a: unknown, b: unknown): number {
    const left = a instanceof Date ? a.getTime() : a;
    const right = b instanceof Date ? b.getTime() : b;
    if (left === right) return 0;
    if (left === null || left === undefined) return -1;
    if (right === null || right === undefined) return 1;
    return (left as number | string) < (right as number | string) ? -1 : 1;
}

function same(a: unknown, b: unknown): boolean {
    return compare(a, b) === 0 && (a === null) === (b === null);
}

function fieldMatches(value: unknown, condition: unknown): boolean {
    if (condition === null) return value === null || value === undefined;
    if (condition instanceof Date || typeof condition !== "object") return same(value, condition);
    const spec = condition as Record<string, unknown>;
    for (const [op, operand] of Object.entries(spec)) {
        switch (op) {
            case "contains": {
                // SQL: a LIKE over null is null, which no row satisfies.
                if (typeof value !== "string") return false;
                const insensitive = spec.mode === "insensitive";
                const haystack = insensitive ? value.toLowerCase() : value;
                const needle = insensitive ? String(operand).toLowerCase() : String(operand);
                if (!haystack.includes(needle)) return false;
                break;
            }
            case "equals": {
                if (typeof value !== "string") return same(value, operand);
                const insensitive = spec.mode === "insensitive";
                const left = insensitive ? value.toLowerCase() : value;
                const right = insensitive ? String(operand).toLowerCase() : String(operand);
                if (left !== right) return false;
                break;
            }
            case "startsWith":
                if (typeof value !== "string" || !value.startsWith(String(operand))) return false;
                break;
            case "mode":
                break;
            case "not":
                // Only reached with a value: `not: null` is IS NOT NULL.
                if (operand !== null && fieldMatches(value, operand)) return false;
                break;
            case "in":
                if (!(operand as unknown[]).some((entry) => same(value, entry))) return false;
                break;
            case "gt":
                if (value === null || compare(value, operand) <= 0) return false;
                break;
            case "gte":
                if (value === null || compare(value, operand) < 0) return false;
                break;
            case "lt":
                if (value === null || compare(value, operand) >= 0) return false;
                break;
            case "lte":
                if (value === null || compare(value, operand) > 0) return false;
                break;
            default:
                throw new Error(`fake table: unsupported operator ${op}`);
        }
    }
    return true;
}

/**
 * Three-valued, as SQL is: `undefined` is "unknown" (a comparison against a
 * null column), which a NOT leaves unknown and a filter drops.
 */
function evaluate(row: Row, where: Where): boolean | undefined {
    let result: boolean | undefined = true;
    for (const [key, condition] of Object.entries(where)) {
        let part: boolean | undefined;
        if (key === "AND") {
            part = true;
            for (const each of condition as Where[]) {
                const one = evaluate(row, each);
                if (one === false) {
                    part = false;
                    break;
                }
                if (one === undefined) part = undefined;
            }
        } else if (key === "OR") {
            part = false;
            for (const each of condition as Where[]) {
                const one = evaluate(row, each);
                if (one === true) {
                    part = true;
                    break;
                }
                if (one === undefined) part = undefined;
            }
        } else if (key === "NOT") {
            const inner = evaluate(row, condition as Where);
            part = inner === undefined ? undefined : !inner;
        } else {
            const value = row[key];
            const operators =
                condition !== null && typeof condition === "object" && !(condition instanceof Date);
            if (operators && (value === null || value === undefined)) {
                // SQL: IS NOT NULL is false on a null column; any other
                // comparison against it is unknown.
                const spec = condition as Record<string, unknown>;
                part = "not" in spec && spec.not === null ? false : undefined;
            } else part = fieldMatches(value, condition);
        }
        if (part === false) return false;
        if (part === undefined) result = undefined;
    }
    return result;
}

export interface FindManyArgs {
    where?: Where;
    orderBy?: Record<string, "asc" | "desc"> | Record<string, "asc" | "desc">[];
    take?: number;
}

/** The rows a query returns, in its order, as many as it takes. */
export function findMany<T extends Row>(rows: readonly T[], args: FindManyArgs): T[] {
    const order = args.orderBy ? (Array.isArray(args.orderBy) ? args.orderBy : [args.orderBy]) : [];
    const found = rows.filter((row) => (args.where ? evaluate(row, args.where) === true : true));
    found.sort((a, b) => {
        for (const entry of order) {
            const [field, direction] = Object.entries(entry)[0]!;
            const result = compare(a[field], b[field]);
            if (result !== 0) return direction === "desc" ? -result : result;
        }
        return 0;
    });
    return args.take === undefined ? found : found.slice(0, args.take);
}
