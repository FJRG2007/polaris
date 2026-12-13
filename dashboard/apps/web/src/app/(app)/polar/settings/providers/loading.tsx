import { SectionSkeleton } from "../section-skeleton";

export default function Loading() {
    return <SectionSkeleton wide parts={[{ kind: "banner" }, { kind: "rows", count: 4 }]} />;
}
