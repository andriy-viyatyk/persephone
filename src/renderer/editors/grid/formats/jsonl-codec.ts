import { errMessage } from "../../../../shared/utils";
import { getGridDataWithColumns } from "../utils/grid-utils";
import { exactColumns, exactNumberReplacer, hasExactNumbers, parseExactJson } from "../utils/exact-numbers";
import { failedDocument, textLayout, wrapPlainRows, type GridCodec } from "./GridCodec";

export const jsonlCodec: GridCodec = {
    parse(content) {
        const items: unknown[] = [];
        /** Lines that are one number a double cannot hold. */
        const exactLines = new Set<number>();
        let exact = false;
        const lines = content.split("\n");
        for (let i = 0; i < lines.length; i++) {
            const line = lines[i].trim();
            if (!line) continue;
            try {
                const parsed = parseExactJson(line);
                exact ||= parsed.exact;
                if (typeof parsed.value === "string" && !line.startsWith("\"")) exactLines.add(items.length);
                items.push(parsed.value);
            } catch (error) {
                // No partial rows: an edit would drop everything after the bad line.
                return failedDocument(`Line ${i + 1}: ${errMessage(error)}`);
            }
        }

        const { rows, unwrap } = wrapPlainRows(items, (i) => exactLines.has(i));
        const { eol, finalBreak } = textLayout(content);

        return {
            rows,
            columns: exactColumns(getGridDataWithColumns(rows).columns, rows),
            serialize(liveRows) {
                const replacer = exact || hasExactNumbers(liveRows) ? exactNumberReplacer : undefined;
                const text = liveRows
                    .map((row) => JSON.stringify(unwrap(row), replacer))
                    .join(eol);
                return text && finalBreak ? text + eol : text;
            },
        };
    },
};
