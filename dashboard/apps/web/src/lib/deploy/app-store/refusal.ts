/** An answer other than the one asked for: a status and a sentence for whoever
 *  wrote the app. */
export class StoreRefusal extends Error {
    constructor(
        readonly status: number,
        message: string
    ) {
        super(message);
        this.name = "StoreRefusal";
    }
}
