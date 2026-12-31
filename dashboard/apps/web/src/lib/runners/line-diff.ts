/** The changed lines of a file, with a little context, for consent before a write. */

export interface DiffLine {
    readonly kind: "same" | "added" | "removed" | "gap";
    readonly text: string;
}

export function lineDiff(before: string, after: string, context = 2): DiffLine[] {
    const a = before.split(/\r?\n/);
    const b = after.split(/\r?\n/);
    // Longest common subsequence, filled from the end so it is read forwards.
    const width = b.length + 1;
    const table = new Uint32Array((a.length + 1) * width);
    for (let i = a.length - 1; i >= 0; i--) {
        for (let j = b.length - 1; j >= 0; j--) {
            table[i * width + j] =
                a[i] === b[j]
                    ? table[(i + 1) * width + j + 1]! + 1
                    : Math.max(table[(i + 1) * width + j]!, table[i * width + j + 1]!);
        }
    }
    const all: DiffLine[] = [];
    let i = 0;
    let j = 0;
    while (i < a.length || j < b.length) {
        if (i < a.length && j < b.length && a[i] === b[j]) {
            all.push({ kind: "same", text: a[i]! });
            i++;
            j++;
        } else if (j < b.length && (i === a.length || table[i * width + j + 1]! >= table[(i + 1) * width + j]!)) {
            all.push({ kind: "added", text: b[j++]! });
        } else {
            all.push({ kind: "removed", text: a[i++]! });
        }
    }
    const near = all.map((_, at) =>
        all.slice(Math.max(0, at - context), at + context + 1).some((line) => line.kind !== "same")
    );
    return all.flatMap((line, at): DiffLine[] => {
        if (near[at]) return [line];
        return at > 0 && near[at - 1] ? [{ kind: "gap", text: "..." }] : [];
    });
}
