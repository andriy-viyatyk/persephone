/** The part of persephone-ui-kit that only some editors use, with its stylesheet and in the language of the application. */
import { advancedTexts } from "@persephone-ui/advanced";
import { controlText } from "./control-text";
import "./kit-advanced.css";

advancedTexts.all = controlText("all");
advancedTexts.back = controlText("back");
advancedTexts.remove = controlText("removeTag");
advancedTexts.whichNumbers = controlText("whichNumbers");
advancedTexts.calculator = controlText("calculator");
advancedTexts.deleteLast = controlText("deleteLast");
advancedTexts.workOut = controlText("workOut");
advancedTexts.noNumber = controlText("noNumber");
advancedTexts.numberOrder = controlText("numberOrder");
advancedTexts.zoomIn = controlText("zoomIn");
advancedTexts.zoomOut = controlText("zoomOut");
advancedTexts.fit = controlText("fit");
advancedTexts.actualSize = controlText("actualSize");
advancedTexts.noPicture = controlText("noPicture");
advancedTexts.find = controlText("find");
advancedTexts.previousMatch = controlText("previousMatch");
advancedTexts.nextMatch = controlText("nextMatch");
advancedTexts.foundOf = controlText("foundOf");

export { CategoryList, FindBar, ImageViewport, Minimap, MultiTree, PathInput, TabList, TagsInput, type CategoryListProps, type ImageViewportProps, type MultiTreeProps, type PathInputProps, type TabItem, type TagsInputProps } from "@persephone-ui/advanced";
