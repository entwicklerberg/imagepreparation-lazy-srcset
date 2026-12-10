import fs from 'fs/promises';
import path from 'path';

import {processFolder} from './processFolder.js';
import {loadManifest} from './manifest.js';
import {publishFolder} from './publish.js';
import {validateSettings} from './cli-args.js';

const defaults = {
    breakpoints: [1920, 1440, 1280, 1024, 768, 640, 480, 320],
    imagesCollectionDir: 'img',
    format: 'webp',
    quality: 82,
    inputFormats: ['jpg', 'jpeg', 'png', 'webp', 'avif'],
    publish: false,
};

// Публикация один раз за запуск: манифест из памяти, если есть, иначе с диска.
async function publishOnce(root, settings, manifest) {
    if (!settings.publish) return;

    const { published, errors } = await publishFolder(root, settings, manifest);
    console.log(`Published ${published} variants`);

    if (errors.length > 0) {
        console.error(`Publish errors: ${errors.length}`);
        for (const { hash, message } of errors) {
            console.error(`  ${hash}: ${message}`);
        }
        process.exitCode = 1;
    }
}

// Старые манифесты не хранили format/quality: тогда действовали эти значения.
const LEGACY_FORMAT = 'webp';
const LEGACY_QUALITY = 82;

const HASH_DIR_RE = /^[0-9a-f]{40}$/;

/**
 * Лежит ли `dir` внутри служебной части коллекции. Поднимаемся по ВСЕМ
 * предкам до корня ФС: если у предка есть манифест и следующий сегмент под
 * ним - ключ манифеста или имя из 40 hex, это папка-хеш (или её внутренности).
 * Любой путь с сегментом `.store` отклоняется отдельно.
 */
async function isHashBucketDir(dir) {
    if (dir.split(path.sep).includes('.store')) return true;

    let cur = dir;
    for (;;) {
        const parent = path.dirname(cur);
        if (parent === cur) return false;

        const hasManifest = await fs.access(path.join(parent, '.img-manifest.json')).then(() => true, () => false);
        if (hasManifest) {
            const name = path.basename(cur);
            if (HASH_DIR_RE.test(name)) return true;
            try {
                if (Object.hasOwn((await loadManifest(parent)).files, name)) return true;
            } catch {
                // битый манифест предка не должен блокировать проверку остальных
            }
        }
        cur = parent;
    }
}

/**
 * Сколько записей манифеста не совпадают с текущими settings: другой format
 * или quality, либо в variants нет какой-то ширины из breakpoints.
 */
export function countMismatched(manifest, settings) {
    let count = 0;
    for (const entry of Object.values(manifest.files)) {
        const variants = entry?.variants;
        if (
            !variants
            || (entry.format ?? LEGACY_FORMAT) !== settings.format
            || (entry.quality ?? LEGACY_QUALITY) !== settings.quality
            || settings.breakpoints.some(bp => typeof variants[bp] !== 'string')
        ) {
            count++;
        }
    }
    return count;
}

export async function imagePipeline(options = {}) {
    const settings = {
        ...defaults,
        ...options,
    };
    // Та же валидация, что в CLI; бросает Error. Нормализует quality/format.
    Object.assign(settings, validateSettings(settings));

    const resolved = path.resolve(settings.imagesCollectionDir);

    // Симлинк на файл не разыменовываем и не обрабатываем: rename переместил бы
    // саму ссылку, а чтение шло бы по цели вне коллекции. Симлинк на каталог
    // допустим (root = реальный путь). Для файла realpath только у dirname.
    const lstat = await fs.lstat(resolved);
    let inputPath;
    let stat;
    if (lstat.isSymbolicLink()) {
        const target = await fs.realpath(resolved);
        stat = await fs.stat(target);
        if (!stat.isDirectory()) {
            console.error(`Ошибка: ${resolved} - символическая ссылка на файл; симлинки-файлы не обрабатываются. Укажите реальный файл.`);
            process.exitCode = 1;
            return;
        }
        inputPath = target;
    } else if (lstat.isDirectory()) {
        inputPath = await fs.realpath(resolved);
        stat = await fs.stat(inputPath);
    } else {
        inputPath = path.join(await fs.realpath(path.dirname(resolved)), path.basename(resolved));
        stat = lstat;
    }

    const rejectBucket = dir => {
        console.error(
            `Ошибка: ${dir} находится внутри папки-хеша коллекции (оригинал и варианты фото). `
            + 'Укажите корневую папку коллекции или исходную папку с новыми фото.'
        );
        process.exitCode = 1;
    };

    // =========================
    // CASE 1: INPUT IS FILE
    // =========================
    if (stat.isFile()) {
        const root = path.dirname(inputPath);
        if (await isHashBucketDir(root)) return rejectBucket(root);

        const fileManifest = await processFolder([inputPath], settings, root);
        warnMismatched(fileManifest, settings);
        await publishOnce(root, settings, fileManifest);
        return;
    }

    // =========================
    // CASE 2: INPUT IS FOLDER
    // =========================
    const root = inputPath;
    if (await isHashBucketDir(root)) return rejectBucket(root);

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

    // Ошибка одной подпапки (EACCES, битый манифест) не роняет остальные.
    const failures = [];
    let latest;

    // =========================
    // CASE 3: MIXED MODE (loose files directly in root)
    // =========================
    if (files.length > 0) {
        try {
            latest = await processFolder(files, settings, root);
        } catch (err) {
            failures.push({ target: root, message: err?.message ?? String(err) });
        }
    }

    // recurse folders, outputs still bucket into root
    for (const folder of folders) {
        try {
            latest = await processFolder(folder, settings, root);
        } catch (err) {
            failures.push({ target: folder, message: err?.message ?? String(err) });
        }
    }

    if (failures.length > 0) {
        console.error(`Ошибки обработки папок: ${failures.length}`);
        for (const { target, message } of failures) {
            console.error(`  ${target}: ${message}`);
        }
        process.exitCode = 1;
    }

    warnMismatched(latest ?? manifest, settings);
    await publishOnce(root, settings, latest);
}

// Известные папки-хеши не пересобираются (ограничение дизайна): вместо
// тихого успеха один раз предупреждаем о записях с другими настройками.
function warnMismatched(manifest, settings) {
    const n = countMismatched(manifest, settings);
    if (n > 0) {
        console.warn(`${n} фото обработаны с другими настройками и не пересобраны; для пересборки положите оригинал заново`);
    }
}
