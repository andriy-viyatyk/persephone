import { SENSITIVE_SUMMARY_LIMITS, sensitiveDataSummary, visitSensitiveValue } from "../shared/ai-vision-call-policy.js";

/** Secret scrubbing for test logs and reports; which members are sensitive is classified in the shared call policy. */
export const TUNING_CONSTANTS = {
    MIN_SECRET_LENGTH_FOR_REDACTION: 8,
} as const;

export class StorageStateRedactor {
    private readonly secrets = new Set<string>();

    registerState(value: unknown): void {
        const collect = (item: unknown, key?: string, arrayValue = false, depth = 0): void => {
            if (depth > SENSITIVE_SUMMARY_LIMITS.maxDepth) return;
            if (typeof item === "string") {
                if ((key === "value" || arrayValue || depth === 0) && shouldRegister(item)) this.secrets.add(item);
                return;
            }
            if (Array.isArray(item)) {
                for (const child of item.slice(0, SENSITIVE_SUMMARY_LIMITS.maxItemsPerLevel)) collect(child, undefined, true, depth + 1);
            } else if (item && typeof item === "object") {
                for (const [childKey, child] of Object.entries(item).slice(0, SENSITIVE_SUMMARY_LIMITS.maxItemsPerLevel)) collect(child, childKey, false, depth + 1);
            }
        };
        collect(value);
    }

    registerClipboard(value: unknown): void {
        visitSensitiveValue(value, (item) => {
            if (typeof item === "string" && item.length >= TUNING_CONSTANTS.MIN_SECRET_LENGTH_FOR_REDACTION) this.secrets.add(item);
        });
    }

    scrub(value: string): string {
        let result = value;
        for (const secret of this.secrets) result = result.replaceAll(secret, "[redacted]");
        return result;
    }

    summary(value: unknown): string {
        return sensitiveDataSummary(value);
    }

    redact(value: unknown): unknown {
        if (typeof value === "string") return this.scrub(value);
        if (Array.isArray(value)) return value.map((item) => this.redact(item));
        if (value && typeof value === "object") {
            return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, this.redact(item)]));
        }
        return value;
    }

    /** A record the run builds: the named fields are its own words and stay; every other value is scrubbed at any depth. */
    redactRecord<T extends object>(record: T, own: ReadonlySet<string>): T {
        return Object.fromEntries(Object.entries(record).map(([key, value]) => [key, own.has(key) ? value : this.redact(value)])) as T;
    }
}

function shouldRegister(value: string): boolean {
    return value.length >= TUNING_CONSTANTS.MIN_SECRET_LENGTH_FOR_REDACTION
        && !["true", "false", "null", "undefined"].includes(value.toLowerCase())
        && !/^[-+]?\d+(?:\.\d+)?$/.test(value);
}
