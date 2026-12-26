import { readCsvRecord, scanCsvRecords, type CsvField } from "./csv-records";

const CANDIDATES = [",", ";", "\t", "|"];
const SAMPLE_RECORDS = 20;

/** How often `delimiter` splits each of the first records; quoted text does not count. */
function splitCounts(text: string, delimiter: string): number[] {
    const records = scanCsvRecords(text, delimiter, SAMPLE_RECORDS);
    if (!records) return [];
    const crOnly = !text.includes("\n");
    return records.starts.map((start) => {
        const fields: CsvField[] = [];
        readCsvRecord(text, start, delimiter, crOnly, fields);
        return fields.length - 1;
    });
}

/** An equal count in every record wins, then the higher count, then the order above. */
export function detectCsvDelimiter(text: string): string {
    let best = ",";
    let bestScore = 0;
    for (const delimiter of CANDIDATES) {
        const counts = splitCounts(text, delimiter);
        const total = counts.reduce((sum, count) => sum + count, 0);
        if (!total) continue;
        const equal = counts.every((count) => count === counts[0]);
        const score = (equal ? 1e9 : 0) + total / counts.length;
        if (score > bestScore) {
            best = delimiter;
            bestScore = score;
        }
    }
    return best;
}

/** The delimiter of a document that is attached. */
export function csvDelimiterFor(text: string, remembered: string, chosen: boolean): string {
    if (remembered && (chosen || splitCounts(text, remembered).some((count) => count > 0))) return remembered;
    return detectCsvDelimiter(text);
}

/** csv-parse refuses an empty delimiter; a quote or a line break in it would change what a record is. */
export function isCsvDelimiter(delimiter: unknown): delimiter is string {
    return typeof delimiter === "string" && delimiter.length > 0 && !/["\r\n]/.test(delimiter);
}
