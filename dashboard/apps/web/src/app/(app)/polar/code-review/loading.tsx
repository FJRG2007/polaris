import { SectionSkeleton } from "../settings/section-skeleton";

export default function Loading() {
    return (
        <SectionSkeleton
            head={<></>}
            parts={[
                { kind: "rows", count: 5 },
                { kind: "rows", count: 3 }
            ]}
        />
    );
}
