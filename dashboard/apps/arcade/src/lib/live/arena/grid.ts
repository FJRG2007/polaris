/** A spatial hash: what is near a point, without looking at everything. */

export interface Spot {
    x: number;
    y: number;
}

export class Grid<T extends Spot> {
    private readonly buckets = new Map<number, T[]>();
    constructor(private readonly size: number) {}

    private key(column: number, row: number): number {
        return column * 4096 + row;
    }

    private keyOf(x: number, y: number): number {
        return this.key(Math.floor(x / this.size), Math.floor(y / this.size));
    }

    add(item: T): void {
        const key = this.keyOf(item.x, item.y);
        const bucket = this.buckets.get(key);
        if (bucket) bucket.push(item);
        else this.buckets.set(key, [item]);
    }

    /** Takes out an item that has not moved since it was added. */
    remove(item: T): void {
        const bucket = this.buckets.get(this.keyOf(item.x, item.y));
        const at = bucket?.indexOf(item) ?? -1;
        if (at >= 0) bucket!.splice(at, 1);
    }

    clear(): void {
        this.buckets.clear();
    }

    /** Every item whose bucket touches the square of `reach` around the point. */
    near(x: number, y: number, reach: number, found: (item: T) => void): void {
        const size = this.size;
        const last = Math.floor((x + reach) / size);
        const bottom = Math.floor((y + reach) / size);
        for (let column = Math.floor((x - reach) / size); column <= last; column++)
            for (let row = Math.floor((y - reach) / size); row <= bottom; row++) {
                const bucket = this.buckets.get(this.key(column, row));
                if (bucket) for (const item of bucket) found(item);
            }
    }
}
