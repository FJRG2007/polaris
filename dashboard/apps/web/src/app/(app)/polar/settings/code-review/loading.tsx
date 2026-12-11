import { SectionSkeleton } from "../section-skeleton";

export default function Loading() {
    return <SectionSkeleton parts={[{ kind: "rows", count: 5 }, { kind: "rows", count: 3 }]} />;
}
