import { EditorId } from "../editor-ids";

/** Which `data:` images `openRawLink` of a board may open: any image in the Image Viewer, a base64 PNG otherwise. */
export function isBoardDataImageLink(target: string, editor: string | undefined): boolean {
    return (editor === EditorId.imageView ? /^data:image\//i : /^data:image\/png;base64,/i).test(target);
}
