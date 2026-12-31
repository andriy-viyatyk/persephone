/** The part of persephone-ui-kit that only some editors use, with its stylesheet and in the language of the application. */
import { advancedTexts } from "@persephone-ui/advanced";
import { uikitText } from "./shared/uikit-text";
import "./kit-advanced.css";

advancedTexts.all = uikitText("all");
advancedTexts.back = uikitText("back");
advancedTexts.remove = uikitText("removeTag");

export { CategoryList, MultiTree, PathInput, TabList, TagsInput, type CategoryListProps, type MultiTreeProps, type PathInputProps, type TabItem, type TagsInputProps } from "@persephone-ui/advanced";
