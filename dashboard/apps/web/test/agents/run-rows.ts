/** The subset of Prisma's filters the run queue's queries use. */
export function matches(row: Record<string, unknown>, where: Record<string, unknown>): boolean {
    return Object.entries(where).every(([key, want]) => {
        if (key === "OR")
            return (want as Record<string, unknown>[]).some((part) => matches(row, part));
        if (key === "AND")
            return (want as Record<string, unknown>[]).every((part) => matches(row, part));
        const have = row[key];
        if (want instanceof Date) return have instanceof Date && have.getTime() === want.getTime();
        if (want === null || typeof want !== "object") return have === want;
        const rule = want as {
            in?: unknown[];
            notIn?: unknown[];
            not?: unknown;
            lt?: Date;
            gte?: Date;
            lte?: Date;
            gt?: Date | number;
        };
        if (rule.in) return rule.in.includes(have);
        if (rule.notIn) return !rule.notIn.includes(have);
        if ("not" in rule) return (have ?? null) !== rule.not;
        if (rule.lt) return have instanceof Date && have < rule.lt;
        if (rule.gte) return have instanceof Date && have >= rule.gte;
        if (rule.lte) return have instanceof Date && have <= rule.lte;
        if (rule.gt !== undefined) return have !== null && (have as Date | number) > rule.gt;
        return matches(have as Record<string, unknown>, want as Record<string, unknown>);
    });
}
