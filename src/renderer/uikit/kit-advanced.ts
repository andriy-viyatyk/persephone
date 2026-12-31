/** The part of persephone-ui-kit that only some editors use, with its stylesheet and in the language of the application. */
import { advancedTexts } from "@persephone-ui/advanced";
import { uikitText } from "./shared/uikit-text";
import "./kit-advanced.css";

advancedTexts.all = uikitText("all");
advancedTexts.back = uikitText("back");
advancedTexts.remove = uikitText("removeTag");
advancedTexts.whichNumbers = uikitText("whichNumbers");
advancedTexts.calculator = uikitText("calculator");
advancedTexts.deleteLast = uikitText("deleteLast");
advancedTexts.workOut = uikitText("workOut");
advancedTexts.noNumber = uikitText("noNumber");
advancedTexts.numberOrder = uikitText("numberOrder");
advancedTexts.zoomIn = uikitText("zoomIn");
advancedTexts.zoomOut = uikitText("zoomOut");
advancedTexts.fit = uikitText("fit");
advancedTexts.actualSize = uikitText("actualSize");
advancedTexts.noPicture = uikitText("noPicture");
advancedTexts.find = uikitText("find");
advancedTexts.previousMatch = uikitText("previousMatch");
advancedTexts.nextMatch = uikitText("nextMatch");
advancedTexts.foundOf = uikitText("foundOf");

export { CategoryList, FindBar, ImageViewport, Minimap, MultiTree, PathInput, TabList, TagsInput, type CategoryListProps, type ImageViewportProps, type MultiTreeProps, type PathInputProps, type TabItem, type TagsInputProps } from "@persephone-ui/advanced";
