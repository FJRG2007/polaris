/**
 * The stack a pull request sits in, read off the open pull requests of its
 * repository: one stacks on another when its base branch is the other's head.
 */

export interface StackPull {
    readonly number: number;
    readonly title: string;
    readonly base: string;
    readonly head: string;
}

/**
 * Every pull request connected to `number`, in dependency order: what must
 * merge first comes first. Empty when `number` is not in `pulls`.
 */
export function stackOf(pulls: readonly StackPull[], number: number): StackPull[] {
    const byHead = new Map(pulls.map((pull) => [pull.head, pull]));
    let root = pulls.find((pull) => pull.number === number);
    if (!root) return [];
    const walked = new Set<number>();
    for (let parent = byHead.get(root.base); parent && !walked.has(parent.number); parent = byHead.get(root.base)) {
        walked.add(root.number);
        root = parent;
    }
    const ordered: StackPull[] = [];
    const seen = new Set<number>();
    const queue: StackPull[] = [root];
    while (queue.length) {
        const pull = queue.shift()!;
        if (seen.has(pull.number)) continue;
        seen.add(pull.number);
        ordered.push(pull);
        queue.push(...pulls.filter((other) => other.base === pull.head).sort((a, b) => a.number - b.number));
    }
    return ordered;
}
