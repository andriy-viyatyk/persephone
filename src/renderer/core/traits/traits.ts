/**
 * Typed key for a specific trait.
 * The phantom type T ensures type safety at call sites — get() returns T,
 * add() requires T as the implementation type.
 */
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- phantom generic; used by callers via type inference
export class TraitKey<T> {
    readonly symbol: symbol;

    constructor(readonly name: string) {
        this.symbol = Symbol(name);
    }
}

/**
 * Bag of trait implementations keyed by TraitKey.
 * Internal storage is Map<symbol, unknown> — type safety is provided by
 * TraitKey<T> phantom types at call sites (standard TypeScript guarantee).
 * Supports method chaining: new TraitSet().add(KEY1, impl1).add(KEY2, impl2)
 */
export class TraitSet {
    private readonly map = new Map<symbol, unknown>();

    add<T>(key: TraitKey<T>, impl: T): this {
        this.map.set(key.symbol, impl);
        return this;
    }

    get<T>(key: TraitKey<T>): T | undefined {
        return this.map.get(key.symbol) as T | undefined;
    }

    has(key: TraitKey<unknown>): boolean {
        return this.map.has(key.symbol);
    }
}
