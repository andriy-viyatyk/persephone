import { t } from "../../../../shared/i18n/t";
import { getGridDataWithColumns, getRowKey } from "../utils/grid-utils";
import { exactColumns, exactNumberReplacer, hasExactNumbers, isExactNumber, parseExactJson } from "../utils/exact-numbers";
import {
    codecErrorText, failedDocument, textLayout, wrapPlainRows, type GridCodec,
} from "./GridCodec";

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
        const { rows, unwrap } = wrapPlainRows(items, (i) => isExactNumber(items, String(i)));
        const { eol, finalBreak } = textLayout(content);

        return {
            rows,
            columns: exactColumns(getGridDataWithColumns(rows).columns, rows),
            serialize(liveRows) {
                const values = liveRows.map(unwrap);
                // A single object stays one while the grid holds exactly that row.
                const single = objectRoot && liveRows.length === 1 && getRowKey(liveRows[0]) === "0";
                const text = JSON.stringify(
                    single ? values[0] : values, exact || hasExactNumbers(liveRows) ? exactNumberReplacer : undefined, 4,
                );
                return text.replace(/\n/g, eol) + (finalBreak ? eol : "");
            },
        };
    },
};
