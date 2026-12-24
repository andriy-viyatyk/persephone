import { PagesModel } from "./pages/PagesModel";
import { setFrontPages } from "./dialogs/agent-visibility";

/**
 * The pages singleton — manages all open pages (tabs) in the current window.
 * Available as `app.pages` after bootstrap.
 */
export const pages = new PagesModel();

// Dialogs and toasts that name no page are hidden from agents while a user's private page is in front.
setFrontPages(() => pages.state.get().pages.filter((page) => pages.query.isPageVisible(page.id)));

