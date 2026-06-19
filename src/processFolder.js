import fs from 'fs/promises';
import path from 'path';
import {processFile} from './processFile.js';
import {createAdaptiveLimiter} from './adaptiveConcurrency.js';
import {loadManifest, saveManifest} from './manifest.js';
import {createProgress} from "./progress.js";


export async function processFolder(folderPath, settings, targetDir) {
    const isFileList = Array.isArray(folderPath);
    const root = targetDir ?? (isFileList ? settings.imagesCollectionDir : folderPath);

    const manifest = await loadManifest(root);

    const limiter = createAdaptiveLimiter(2, {
        min: 1,
        max: 6,
        highWater: 5,
        lowWater: 1,
    });

    let images;

    if (isFileList) {
        images = folderPath.filter(file =>
            settings.inputFormats.includes(path.extname(file).slice(1).toLowerCase())
        );
    } else {
        const entries = await fs.readdir(folderPath, { withFileTypes: true });

        images = entries
            .filter(entry => entry.isFile())
            .filter(entry => settings.inputFormats.includes(path.extname(entry.name).slice(1).toLowerCase()))
            .map(entry => path.join(folderPath, entry.name));
    }

    const progress = createProgress(images.length);

    await Promise.all(
        images.map(file =>
            limiter.run(async () => {
                const photoName = path.basename(file, path.extname(file));
                const photoDir = path.join(root, photoName);

                await fs.mkdir(photoDir, { recursive: true });

                await processFile(file, photoDir, settings, manifest);
                progress.tick();
            })
        )
    );

    await saveManifest(root, manifest);

    console.log(`Done folder: ${path.basename(root)}`);
}