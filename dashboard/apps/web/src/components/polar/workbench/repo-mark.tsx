import { Folder, FolderGit2, MonitorCog } from "lucide-react";

/** A project's two letters, from the name it goes by. */
export function RepoMark({
    repo,
    name,
    folder = false
}: {
    repo: string;
    name: string;
    folder?: boolean;
}) {
    if (folder) return <Folder className="size-4 shrink-0 text-muted-foreground" aria-hidden />;
    if (!repo) return <MonitorCog className="size-4 shrink-0 text-muted-foreground" aria-hidden />;
    const words = (name.split("/").at(-1) ?? name).split(/[-_. ]+/).filter(Boolean);
    const letters = words.length > 1 ? words[0]![0]! + words[1]![0]! : (words[0] ?? "").slice(0, 2);
    return letters ? (
        <span
            aria-hidden
            className="flex size-[18px] shrink-0 items-center justify-center rounded bg-primary/15 text-[0.5625rem] font-semibold uppercase text-foreground"
        >
            {letters}
        </span>
    ) : (
        <FolderGit2 className="size-4 shrink-0 text-muted-foreground" aria-hidden />
    );
}
