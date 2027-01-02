/** A small stand-in for the editor's API: what the code under test touches. */

export class EventEmitter<T> {
    private listeners: ((value: T) => void)[] = [];
    readonly event = (listener: (value: T) => void) => {
        this.listeners.push(listener);
        return { dispose: () => void (this.listeners = this.listeners.filter((entry) => entry !== listener)) };
    };
    fire(value: T): void {
        for (const listener of this.listeners) listener(value);
    }
    dispose(): void {
        this.listeners = [];
    }
}

export const l10n = {
    t: (text: string, ...args: unknown[]): string => text.replace(/\{(\d+)\}/g, (_, index) => String(args[Number(index)]))
};

export const env = { language: "en" };

/** The folders a test opens. */
export const workspace = {
    workspaceFolders: [] as { name: string; uri: Uri }[],
    getWorkspaceFolder(uri: Uri) {
        return this.workspaceFolders.find((folder) => uri.path.startsWith(`${folder.uri.path}/`));
    },
    /** Files a test has, by path. */
    files: new Map<string, string>(),
    isTrusted: true,
    fs: {
        stat: async (uri: Uri) => {
            if (!workspace.files.has(uri.path)) throw new Error("no such file");
        }
    },
    openTextDocument: async (uri: Uri) => ({
        getText: () => workspace.files.get(uri.path) ?? "",
        validateRange: (range: Range) => range
    }),
    asRelativePath(uri: Uri) {
        const folder = this.getWorkspaceFolder(uri);
        return folder ? uri.path.slice(folder.uri.path.length + 1) : uri.path;
    }
};

export class Position {
    constructor(
        readonly line: number,
        readonly character: number
    ) {}
}
export class Range {
    constructor(
        readonly start: Position,
        readonly end: Position
    ) {}
}
export class Uri {
    private constructor(
        readonly scheme: string,
        readonly path: string,
        readonly query = ""
    ) {}
    get fsPath(): string {
        return this.path;
    }
    static file(path: string): Uri {
        return new Uri("file", path);
    }
    static from(parts: { scheme: string; path: string; query?: string }): Uri {
        return new Uri(parts.scheme, parts.path, parts.query ?? "");
    }
    static joinPath(base: Uri, ...parts: string[]): Uri {
        return new Uri(base.scheme, [base.path.replace(/\/$/, ""), ...parts].join("/"), base.query);
    }
    toString(): string {
        return `${this.scheme}://${this.path}${this.query ? `?${this.query}` : ""}`;
    }
}

export class WorkspaceEdit {
    readonly operations: { kind: "create" | "replace"; uri: Uri; text: string }[] = [];
    createFile(uri: Uri, options?: { contents?: Uint8Array }): void {
        this.operations.push({ kind: "create", uri, text: new TextDecoder().decode(options?.contents) });
    }
    replace(uri: Uri, _range: Range, text: string): void {
        this.operations.push({ kind: "replace", uri, text });
    }
}
