import { errMessage } from "../../../../shared/utils";
import { getGridDataWithColumns, getRowKey } from "../utils/grid-utils";
import { exactColumns, exactNumberReplacer, hasExactNumbers, parseExactJson } from "../utils/exact-numbers";
import { failedDocument, textLayout, wrapPlainRows, type GridCodec } from "./GridCodec";
import { JsonSource } from "./json-source";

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

        const { rows, unwrap, newRow } = wrapPlainRows(items, (i) => exactLines.has(i));
        const { eol, finalBreak } = textLayout(content);

        const source = new JsonSource(content, true, rows.length, eol);

        return {
            rows,
            columns: exactColumns(getGridDataWithColumns(rows).columns, rows),
            newRow,
            serialize(liveRows) {
                const values = liveRows.map(unwrap);
                const keep = exact || hasExactNumbers(liveRows);
                return source.write(liveRows.map(getRowKey), values, keep, false, () => {
                    const replacer = keep ? exactNumberReplacer : undefined;
                    const text = values.map((value) => JSON.stringify(value, replacer)).join(eol);
                    return text && finalBreak ? text + eol : text;
                });
            },
        };
    },
};
