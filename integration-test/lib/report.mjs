import { mkdir, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";

export async function saveScreenshot(image, directory, prefix = "screenshot") {
    const extension = image.mimeType === "image/jpeg" ? ".jpg" : image.mimeType === "image/png" ? ".png" : null;
    if (!extension) throw new Error(`Unsupported screenshot MIME type: ${image.mimeType}`);
    await mkdir(directory, { recursive: true });
    const filename = `${prefix}-${randomUUID()}${extension}`;
    const absolute = path.join(directory, filename);
    await writeFile(absolute, Buffer.from(image.data, "base64"), { flag: "wx" });
    return absolute;
}
