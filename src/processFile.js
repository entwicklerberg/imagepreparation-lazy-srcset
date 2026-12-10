import sharp from 'sharp';
import path from 'path';
import { saveToCAS } from "./casStore.js";

// sharp сам многопоточный, а кэш libvips для разовых файлов только держит память.
sharp.cache(false);

/**
 * Обрабатывает одно изображение (передаётся Buffer исходника, уже
 * прочитанный вызывающим для хеша). Метаданные читаются один раз.
 * Breakpoints с шириной >= ширины оригинала кодируются ОДИН раз (в ширине
 * оригинала), остальные ссылаются на тот же хеш; уникальные ширины
 * кодируются параллельно. В `variants` попадает КАЖДЫЙ breakpoint, даже если
 * хеш совпал с соседним (иначе после --publish не будет файла
 * `<hash>-<width>.<format>`).
 *
 * Запись в манифест делается только после успеха всех вариантов, поэтому
 * упавший файл не оставляет частичной записи.
 */
export async function processFile(buffer, targetDir, settings, manifest, bucket) {
    const storeDir = path.join(targetDir, '.store');

    const { width: origWidth } = await sharp(buffer).metadata();

    // Уникальные ширины кодирования: breakpoints < оригинала как есть,
    // все остальные схлопываются в одну (ширина оригинала).
    const encodeWidths = new Set();
    for (const bp of settings.breakpoints) {
        encodeWidths.add(bp >= origWidth ? origWidth : bp);
    }

    const hashByWidth = new Map();

    await Promise.all([...encodeWidths].map(async (width) => {
        const out = await sharp(buffer)
            .resize({ width, withoutEnlargement: true })
            .toFormat(settings.format, {
                quality: settings.quality
            })
            .toBuffer();

        const { fileHash } = await saveToCAS(storeDir, out, settings.format);
        hashByWidth.set(width, fileHash);
    }));

    const variants = {};
    for (const bp of settings.breakpoints) {
        variants[bp] = hashByWidth.get(bp >= origWidth ? origWidth : bp);
    }

    // Варианты старого формата не переносим: их CAS-файлов в новом формате нет.
    const prev = manifest.files[bucket];
    const sameFormat = prev?.format === settings.format;

    const entry = (manifest.files[bucket] = {
        ...prev,
        format: settings.format,
        quality: settings.quality,
        variants: { ...(sameFormat ? prev.variants : {}), ...variants },
    });

    return entry;
}
