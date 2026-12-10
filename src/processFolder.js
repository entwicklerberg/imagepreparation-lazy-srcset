import fs from 'fs/promises';
import path from 'path';
import crypto from 'crypto';
import {processFile} from './processFile.js';
import os from 'os';
import {createLimiter} from './limiter.js';
import {getPath} from './casStore.js';
import {loadManifest, saveManifest} from './manifest.js';
import {createProgress} from "./progress.js";
import {isPublishedVariant} from './publish.js';
import {FORMATS} from './cli-args.js';

const HASH_RE = /^[0-9a-f]{40}$/;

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

/**
 * Уже ли фото обработано: в манифесте есть запись, в ней есть все ширины из
 * settings.breakpoints и все CAS-файлы реально лежат на диске.
 */
async function isAlreadyProcessed(manifest, bucket, photoDir, settings) {
    if (!HASH_RE.test(bucket) || !FORMATS.has(settings.format)) return false;
    const entry = manifest.files[bucket];
    const variants = entry?.variants;
    if (!variants) return false;
    // Нет полей format/quality (старая запись) или они не совпадают: перекодировать.
    if (entry.format !== settings.format || entry.quality !== settings.quality) return false;

    const hashes = [];
    for (const bp of settings.breakpoints) {
        const h = variants[bp];
        // Непроверенный хеш в путь не идёт: запись считается необработанной.
        if (typeof h !== 'string' || !HASH_RE.test(h)) return false;
        hashes.push(h);
    }

    const storeDir = path.join(photoDir, '.store');
    const checks = await Promise.all([...new Set(hashes)].map(h =>
        fs.access(getPath(storeDir, h, settings.format)).then(() => true, () => false)
    ));

    return checks.every(Boolean);
}

/**
 * `folderPath` - либо список исходных файлов (режимы mixed/single), либо
 * папка для сканирования. `manifestRoot` - всегда верхняя папка коллекции:
 * там лежит общий манифест и создаётся рабочая папка `<hash>/`.
 *
 * Параллельность: фиксированный пул `os.availableParallelism()`. Уже
 * обработанные фото (см. isAlreadyProcessed, учитывает format и quality) не перекодируются, исходник всё
 * равно переносится в `<bucket>/<bucket><ext>` (rename перезаписывает).
 * Ошибка одного файла не роняет запуск: ошибки собираются, манифест
 * сохраняется всегда, в конце они печатаются в stderr и ставится
 * `process.exitCode = 1`. Файл, упавший на середине, в манифест не попадает.
 */
export async function processFolder(folderPath, settings, manifestRoot) {
    const isFileList = Array.isArray(folderPath);
    const root = manifestRoot;

    if (!FORMATS.has(settings.format)) {
        throw new Error(`недопустимый format "${settings.format}"`);
    }

    const manifest = await loadManifest(root);

    const limiter = createLimiter(os.availableParallelism());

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
    const errors = [];

    try {
        await Promise.all(
            images.map(file =>
                limiter.run(async () => {
                    try {
                        const buffer = await fs.readFile(file);
                        const bucket = hashBuffer(buffer);
                        const photoDir = path.join(root, bucket);

                        await fs.mkdir(photoDir, { recursive: true });

                        if (!(await isAlreadyProcessed(manifest, bucket, photoDir, settings))) {
                            await processFile(buffer, photoDir, settings, manifest, bucket);
                        }

                        // Оригинал сохраняется (а не удаляется) как источник
                        // для будущих инкрементальных пересборок.
                        const originalDest = path.join(photoDir, `${bucket}${path.extname(file).toLowerCase()}`);
                        await moveOrCopy(file, originalDest);
                    } catch (err) {
                        errors.push({ file, message: err?.message ?? String(err) });
                    } finally {
                        progress.tick();
                    }
                })
            )
        );
    } finally {
        await saveManifest(root, manifest);
    }

    console.log(`Done: ${images.length - errors.length} file(s)`);

    if (errors.length > 0) {
        console.error(`Errors: ${errors.length}`);
        for (const { file, message } of errors) {
            console.error(`  ${file}: ${message}`);
        }
        process.exitCode = 1;
    }

    // Публикация выполняется один раз в imagePipeline; отдаём актуальный манифест.
    return manifest;
}
