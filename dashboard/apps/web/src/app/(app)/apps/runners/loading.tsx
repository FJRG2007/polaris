import { Skeleton } from "@polaris/ui";

export default function RunnersLoading() {
    return (
        <div className="flex flex-col gap-4">
            <Skeleton className="h-12 w-full max-w-md" />
            <Skeleton className="h-16 w-full" />
            <Skeleton className="h-32 w-full" />
        </div>
    );
}
