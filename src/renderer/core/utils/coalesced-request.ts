import { LatestRequest } from "./latest-request";

/** At most one load at a time. A `run` during a load asks for one more after it and resolves with that one. */
export class CoalescedRequest<T> {
    private readonly latest = new LatestRequest();
    private loading: Promise<void> | null = null;
    private again = false;
    /** Changes on `cancel`, so a cancelled loop never takes the follow-up of a newer one. */
    private generation = 0;

    constructor(
        private readonly load: () => Promise<T>,
        private readonly apply: (value: T) => void,
        private readonly fail: (error: unknown) => void,
    ) {}

    get busy(): boolean { return this.loading !== null; }

    run(): Promise<void> {
        if (this.loading) {
            this.again = true;
            return this.loading;
        }
        this.loading = this.drain(this.generation);
        return this.loading;
    }

    /** Drops the answer under way and the follow-up; a later `run` starts a new load. */
    cancel(): void {
        this.generation++;
        this.latest.cancel();
        this.again = false;
        this.loading = null;
    }

    private async drain(generation: number): Promise<void> {
        try {
            do {
                this.again = false;
                await this.latest.run(this.load, this.apply, this.fail);
            } while (this.again && generation === this.generation);
        } finally {
            // Here and not in a later callback: a `run` in between would wait for a finished loop.
            if (generation === this.generation) this.loading = null;
        }
    }
}
