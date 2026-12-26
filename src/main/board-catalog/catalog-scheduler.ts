import { isTestInstance } from "../test-mode/instance-options";
import { errMessage } from "../../shared/utils";
import { catalogSourceService } from "../catalog/catalog-source-service";
import { boardCatalogResults } from "./board-catalog-results";

const FIRST_REFRESH_MS = 5_000;
const REFRESH_INTERVAL_MS = 24 * 60 * 60 * 1_000;

export class CatalogScheduler {
    private timer: ReturnType<typeof setTimeout> | undefined;
    private disposed = false;
    private running = false;

    start(): void {
        if (isTestInstance() || this.timer || this.disposed) return;
        this.schedule(FIRST_REFRESH_MS);
    }

    dispose(): void {
        this.disposed = true;
        if (this.timer) clearTimeout(this.timer);
        this.timer = undefined;
    }

    private schedule(delay: number): void {
        if (this.disposed) return;
        this.timer = setTimeout(() => {
            this.timer = undefined;
            void this.refreshSources();
        }, delay);
    }

    private async refreshSources(): Promise<void> {
        if (this.disposed || this.running) return;
        this.running = true;
        try {
            await catalogSourceService.initialize();
            const sources = await catalogSourceService.listSources();
            for (const source of sources) {
                if (this.disposed) break;
                if (!source.enabled) continue;
                try { await boardCatalogResults.refresh(source.key); }
                catch (error) { console.warn(`Background catalog refresh failed for ${source.key}: ${errMessage(error)}`); }
            }
        } catch (error) {
            console.warn(`Could not enumerate board catalog sources: ${errMessage(error)}`);
        } finally {
            this.running = false;
            this.schedule(REFRESH_INTERVAL_MS);
        }
    }
}

export const catalogScheduler = new CatalogScheduler();
