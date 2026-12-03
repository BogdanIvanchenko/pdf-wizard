# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

- `npm run dev`: Vite dev server on http://localhost:5173 (`.claude/launch.json` has a `dev` config for the preview pane)
- `npm run build`: `tsc --noEmit` and then `vite build` into `dist/`
- `npm run typecheck`: types only
- No test suite yet. Verify changes in the browser. Sample PDFs can be put in `test-files/` (git-ignored); the Vite dev server serves them at `/test-files/<name>.pdf`.

Deploy: pushing to `main` runs `.github/workflows/deploy.yml`, which publishes `dist/` to GitHub Pages. `vite.config.ts` uses `base: './'` so the build works under `/pdf-wizard/`.

## Architecture

Client-only SPA (React 19 + TypeScript). No backend; PDFs never leave the browser. Compression is a UI placeholder (`CompressDialog`); see README "Compression plan".

**Data model (`src/types.ts`)**: Source PDFs (`SourceDoc`) are loaded once and never mutated. The workspace has two panes (`left`/`right`). Each pane is an ordered list of `PageItem`s that *reference* source pages (`docId` + `pageIndex`) or are text-only pages. Merging means appending references, and moving between panes means moving references. Text edits (`TextEdit`) are overlays stored on the page item and are applied only on export.

**Coordinates**: Everything is stored in PDF user space (points, y-up), which pdf-lib draws in directly. `PageView.transform` is the pdf.js viewport matrix at scale 1. Previews and the editor put SVG overlays inside `<g transform="matrix(...)">` so they line up on rotated pages and pages with offset mediaboxes. `src/pdf/geometry.ts` has the helpers.

**Two PDF libraries with distinct roles**:
- `src/pdf/pdfjs.ts` (pdf.js): loading, thumbnails (cached, render queue of 2), text-run positions for the editor. Keeps `PDFDocumentProxy` objects in a module-level map, outside React state. pdf.js resource folders (cmaps, standard_fonts, wasm, iccs) are copied to `/pdfjs/` by `vite-plugin-static-copy`.
- `src/pdf/export.ts` (pdf-lib): builds the output. It is dynamic-imported on Save so it stays out of the initial bundle. It copies all pages of a source in **one** `copyPages` call so shared resources aren't duplicated. When Helvetica can't encode the text, it falls back to DejaVu Sans (lazy-loaded) via fontkit.

**State (`src/state.ts`)**: `useWorkspace` is a reducer with undo/redo. Each `update()` is one undo step, except during a drag: `beginGesture`/`endGesture` collapse a whole drag (including cross-pane moves in `onDragOver`) into a single step. Undo never removes loaded `docs`.

**Text editing (`PageEditor.tsx`)**: True in-place PDF text editing isn't possible here. "Replace" creates a `TextEdit` with a `cover` rect whose background and text colours are sampled from the rendered canvas, then draws the new text over it. The original text remains in the file.

## Gotchas

- pdf.js detaches the buffer passed to `getDocument`. Always pass `bytes.slice()`.
- pdf.js rendering uses `requestAnimationFrame`, so thumbnails stall while the browser tab or preview pane is hidden.
- On Windows the Vite watcher can miss rapid successive writes to the same file. If the dev server serves stale code, `touch` the file.
