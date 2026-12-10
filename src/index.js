import fs from 'fs/promises';
import path from 'path';

import {processFolder} from './processFolder.js';
import {loadManifest} from './manifest.js';

const defaults = {
    breakpoints: [1920, 1440, 1280, 1024, 768, 640, 480, 320],
    imagesCollectionDir: 'img',
    format: 'webp',
    quality: 82,
    inputFormats: ['jpg', 'jpeg', 'png', 'webp', 'avif'],
    publish: false,
};

export async function imagePipeline(options = {}) {
    const settings = {
        ...defaults,
        ...options,
    };

    const inputPath = path.resolve(settings.imagesCollectionDir);

    const stat = await fs.stat(inputPath);

    // =========================
    // CASE 1: INPUT IS FILE
    // =========================
    if (stat.isFile()) {
        return processFolder([inputPath], settings, path.dirname(inputPath));
    }

    // =========================
    // CASE 2: INPUT IS FOLDER
    // =========================
    const root = inputPath;

    // Per-photo hash-bucket folders live directly in `root` too; skip them
    // when looking for subfolders to recurse into, so they're not mistaken
    // for source folders on the next run.
    const manifest = await loadManifest(root);
    const knownBuckets = new Set(Object.keys(manifest.files));

    const entries = await fs.readdir(root, { withFileTypes: true });

    const folders = [];
    const files = [];

    for (const entry of entries) {
        const fullPath = path.join(root, entry.name);

        if (entry.isDirectory()) {
            if (entry.name.startsWith('_') || knownBuckets.has(entry.name)) continue;
            folders.push(fullPath);
        } else {
            files.push(fullPath);
        }
    }

    // =========================
    // CASE 3: MIXED MODE (loose files directly in root)
    // =========================
    if (files.length > 0) {
        await processFolder(files, settings, root);
    }

    // recurse folders, outputs still bucket into root
    for (const folder of folders) {
        await processFolder(folder, settings, root);
    }
}