import { Skeleton } from "@polaris/ui";
import { RowsWaiting } from "./waiting";

export default function RunnersLoading() {
    return (
        <div className="flex flex-col gap-4">
            <Skeleton className="h-5 w-40" />
            <RowsWaiting />
        </div>
    );
}
