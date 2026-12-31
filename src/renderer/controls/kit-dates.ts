/** The date fields of persephone-ui-kit, with their stylesheet and in the language of the application. */
import { dateDefaults, dateTexts } from "@persephone-ui/dates";
import { controlText } from "./control-text";
import "./kit-dates.css";

dateDefaults.locale = controlText("dateLocale");
dateTexts.chooseDate = controlText("chooseDate");
dateTexts.previousMonth = controlText("previousMonth");
dateTexts.nextMonth = controlText("nextMonth");
dateTexts.month = controlText("month");
dateTexts.year = controlText("year");
dateTexts.noDate = controlText("noDate");
dateTexts.yearFarAway = controlText("yearFarAway");
dateTexts.chooseRange = controlText("chooseRange");
dateTexts.whichEnds = controlText("whichEnds");
dateTexts.fromDate = controlText("fromDate");
dateTexts.toDate = controlText("toDate");
dateTexts.noRange = controlText("noRange");
dateTexts.rangeOrder = controlText("rangeOrder");
dateTexts.monthsLeftOut = controlText("monthsLeftOut");

export { DateInput, isDate, type DateInputProps } from "@persephone-ui/dates";
