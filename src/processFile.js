import sharp from 'sharp';
import path from 'path';
import { saveToCAS } from "./casStore.js";
import crypto from 'crypto';

export async function processFile(filePath, targetDir, settings, manifest) {
    const fileName = path.basename(filePath);

    const entry = (manifest.files[fileName] ??= { variants: {} });

    const storeDir = path.join(targetDir, '.store');

    let prevHash = null;

    for (const width of settings.breakpoints) {

        const buffer = await sharp(filePath)
            .resize({ width, withoutEnlargement: true })
            .toFormat(settings.format, {
                quality: settings.quality
            })
            .toBuffer();

        const { fileHash } = await saveToCAS(storeDir, buffer, settings.format);

        if (fileHash === prevHash) continue;

        entry.variants[width] = fileHash;

        prevHash = fileHash;
    }

    return entry;
}