import fs from 'fs/promises';
import path from 'path';
import crypto from 'crypto';

function hash(buffer) {
    return crypto.createHash('sha1').update(buffer).digest('hex');
}

/**
 * Путь файла в хранилище: `storeDir/<h[0:2]>/<h[2:4]>/<hash>.<format>`.
 */
export function getPath(storeDir, hash, format) {
    const dir1 = hash.slice(0, 2);
    const dir2 = hash.slice(2, 4);

    return path.join(storeDir, dir1, dir2, `${hash}.${format}`);
}

/**
 * Сохраняет буфер в CAS. Запись атомарная: сначала во временный файл
 * `<path>.<pid>.<rand>.tmp`, затем rename. Параллельная запись одного хеша
 * безопасна (содержимое одинаково, rename перезаписывает атомарно).
 */
export async function saveToCAS(storeDir, buffer, format) {
    const fileHash = hash(buffer);
    const filePath = getPath(storeDir, fileHash, format);

    try {
        await fs.access(filePath);
        return { fileHash, filePath, cached: true };
    } catch {}

    await fs.mkdir(path.dirname(filePath), { recursive: true });

    const tmpPath = `${filePath}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;

    try {
        await fs.writeFile(tmpPath, buffer);
        await fs.rename(tmpPath, filePath);
    } catch (err) {
        await fs.rm(tmpPath, { force: true });
        throw err;
    }

    return { fileHash, filePath, cached: false };
}
