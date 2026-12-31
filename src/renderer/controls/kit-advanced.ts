/** The part of persephone-ui-kit that only some editors use, with its stylesheet and in the language of the application. */
import { advancedTexts } from "@persephone-ui/advanced";
import { laterKitTexts } from "./control-text";
import "./kit-advanced.css";

Object.assign(advancedTexts, laterKitTexts().advanced);

export { CategoryList, FindBar, ImageViewport, Minimap, MultiTree, PathInput, Suggestions, TabList, TagsInput, type CategoryListProps, type ImageViewportProps, type MultiTreeProps, type PathInputProps, type TabItem, type TagsInputProps } from "@persephone-ui/advanced";
