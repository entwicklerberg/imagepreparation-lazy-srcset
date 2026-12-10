import fs from 'fs/promises';
import path from 'path';
import { loadManifest } from './manifest.js';
import { createLimiter } from './limiter.js';
import { FORMATS } from './cli-args.js';

const HASH_RE = /^[0-9a-f]{40}$/;

function casPath(photoDir, hash, format) {
    return path.join(photoDir, '.store', hash.slice(0, 2), hash.slice(2, 4), `${hash}.${format}`);
}

// Опубликованный вариант: `<sha1 из 40 hex>-<ширина из breakpoints>.<format>`.
// Распознаём только такие имена, чтобы пользовательские `hero-640.webp`
// оставались обычными исходниками.
export function isPublishedVariant(fileName, settings) {
    const ext = path.extname(fileName).slice(1).toLowerCase();
    if (ext !== settings.format) return false;

    const base = path.basename(fileName, path.extname(fileName));
    const match = base.match(/^[0-9a-f]{40}-(\d+)$/);

    return !!match && settings.breakpoints.includes(Number(match[1]));
}

async function alreadyLinked(src, dest) {
    try {
        const [srcStat, destStat] = await Promise.all([fs.stat(src), fs.stat(dest)]);
        if (srcStat.dev === destStat.dev) return srcStat.ino === destStat.ino;
        // Разные устройства: жёсткой ссылки быть не может, dest - копия (EXDEV-фолбэк).
        // Копия актуальна, если размер равен и она не старше источника.
        return destStat.size === srcStat.size && destStat.mtimeMs >= srcStat.mtimeMs;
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

// Параллельно (пул 32 задачи); манифест можно передать из памяти, иначе он
// грузится с диска. Битая запись манифеста (нет variants, нет CAS-файла,
// старый формат) не роняет публикацию: запись пропускается, ошибка попадает
// в `errors`. Возвращает `{published, errors}`, где errors: `[{hash, message}]`.
// Exposes CAS-stored variants under the `{hash}-{width}.{format}` siblings
// that lazy-srcset's frontend resolves srcset entries from, written into the
// photo's own hash-bucket folder next to its preserved original
// (`root/<hash>/<hash>.<ext>`). lazy-srcset builds the srcset URL by
// appending `-{width}.{ext}` directly to the literal `data-srcset` path, so
// HTML must reference the image via its hash path, not its original upload
// name.
export async function publishFolder(root, settings, manifest) {
    manifest ??= await loadManifest(root);

    const limiter = createLimiter(32);
    const jobs = [];
    const errors = [];
    let published = 0;

    for (const [hash, entry] of Object.entries(manifest.files)) {
        if (!HASH_RE.test(hash)) {
            errors.push({ hash, message: 'некорректный ключ записи манифеста (ожидается 40 hex)' });
            continue;
        }

        const variants = entry?.variants;
        if (!variants || typeof variants !== 'object') {
            errors.push({ hash, message: 'в записи манифеста нет variants' });
            continue;
        }

        const photoDir = path.join(root, hash);

        // Публикуем то, что записано в манифесте: формат берём из записи,
        // а не из текущих settings (они могли смениться после обработки).
        // Запись без format - старый манифест, прежний дефолт webp.
        const format = entry.format ?? 'webp'; // запись без format - исторический webp
        if (typeof format !== 'string' || !FORMATS.has(format)) {
            errors.push({ hash, message: 'некорректный format в записи манифеста' });
            continue;
        }

        for (const [width, variantHash] of Object.entries(variants)) {
            if (!/^\d+$/.test(width)) {
                errors.push({ hash, message: `некорректная ширина "${width}"` });
                continue;
            }
            if (typeof variantHash !== 'string' || !HASH_RE.test(variantHash)) {
                errors.push({ hash, message: `некорректный хеш варианта ${width}` });
                continue;
            }

            const src = casPath(photoDir, variantHash, format);
            const dest = path.join(photoDir, `${hash}-${width}.${format}`);

            jobs.push(limiter.run(async () => {
                try {
                    await fs.access(src);
                    await linkOrCopy(src, dest);
                    published++;
                } catch (err) {
                    errors.push({
                        hash,
                        message: err.code === 'ENOENT'
                            ? `нет файла ${src} (или папки фото)`
                            : `${width}: ${err.message}`,
                    });
                }
            }));
        }
    }

    await Promise.all(jobs);

    return { published, errors };
}
