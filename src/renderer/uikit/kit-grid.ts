/** The data grid of persephone-ui-kit, with its stylesheet and in the language of the application. */
import { gridTexts } from "@persephone-ui/av-grid";
import { appGridTexts } from "./shared/uikit-text";
import "./kit-advanced";
import "./kit-dates";
import "./kit-grid.css";

Object.assign(gridTexts, appGridTexts());

export { AVGrid, ColumnsButton, type AVGridOptions } from "@persephone-ui/av-grid";
