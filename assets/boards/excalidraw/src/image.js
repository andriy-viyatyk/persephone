// Images: reading a data URL and putting one on the canvas.

const IMAGE_OFFSET_X = 250;
const IMAGE_OFFSET_Y = 120;
const MAX_DIMENSION = 1200;

function capDimensions(width, height, maxDimension = MAX_DIMENSION) {
    const longer = Math.max(width, height);
    if (longer <= maxDimension) return { width, height };
    const scale = maxDimension / longer;
    return { width: Math.round(width * scale), height: Math.round(height * scale) };
}

export function getImageDimensions(dataUrl) {
    return new Promise((resolve, reject) => {
        const image = new Image();
        image.onload = () => resolve({ width: image.naturalWidth, height: image.naturalHeight });
        image.onerror = () => reject(new Error("Failed to load image"));
        image.src = dataUrl;
    });
}

export function mimeFromDataUrl(dataUrl) {
    return /^data:([^;,]+)/i.exec(dataUrl)?.[1] || "image/png";
}

export function blobToDataUrl(blob) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(new Error("Failed to convert PNG to data URL"));
        reader.readAsDataURL(blob);
    });
}

export function errorMessage(error) {
    return error instanceof Error ? error.message : String(error);
}

export function createImageInserter({ sync, convertToExcalidrawElements }) {
    return function insertImage(dataUrl, mimeType, dimensions, options) {
        sync.assertReadable(); // also after the caller's awaits: nothing goes into a stale scene
        const api = sync.api;
        if (!api) throw new Error("The drawing editor is not mounted.");
        const fileId = crypto.randomUUID();
        const { width, height } = capDimensions(
            dimensions.width,
            dimensions.height,
            options?.maxDimension,
        );
        api.addFiles([{
            id: fileId,
            dataURL: dataUrl,
            mimeType,
            created: Date.now(),
        }]);
        const newElements = convertToExcalidrawElements([{
            type: "image",
            x: options?.x ?? IMAGE_OFFSET_X,
            y: options?.y ?? IMAGE_OFFSET_Y,
            width,
            height,
            fileId,
            status: "saved",
        }]);
        api.updateScene({
            elements: [...api.getSceneElements(), ...newElements],
        });
    };
}
