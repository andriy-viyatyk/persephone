const contentElement = document.querySelector("[data-testid='file-content']");
const statusElement = document.querySelector("[data-testid='save-status']");

async function loadContent() {
    contentElement.textContent = await persephone.host.getContent();
}

document.querySelector("#save-updated").addEventListener("click", async () => {
    await persephone.host.setContent("fixture-updated");
    await persephone.host.save();
    statusElement.textContent = "saved";
});

// US-2460: a save the user did not start from this page (the test sets this text while the page is hidden).
persephone.host.onContentChange((text) => {
    if (text === "save-now") persephone.host.save();
});

loadContent();
