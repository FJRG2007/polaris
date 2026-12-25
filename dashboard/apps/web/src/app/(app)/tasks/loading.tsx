import { Skeleton } from "@polaris/ui";

/** The shape of a list of tasks, while the server reads one. */
export default function TasksLoading() {
    return (
        <div aria-hidden="true" className="flex w-full min-w-0 flex-col gap-3">
            <Skeleton className="h-7 w-40" />
            {Array.from({ length: 8 }, (_, index) => (
                <Skeleton key={index} className="h-14 w-full" />
            ))}
        </div>
    );
}
