/**
 * Where a hydration mismatch (React 418) was, which a production build does not
 * say: the last elements React walked before it gave up, and whatever a script
 * had put into the page or taken out of it by then.
 *
 * Runs in the page, before any of its scripts.
 */
export function hydrationProbe(): void {
    const seen: Node[] = [];
    const changed: string[] = [];
    const store = window as unknown as { __hydration?: string[] };
    const short = (node: Node | null): string =>
        node instanceof Element
            ? node.outerHTML.slice(0, 300)
            : `${node?.nodeName ?? "nothing"} ${node?.nodeValue?.slice(0, 120) ?? ""}`;
    for (const name of ["firstChild", "nextSibling"] as const) {
        const own = Object.getOwnPropertyDescriptor(Node.prototype, name)!;
        Object.defineProperty(Node.prototype, name, {
            ...own,
            get(this: Node) {
                const node = own.get!.call(this) as Node | null;
                if (!store.__hydration) {
                    seen.push(node ?? this);
                    if (seen.length > 12) seen.shift();
                }
                return node;
            }
        });
    }
    for (const name of ["appendChild", "insertBefore", "removeChild"] as const) {
        const own = Node.prototype[name] as (...args: unknown[]) => unknown;
        Object.defineProperty(Node.prototype, name, {
            configurable: true,
            writable: true,
            value(this: Node, ...args: unknown[]) {
                if (!store.__hydration && this.isConnected && changed.length < 60) {
                    const by = new Error("by").stack?.split("\n").slice(2, 5).join("\n");
                    changed.push(`${name} in ${this.nodeName}: ${short(args[0] as Node).slice(0, 160)}\n${by}`);
                }
                return own.apply(this, args);
            }
        });
    }
    window.Error = new Proxy(window.Error, {
        apply(target, self, args: unknown[]) {
            if (!store.__hydration && /#418|errors\/418|Hydration failed/.test(String(args[0]))) {
                const walked = seen.map(
                    (node) => `walked: ${short(node)}\n  in ${short(node.parentNode).slice(0, 200)}`
                );
                store.__hydration = [...walked, ...changed];
            }
            return Reflect.apply(target, self, args) as Error;
        }
    });
}
