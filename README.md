# PDF Wizard

A web app for working with PDF files: reorder, remove, edit and add pages, merge files, and compare two PDFs side by side. **Everything runs in the browser.** Files are never uploaded, so it works on modest PCs and the hosting is free.

## Features

| Feature | How |
| --- | --- |
| Reorder pages | Drag and drop thumbnails |
| Remove pages | Trash icon on a page (hover), or **Remove all** (–) in the top bar, which can be undone from the snack bar |
| Edit text on a page | Click a page. Click existing text to replace it, or use **Add text**. Shift+click selects several boxes; drag to move them (hold Shift to keep the move horizontal or vertical) with red alignment guides. Hover **?** in the editor for help |
| Name a page | Type a name in the field at the top left of the page editor. It shows under the thumbnail (names stay in the app; they aren't written into the saved PDF) |
| Add a text-only page | **Text page** button. Long text continues onto extra pages |
| Merge PDFs | **Add PDF** (or drop several files) to append their pages, then **Save PDF** |
| Compare two PDFs | **Compare PDFs** opens a split view. Drag pages between the two sides to move them, or use the arrow icon to copy |
| Sign a page | Pen icon on a page (hover), or **Sign** in the page editor. Type your name in a handwriting style, draw it, or upload a photo or scan (the paper is removed). Click on the page to place it; drag to move, drag a corner to resize, arrow keys to nudge. Signatures and initials are kept in this browser for reuse |
| Undo / redo | Toolbar buttons, Ctrl+Z / Ctrl+Y |
| Compress | Top-bar button, placeholder ("coming soon"), see [Compression plan](#compression-plan) |

**About text editing:** PDFs don't store editable paragraphs. "Replace text" paints a rectangle in the background colour over the original text and writes the new text on top. The original text is **hidden, not deleted**: it can still be selected or copied from the saved PDF. Don't rely on this to redact sensitive information.

**About signing:** a signature is an image of your handwriting placed on the page (a simple electronic signature, like Acrobat Fill & Sign or Preview). It is not a certificate-based digital signature, so it doesn't prove who signed or that the file wasn't changed afterwards. Saved signatures live in the browser's `localStorage` for this site. On GitHub Pages every project of the same account shares one origin (`<user>.github.io`), so other Pages sites of that account could read them; use your own domain if that matters, or remove saved signatures from the Sign menu (×).

## Tech stack

- **Vite + React + TypeScript**: a static single-page app with no server.
- **pdf.js** (`pdfjs-dist`) renders pages and finds text positions, in a Web Worker so the UI stays responsive.
- **pdf-lib** builds the output PDF (copying pages, drawing edits, creating text pages). It is loaded only when you click Save.
- **@dnd-kit** handles drag and drop, including between the two panes.
- Non-Latin text (Cyrillic, Greek, symbols) is written with an embedded DejaVu Sans font. It is downloaded only when needed.

## Development

Requires Node.js 20+.

```powershell
npm install
npm run dev        # http://localhost:5173
npm run build      # type-check + production build into dist/
npm run preview    # serve the production build locally
```

## Hosting

The app is deployed to **GitHub Pages** by [.github/workflows/deploy.yml](.github/workflows/deploy.yml) on every push to `main`. It is free for public repositories.
In the repository settings, *Settings → Pages → Source* must be set to **GitHub Actions**.

Because the build is static with relative paths (`base: './'`), the same `dist/` folder also works on Cloudflare Pages, Netlify or Vercel. Use build command `npm run build` and output directory `dist`.

## Compression plan

Good compression (re-encoding images, subsetting fonts, removing duplicate objects) is done best by Ghostscript or qpdf/pikepdf, which need a server. Options, cheapest first:

1. **In the browser (free):** downsample and re-encode images with canvas + pdf-lib. No server is needed, but it is slow on weak PCs for large files and the results are weaker than Ghostscript.
2. **Google Cloud Run (likely $0):** a small Docker container (Python + pikepdf/Ghostscript) that runs only when called. The monthly free tier (2M requests and ~180k vCPU-seconds) covers thousands of compressions. A billing account (card) is required.
3. **Hetzner VPS (~€4–5/month):** always on, with predictable cost and full control.
4. **Render:** a free instance sleeps after 15 minutes idle (about 1 minute to wake) and has only 512 MB RAM. The always-on Starter plan is about $7/month.

Note that Ghostscript is AGPL-licensed. That is fine for this open-source repo, but matters if the code ever becomes closed-source.
