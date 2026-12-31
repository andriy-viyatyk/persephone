import { setData } from "./set-data";

/** Gives a component of the kit the attributes by which agents, scripts and tests find it in Persephone. */
export function nameElement<T extends { readonly root: HTMLElement }>(view: T, type: string, name?: string): T {
    setData(view.root.dataset, "type", type);
    setData(view.root.dataset, "name", name);
    return view;
}
