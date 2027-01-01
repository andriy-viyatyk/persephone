import { defineConfig, Plugin } from 'vite';
import monacoEditorPlugin from 'vite-plugin-monaco-editor-esm';
import electronRenderer from 'vite-plugin-electron-renderer';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { aliases as uiKit } from './ui-kit/vite.aliases';

const INLINE_HASHES_TOKEN = "'inline-script-hashes'";

/**
 * Replaces INLINE_HASHES_TOKEN in index.html's CSP with a 'sha256-…' source for every inline
 * <script> in the final HTML, so the main window needs no 'unsafe-inline'. Runs last ('post'),
 * after vite-plugin-monaco-editor-esm has injected its MonacoEnvironment script, in dev and build.
 */
function inlineScriptHashesPlugin(): Plugin {
  return {
    name: 'inline-script-hashes',
    transformIndexHtml: {
      order: 'post',
      handler(html, context) {
        if (/audio\.html$/.test(context.filename)) {
          // The Monaco plugin injects a worker bootstrap into every HTML entry, but the
          // privileged audio renderer has no editor and intentionally permits no inline script.
          return html.replace(/<script>self\["MonacoEnvironment"\][\s\S]*?<\/script>\s*/i, '');
        }
        if (!html.includes(INLINE_HASHES_TOKEN)) return html;
        const hashes = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)]
          // The browser hashes the script text after HTML parsing, which turns CRLF and lone CR into
          // LF; hash the same text, or a CRLF checkout of index.html blocks its inline scripts.
          .map((match) => `'sha256-${crypto.createHash('sha256').update(match[1].replace(/\r\n?/g, '\n'), 'utf8').digest('base64')}'`);
        if (!html.includes(INLINE_HASHES_TOKEN)) throw new Error('index.html CSP is missing the inline-script-hashes token');
        return html.replace(INLINE_HASHES_TOKEN, hashes.join(' '));
      },
    },
  };
}

/**
 * Vite plugin that copies .d.ts files from src/renderer/api/types/ to assets/editor-types/
 * and generates _imports.txt listing all type files for Monaco IntelliSense.
 *
 * Runs on dev server start, on build, and watches for changes in dev mode.
 */
function editorTypesPlugin(): Plugin {
  const srcDir = path.resolve(__dirname, 'src/renderer/api/types');
  const destDir = path.resolve(__dirname, 'assets/editor-types');

  function syncTypes() {
    if (!fs.existsSync(srcDir)) return;

    // Copy all .d.ts files from api/types/ to assets/editor-types/
    const srcFiles = fs.readdirSync(srcDir).filter(f => f.endsWith('.d.ts'));
    for (const file of srcFiles) {
      fs.copyFileSync(path.join(srcDir, file), path.join(destDir, file));
    }

    // Generate _imports.txt from ALL .d.ts files in destination
    // (includes both copied files and manually maintained ones like page.d.ts)
    const allFiles = fs.readdirSync(destDir)
      .filter(f => f.endsWith('.d.ts'))
      .sort();

    // Put index.d.ts last since it imports the others
    const idx = allFiles.indexOf('index.d.ts');
    if (idx !== -1) {
      allFiles.splice(idx, 1);
      allFiles.push('index.d.ts');
    }

    fs.writeFileSync(path.join(destDir, '_imports.txt'), allFiles.join('\n') + '\n');
  }

  return {
    name: 'editor-types',

    // Runs on both dev and build
    buildStart() {
      syncTypes();
    },

    // Watch for changes in dev mode
    configureServer(server) {
      server.watcher.add(srcDir);
      server.watcher.on('change', (changedPath) => {
        if (changedPath.startsWith(srcDir) && changedPath.endsWith('.d.ts')) {
          syncTypes();
        }
      });
      server.watcher.on('add', (addedPath) => {
        if (addedPath.startsWith(srcDir) && addedPath.endsWith('.d.ts')) {
          syncTypes();
        }
      });
    },
  };
}

