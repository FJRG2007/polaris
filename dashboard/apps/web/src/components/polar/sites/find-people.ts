/** The people a site can be shared with, asked as Polar's chat sharing asks. */
export async function findPeople(query: string) {
    const response = await fetch(`/api/polar/people?q=${encodeURIComponent(query)}`).catch(
        () => null
    );
    if (!response?.ok) return { results: [] };
    return (await response.json()) as {
        results?: { id: string; name: string }[];
        withheld?: number;
    };
}
