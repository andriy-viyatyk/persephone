import { CategoryList, type CategoryListProps } from "../../../uikit/kit-advanced";
import { nameElement } from "../../../uikit/shared/name-element";
import type { LinkFilterNavigationStrategy } from "../LinkFilterNavigationPanelView";
import { t } from "../../../../shared/i18n/t";

function categoryProps(editor: Parameters<LinkFilterNavigationStrategy["topView"]>[0]): CategoryListProps {
    const state = editor.state.get();
    return {
        compact: true,
        names: state.hostnames,
        value: state.selectedHostname,
        onChange: editor.setSelectedHostname,
        countOf: editor.getHostnameCount,
        separator: null,
        rootLabel: t("links.all"),
    };
}

export const linkHostnamesNavigationStrategy: LinkFilterNavigationStrategy = {
    name: "hostnames",
    topView(editor) {
        let categoryList: CategoryList | undefined;
        return {
            create() {
                categoryList = nameElement(new CategoryList(categoryProps(editor)), "category-list", "link-hostnames");
                return {
                    root: categoryList.root,
                    mount: () => categoryList?.mount(),
                    dispose: () => categoryList?.dispose(),
                };
            },
            update() {
                categoryList?.update(categoryProps(editor));
            },
        };
    },
    selectedKey: (state) => state.selectedHostname,
    itemsFor: (editor, key) => (key
        ? editor.treeProvider?.getHostnameItems(key) ?? []
        : editor.state.get().data.links),
    sourceId: "link-hostname",
};