export default defineConfig({
  // The renderer runs with nodeIntegration, so `process.env` is the real environment. A
  // browser-target build otherwise replaces `process.env` with `{}`, which made every read
  // undefined in the packaged app only: the language loader's APPDATA path threw at module
  // load and left a blank window, the saved language and custom themes were never read, and
  // MCP Inspector spawned stdio servers with an empty environment. Vite's own, more specific
  // `process.env.NODE_ENV` replacement still applies. The optional chain matters for Web Workers
  // (the microphone cleaning worker): they have no `process`, and in dev Vite injects this
  // define into every worker module, so a plain `globalThis.process.env` threw on load.
  define: {
    'process.env': 'globalThis.process?.env',
  },
  // Pin a dedicated dev-server port (Vite's default 5173 conflicts with another
  // local React app whose redirect URI is locked to that port in its app
  // registration). strictPort fails fast instead of hopping to 5174+, so the
  // URL stays deterministic.
  server: {
    // A second checkout, such as a git worktree, needs its own port.
    port: Number(process.env.PERSEPHONE_DEV_PORT) || 5273,
    strictPort: true,
    watch: {
      // Cargo build output must not be watched. A `cargo build` running while the
      // dev server is up churns thousands of files and briefly locks the build-script
      // executables it is writing; chokidar then fails to watch one with EBUSY, and
      // that error is emitted on the FSWatcher rather than swallowed — which takes
      // the whole dev server (and therefore Persephone) down mid-session:
      //   Error: EBUSY: resource busy or locked, watch
      //     'snip-tool/target/release/build/serde-<hash>/build_script_build-<hash>.exe'
      // None of these trees is an import source, so watching them buys nothing.
      // `release/` is electron-builder's output and churns the same way.
      //
      // A bundled board's generated `lib/` is the same story: `npm run build-board-lib`
      // deletes the tree and rewrites it, and chokidar hits the same EBUSY on a file it
      // is mid-replace. Nothing under it is an import source either — the main process
      // serves those files from disk over `board://`, so the renderer never imports
      // them and watching them cannot trigger anything useful.
      //
      // `doc/` is the same: developer docs are never imported, but agents (Codex) create and
      // rewrite task documents there while the dev server runs, and a file that is still locked
      // by the writer fails the watch with the same EBUSY.
      //
      // `assets/vendor/` holds large third-party binaries (ONNX models, WASM runtimes) that are
      // copied in while the dev server runs; a multi-megabyte file still being written fails the
      // watch with EBUSY and kills the dev server. They change only when a dependency is updated,
      // and a module imported from there still bundles without being watched.
      //
      // `integration-test/` holds the UI test runner, its tests and the test instance's profile.
      // None of it is imported. Chokidar keeps an open handle on each folder it watches, and on
      // Windows a folder with an open handle cannot finish being deleted. A test that renames a
      // fixture folder and then deletes it left that folder stuck in "delete pending" until the
      // dev server exited, and every later profile reset failed on it with EPERM.
      ignored: [
        '**/integration-test/**',
        '**/doc/**',
        '**/assets/vendor/**',
        '**/snip-tool/target/**',
        '**/mneme/target/**',
        '**/launcher/target/**',
        '**/release/**',
        '**/assets/boards/*/lib/**',
        // Generated at every start by scripts/lib/ui-kit-assets.mjs.
        '**/assets/ui-kit/**',
        '**/assets/guides/agents/ui-kit/**',
        // Of the submodule only the source of the packages is imported.
        '**/ui-kit/{apps,dev,docs,scripts,node_modules}/**',
        '**/ui-kit/packages/*/{dist,docs,node_modules}/**',
      ],
    },
  },
  // The packages of persephone-ui-kit by name, straight from their source in the submodule. tsconfig.json has the same names.
  resolve: { alias: uiKit },
  optimizeDeps: {
    // Scope the dependency scanner to the real renderer entry.
    //
    // Left to itself the scanner crawls the whole project root, which now includes a bundled
    // board's committed `lib/` — files that are never imported by the renderer and are served to
    // the board frame over `board://`. They carry bare specifiers (`clsx`, `@radix-ui/react-tabs`,
    // …) that the board page resolves through its own <script type="importmap">, but the scanner
    // has no import map, cannot resolve them, and then gives up on the WHOLE scan:
    //   (!) Failed to run dependency scan. Skipping dependency pre-bundling.
    // That disables pre-bundling for every dependency in the app, not just the board's — and it
    // only reproduces on a cold start, because a warm `node_modules/.vite/deps` hides it.
    entries: ["index.html", "audio.html"],
  },
  plugins: [
    editorTypesPlugin(),
    monacoEditorPlugin({
      languageWorkers: ['typescript', 'editorWorkerService', 'json', 'html'],
    }),
    inlineScriptHashesPlugin(),
    // The renderer runs with nodeIntegration, so Node builtins (buffer, stream,
    // fs, path, …) and `electron` must resolve to the real runtime modules via
    // require() — not Vite's browser-external stubs (which broke iconv-lite /
    // safer-buffer under Vite 8). Electron Forge's plugin-vite did this before
    // the decoupling; this plugin restores it for both dev and prod.
    electronRenderer(),
  ],
  build: {
    target: 'esnext',
  },
});
