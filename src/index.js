import fs from 'fs/promises';
import path from 'path';

import {processFolder} from './processFolder.js';

const defaults = {
    breakpoints: [1920, 1440, 1280, 1024, 768, 640, 480, 320],
    imagesCollectionDir: 'img',
    format: 'webp',
    quality: 82,
    inputFormats: ['jpg', 'jpeg', 'png', 'webp', 'avif'],
};

async function isFile(p) {
    const stat = await fs.stat(p);
    return stat.isFile();
}

async function isDir(p) {
    const stat = await fs.stat(p);
    return stat.isDirectory();
}


export async function imagePipeline(options = {}) {
    const settings = {
        ...defaults,
        ...options,
    };

    const root = path.resolve(settings.imagesCollectionDir);

    const stat = await fs.stat(root);

    // =========================
    // CASE 1: INPUT IS FILE
    // =========================
    if (stat.isFile()) {
        const dir = path.dirname(root);
        const fakeFolder = path.join(dir, '_single');

        await fs.mkdir(fakeFolder, { recursive: true });

        return processFolderLikeFile(root, fakeFolder, settings);
    }

    // =========================
    // CASE 2: INPUT IS FOLDER
    // =========================
    const entries = await fs.readdir(root, { withFileTypes: true });

    const folders = [];
    const files = [];

    for (const entry of entries) {
        const fullPath = path.join(root, entry.name);

        if (entry.isDirectory()) {
            folders.push(fullPath);
        } else {
            files.push(fullPath);
        }
    }

    // =========================
    // CASE 3: MIXED MODE
    // =========================
    if (files.length > 0) {
        const mixedFolder = path.join(root, '_mixed');
        await fs.mkdir(mixedFolder, { recursive: true });

        await processFolder(files, settings, mixedFolder);
    }

    // recurse folders
    for (const folder of folders) {
        await processFolder(folder, settings);
    }
}