import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";

const marker = path.join(process.env.PERSEPHONE_BOARD_ROOT, "first-attempt.done");
const first = !existsSync(marker);
if (first) writeFileSync(marker, "");
persephone.settings.onChange(() => {});
await persephone.settings.get("mode"); // A round trip after the subscribe request.
await new Promise((resolve) => setTimeout(resolve, 500)); // The renderer installs the subscription.
if (first) process.exit(1);
console.log("restart-fixture ready");
persephone.service.onRequest(() => ({ ok: true }));
