import { fpIsInside } from "../../core/utils/file-path";

export function assertContained(parent: string, child: string): void {
    if (!fpIsInside(parent, child)) throw new Error(`Refusing to write board files outside the boards folder: ${child}`);
}
