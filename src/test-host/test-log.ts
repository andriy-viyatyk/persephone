import fs from "node:fs";
import path from "node:path";
import { formatStep } from "./step-format.js";
import { SENSITIVE_KIND_RULES, sensitiveKindOfPath, summarizeSensitive } from "../shared/ai-vision-call-policy.js";
import { StorageStateRedactor } from "./storage-state-redaction.js";
import { redactAttempts } from "./results.js";

export type TestLogEvent = Record<string, unknown> & { event: string };

/** Event keys that hold the run's own words; every other key is scrubbed. */
const EVENT_OWN = [
    "at", "event", "file", "test", "name", "status", "hook", "startedAt", "outputDirectory", "configuration",
    "action", "phase", "pageId", "popupId", "pageIds",
];
/** `path` and `target` are report words in these events and call text elsewhere. */
const EVENT_OWN_EXTRA: Record<string, string[]> = { screenshot: ["path", "target"], capture: ["target"] };

export function redactEvent(event: TestLogEvent, redactor: StorageStateRedactor): TestLogEvent {
    const redacted = redactor.redactRecord(event, new Set([...EVENT_OWN, ...(EVENT_OWN_EXTRA[event.event] ?? [])]));
    return event.attempts === undefined ? redacted : { ...redacted, attempts: redactAttempts(event.attempts, redactor) };
}

/** Synchronous JSONL writes keep every completed event visible if the host is terminated. */
export class TestLog {
    private readonly descriptor: number;
    readonly redactor = new StorageStateRedactor();

    constructor(readonly filePath: string, private readonly onEvent?: (event: TestLogEvent) => void) {
        fs.mkdirSync(path.dirname(filePath), { recursive: true });
        this.descriptor = fs.openSync(filePath, "w");
    }

    write(event: TestLogEvent): void {
        const redacted = redactEvent({ at: new Date().toISOString(), ...event }, this.redactor);
        const line = `${JSON.stringify(redacted)}\n`;
        fs.writeSync(this.descriptor, line, undefined, "utf8");
        this.onEvent?.(redacted);
    }

    close(): void {
        fs.closeSync(this.descriptor);
    }
}

export function stepEventArguments(operation: "call" | "callText" | "set", apiPath: string | undefined, args: unknown, redactor?: StorageStateRedactor): string | undefined {
    if (args === undefined) return undefined;
    const sensitiveKind = sensitiveKindOfPath(apiPath);
    if (sensitiveKind) return summarizeSensitive(sensitiveKind, "value", args);
    const formatted = formatStep(operation, apiPath, args, redactor);
    const prefix = `${operation} ${apiPath ?? "<overview>"} `;
    return formatted.slice(prefix.length);
}

export function resultPreview(value: unknown, apiPath?: string, redactor?: StorageStateRedactor): string {
    const sensitiveKind = sensitiveKindOfPath(apiPath);
    if (sensitiveKind && !SENSITIVE_KIND_RULES[sensitiveKind].resultIsPublic) return summarizeSensitive(sensitiveKind, "result", value);
    let serialized: string;
    try { serialized = typeof value === "string" ? redactor?.scrub(value) ?? value : JSON.stringify(redactor?.redact(value) ?? value); }
    catch { serialized = "[result unavailable for preview]"; }
    if (serialized === undefined) serialized = String(value);
    return serialized.length > 240 ? `${serialized.slice(0, 239)}…` : serialized;
}
