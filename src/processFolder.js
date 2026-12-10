import fs from 'fs/promises';
import path from 'path';
import crypto from 'crypto';
import {processFile} from './processFile.js';
import {createAdaptiveLimiter} from './adaptiveConcurrency.js';
import {loadManifest, saveManifest} from './manifest.js';
import {createProgress} from "./progress.js";
import {publishFolder, isPublishedVariant} from './publish.js';

// Buckets each photo's working folder under a hash of its own content, so
// identical photos uploaded under different names collapse into the same
// folder (consistent with the content-addressing casStore.js already does
// for resized variants), and per-photo folders fan out instead of piling
// thousands of entries directly into the manifest root.
function hashBuffer(buffer) {
    return crypto.createHash('sha1').update(buffer).digest('hex');
}

async function moveOrCopy(src, dest) {
    try {
        await fs.rename(src, dest);
    } catch (err) {
        if (err.code !== 'EXDEV') throw err;
        await fs.copyFile(src, dest);
        await fs.rm(src, { force: true });
    }
}

// `folderPath` is either a list of source files to process (mixed/single
// modes) or a folder to scan for source files. `manifestRoot` is always the
// top-level images collection dir: that's where the shared manifest lives
// and where each photo's `<hash>/` working folder is created, regardless of
// which folder the source file was found in.
export async function processFolder(folderPath, settings, manifestRoot) {
    const isFileList = Array.isArray(folderPath);
    const root = manifestRoot;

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
            && !isPublishedVariant(path.basename(file), settings)
        );
    } else {
        const entries = await fs.readdir(folderPath, { withFileTypes: true });

        images = entries
            .filter(entry => entry.isFile())
            .filter(entry => settings.inputFormats.includes(path.extname(entry.name).slice(1).toLowerCase()))
            .filter(entry => !isPublishedVariant(entry.name, settings))
            .map(entry => path.join(folderPath, entry.name));
    }

    const progress = createProgress(images.length);

    await Promise.all(
        images.map(file =>
            limiter.run(async () => {
                const buffer = await fs.readFile(file);
                const bucket = hashBuffer(buffer);
                const photoDir = path.join(root, bucket);

                await fs.mkdir(photoDir, { recursive: true });

                await processFile(file, photoDir, settings, manifest, bucket);

                // Original is kept (renamed to the bucket hash) rather than
                // deleted, so it survives as the source for future incremental
                // rebuilds.
                const originalDest = path.join(photoDir, `${bucket}${path.extname(file)}`);
                await moveOrCopy(file, originalDest);

                progress.tick();
            })
        )
    );

    await saveManifest(root, manifest);

    if (settings.publish) {
        const published = await publishFolder(root, settings);
        console.log(`Published ${published} variants`);
    }

    console.log(`Done: ${images.length} file(s)`);
}