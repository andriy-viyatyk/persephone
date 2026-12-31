/** The data grid of persephone-ui-kit, with its stylesheet and in the language of the application. */
import { gridTexts } from "@persephone-ui/av-grid";
import { laterKitTexts } from "./control-text";
import "./kit-advanced";
import "./kit-dates";
import "./kit-grid.css";

Object.assign(gridTexts, laterKitTexts().grid);

export { AVGrid, ColumnsButton, type AVGridOptions } from "@persephone-ui/av-grid";
