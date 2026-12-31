import { existsSync } from "node:fs";

// Persephone's UI is built from the source of persephone-ui-kit, a git submodule in `ui-kit/`.
if (!existsSync(new URL("../../ui-kit/vite.aliases.ts", import.meta.url))) {
    console.error("The folder ui-kit/ is empty: it is a git submodule. Run this once in the repository:\n\n    git submodule update --init\n");
    process.exit(1);
}
