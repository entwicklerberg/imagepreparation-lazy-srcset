import fs from 'fs/promises';
import path from 'path';
import { loadManifest } from './manifest.js';

function casPath(photoDir, hash, format) {
    return path.join(photoDir, '.store', hash.slice(0, 2), hash.slice(2, 4), `${hash}.${format}`);
}

// Published variants (`name-{width}.{format}`) are recognized so any left
// over from before originals were stored in per-photo hash-bucket folders
// don't get rescanned as new source images.
export function isPublishedVariant(fileName, settings) {
    const ext = path.extname(fileName).slice(1).toLowerCase();
    if (ext !== settings.format) return false;

    const base = path.basename(fileName, path.extname(fileName));
    const match = base.match(/-(\d+)$/);

    return !!match && settings.breakpoints.includes(Number(match[1]));
}

async function alreadyLinked(src, dest) {
    try {
        const [srcStat, destStat] = await Promise.all([fs.stat(src), fs.stat(dest)]);
        return srcStat.dev === destStat.dev && srcStat.ino === destStat.ino;
    } catch {
        return false;
    }
}

async function linkOrCopy(src, dest) {
    // Re-linking an already-correct destination still removes and recreates
    // its directory entry, which bumps the containing folder's mtime even
    // though nothing actually changed — touching every untouched photo's
    // folder on every `--publish` run instead of just the new one. Skip it
    // when `dest` already points at the same inode as `src`.
    if (await alreadyLinked(src, dest)) return;

    await fs.rm(dest, { force: true });

    try {
        await fs.link(src, dest);
    } catch (err) {
        if (err.code !== 'EXDEV') throw err;
        await fs.copyFile(src, dest);
    }
}

// Exposes CAS-stored variants under the `{hash}-{width}.{format}` siblings
// that lazy-srcset's frontend resolves srcset entries from, written into the
// photo's own hash-bucket folder next to its preserved original
// (`root/<hash>/<hash>.<ext>`). lazy-srcset builds the srcset URL by
// appending `-{width}.{ext}` directly to the literal `data-srcset` path, so
// HTML must reference the image via its hash path, not its original upload
// name — the manifest is keyed by that same hash, so there's nothing else to
// look up.
export async function publishFolder(root, settings) {
    const manifest = await loadManifest(root);
    let published = 0;

    for (const [hash, entry] of Object.entries(manifest.files)) {
        const photoDir = path.join(root, hash);

        for (const [width, variantHash] of Object.entries(entry.variants)) {
            const src = casPath(photoDir, variantHash, settings.format);
            const dest = path.join(photoDir, `${hash}-${width}.${settings.format}`);

            await linkOrCopy(src, dest);
            published++;
        }
    }

    return published;
}