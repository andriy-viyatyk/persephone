/** Drive a tab drag between two windows with scripted DOM drag events. */

const tabSelector = (id) => JSON.stringify(`[data-name="page-tab"][data-page-id="${id}"]`);

/** Run in the source window; returns the drag data for `dropOnTab`. */
export const startDrag = (id) => `
    const tab = document.querySelector(${tabSelector(id)});
    const dataTransfer = new DataTransfer();
    tab.dispatchEvent(new DragEvent("dragstart", { bubbles: true, cancelable: true, dataTransfer }));
    window.__tabDrag = { tab, dataTransfer };
    return dataTransfer.getData("application/persephone-tab");`;

/** Run in the source window after the drop: ends the drag without a detach. */
export const endDragOverSource = `
    const { tab, dataTransfer } = window.__tabDrag;
    tab.dispatchEvent(new DragEvent("dragend", { bubbles: true, dataTransfer,
        clientX: window.innerWidth / 2, clientY: window.innerHeight / 2 }));
    delete window.__tabDrag;
    return true;`;

/** Run in the target window. */
export const dropOnTab = (targetId, data) => `
    const dataTransfer = new DataTransfer();
    dataTransfer.setData("application/persephone-tab", ${JSON.stringify(data)});
    document.querySelector(${tabSelector(targetId)})
        .dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer }));
    return true;`;

export const dragData = (value) => typeof value === "string" ? value : JSON.stringify(value);
