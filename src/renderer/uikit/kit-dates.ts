/** The date fields of persephone-ui-kit, with their stylesheet and in the language of the application. */
import { dateDefaults, dateTexts } from "@persephone-ui/dates";
import { uikitText } from "./shared/uikit-text";
import "./kit-dates.css";

dateDefaults.locale = uikitText("dateLocale");
dateTexts.chooseDate = uikitText("chooseDate");
dateTexts.previousMonth = uikitText("previousMonth");
dateTexts.nextMonth = uikitText("nextMonth");
dateTexts.month = uikitText("month");
dateTexts.year = uikitText("year");
dateTexts.noDate = uikitText("noDate");

export { DateInput, isDate, type DateInputProps } from "@persephone-ui/dates";
