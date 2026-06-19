# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project overview

`imagepreparation-lazy-srcset` is a Node.js (ESM) library + CLI that prepares a folder of source images for the `lazy-srcset` frontend pattern: it resizes each image to a set of responsive breakpoints, re-encodes to a target format (default `webp`), and writes the results into a content-addressable store, while tracking what's already been processed via a per-folder JSON manifest.

## Commands

- Build (minify `src/index.js` into `dist/`): `npm run build`
- Run the CLI directly: `node bin/cli.js <imagesDir> [--format webp] [--quality 82] [--breakpoints 1920,1440,...]`
- Run via the installed bin name (once linked/installed): `image-preparation <imagesDir>`

There is no test suite, lint config, or type checker configured in this repo yet.

## Architecture

The pipeline flows top-down through `src/`:

- **`src/index.js`** — exports `imagePipeline(options)`, the library entry point used by `bin/cli.js`. Merges `options` over `defaults` (breakpoints, `imagesCollectionDir`, `format`, `quality`, `inputFormats`), then resolves `imagesCollectionDir` and branches:
  - input is a single file → processed into a sibling `_single` folder.
  - input is a folder containing loose image files directly inside it (mixed with subfolders) → those loose files are moved into processing as a `_mixed` folder.
  - subfolders of the input dir are each processed independently and recursively via `processFolder`.

- **`src/processFolder.js`** — per-folder orchestrator. Loads that folder's manifest (`manifest.js`), filters directory entries by extension against `settings.inputFormats`, builds an adaptive concurrency limiter (`adaptiveConcurrency.js`), then runs `processFile` over every image in parallel through the limiter while reporting progress (`progress.js`). Saves the updated manifest when done.

- **`src/processFile.js`** — for one image, iterates `settings.breakpoints` (widths), uses `sharp` to resize (`withoutEnlargement: true`) and re-encode to `settings.format`/`settings.quality`, then hands the resulting buffer to the CAS store. If a resized variant hashes identically to the previous breakpoint's variant (e.g. downscaling stopped changing the image), it reuses that hash instead of duplicating storage. Results are recorded into `manifest.files[fileName].variants[width] = fileHash`.

- **`src/casStore.js`** — content-addressable storage: sha1-hashes the buffer, stores it at `storeDir/<hash[0:2]>/<hash[2:4]>/<hash>.<format>` (a `.store` directory inside the processed folder), skipping the write if that hash already exists on disk.

- **`src/manifest.js`** — reads/writes `<folder>/.img-manifest.json`, the durable record mapping each source filename to its generated `{width: hash}` variants. This is what lets re-runs skip redoing identical work (in combination with the CAS store).

- **`src/adaptiveConcurrency.js`** — `createAdaptiveLimiter(initial, {min, max, highWater, lowWater})`: a small hand-rolled task queue that grows/shrinks concurrency based on queue depth instead of using a fixed-size pool.

- **`src/progress.js`** — terminal progress bar (`createProgress(total)` / `.tick()`) printing percent, ETA, and a block-character bar to stdout.

- **`bin/cli.js`** — CLI wrapper. Parses positional `<dir>` (default `./img`) plus `--format`, `--quality`, `--breakpoints` (comma-separated widths) and calls `imagePipeline`.

## Notes on current state

- This is an early/in-progress package (empty `README.md`; see `readmy.txt` for the author's own running notes/roadmap in Russian — planned next steps are manifest versioning (v1→v2), a garbage collector for stale `.store` entries, and incremental rebuilds that skip unchanged files).
- `package.json`'s `main`/`exports`/`files` point at `dist/lazy-srcset.min.js`, but `npm run build` (terser) currently outputs to `dist/imagePreparation.min.js` — these filenames don't match; check which one is current before relying on the published entry point.