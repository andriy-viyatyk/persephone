/** The date fields of persephone-ui-kit, with their stylesheet and in the language of the application. */
import { dateDefaults, dateTexts } from "@persephone-ui/dates";
import { laterKitTexts } from "./control-text";
import "./kit-dates.css";

dateDefaults.locale = laterKitTexts().dateLocale ?? dateDefaults.locale;
Object.assign(dateTexts, laterKitTexts().dates);

export { DateInput, isDate, type DateInputProps } from "@persephone-ui/dates";
