import { SectionSkeleton } from "../section-skeleton";

export default function Loading() {
    return <SectionSkeleton wide parts={[{ kind: "rows", count: 3 }]} />;
}
