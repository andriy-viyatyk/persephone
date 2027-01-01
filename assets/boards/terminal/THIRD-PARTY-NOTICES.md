# Third-party notices

The browser runtime is built from these pinned packages. The exact direct and transitive versions are recorded in `lib/VERSION.txt` and `package-lock.json`. License texts are copied into `lib/` by `npm run build`.

| Package | Version | License file |
|---|---:|---|
| `@xterm/xterm` | 6.0.0 | `lib/LICENSE-xterm` |
| `@xterm/addon-fit` | 0.11.0 | `lib/LICENSE-addon-fit` |
| `@xterm/addon-webgl` | 0.19.0 | `lib/LICENSE-addon-webgl` |
| `@xterm/addon-search` | 0.16.0 | `lib/LICENSE-addon-search` |
| `@xterm/addon-web-links` | 0.12.0 | `lib/LICENSE-addon-web-links` |
| `@xterm/addon-unicode11` | 0.9.0 | `lib/LICENSE-addon-unicode11` |

The browser build uses esbuild 0.28.2 as a development tool; esbuild is not shipped in the board runtime. Rebuild with `node scripts/build-terminal-lib.mjs` from the Persephone repository root.

The controls around the terminal are persephone-ui-kit (MIT, `lib/ui-kit/LICENSE.txt`, version in `lib/ui-kit/VERSION.txt`).
