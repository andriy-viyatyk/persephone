import { t } from "../../../../shared/i18n/t";
import { getGridDataWithColumns, getRowKey } from "../utils/grid-utils";
import { exactColumns, exactNumberReplacer, hasExactNumbers, isExactNumber, parseExactJson } from "../utils/exact-numbers";
import {
    codecErrorText, failedDocument, textLayout, wrapPlainRows, type GridCodec,
} from "./GridCodec";
import { JsonSource } from "./json-source";

export const jsonCodec: GridCodec = {
    parse(content) {
        let parsed: unknown = [];
        let exact = false;
        if (content) {
            try {
                ({ value: parsed, exact } = parseExactJson(content));
            } catch (error) {
                return failedDocument(codecErrorText(error));
            }
        }
        const objectRoot = !!parsed && typeof parsed === "object" && !Array.isArray(parsed);
        if (!objectRoot && !Array.isArray(parsed)) return failedDocument(t("editors.gridPlainJsonRoot"));

        const items: unknown[] = Array.isArray(parsed) ? parsed : [parsed];
        const { rows, unwrap, newRow } = wrapPlainRows(items, (i) => isExactNumber(items, String(i)));
        const { eol, finalBreak } = textLayout(content);

        const source = new JsonSource(content, false, rows.length, eol);

        return {
            rows,
            columns: exactColumns(getGridDataWithColumns(rows).columns, rows),
            newRow,
            serialize(liveRows) {
                const values = liveRows.map(unwrap);
                const keys = liveRows.map(getRowKey);
                // A single object stays one while the grid holds exactly that row.
                const single = objectRoot && liveRows.length === 1 && keys[0] === "0";
                const keep = exact || hasExactNumbers(liveRows);
                const whole = () => {
                    const text = JSON.stringify(single ? values[0] : values, keep ? exactNumberReplacer : undefined, 4);
                    return text.replace(/\n/g, eol) + (finalBreak ? eol : "");
                };
                return source.write(keys, values, keep, single, whole);
            },
        };
    },
};
