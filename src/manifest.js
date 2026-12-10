import fs from 'fs/promises';
import path from 'path';
import crypto from 'crypto';

/**
 * Читает `<root>/.img-manifest.json`. Пустой манифест возвращается только
 * если файла нет (ENOENT). Битый JSON или другая ошибка чтения
 * пробрасывается с указанием пути к файлу.
 */
export async function loadManifest(root) {
    const file = path.join(root, '.img-manifest.json');

    let raw;
    try {
        raw = await fs.readFile(file, 'utf-8');
    } catch (err) {
        if (err.code === 'ENOENT') return { files: {} };
        throw new Error(`Не удалось прочитать манифест ${file}: ${err.message}`, { cause: err });
    }

    let parsed;
    try {
        parsed = JSON.parse(raw);
    } catch (err) {
        throw new Error(`Манифест повреждён (невалидный JSON): ${file}: ${err.message}`, { cause: err });
    }

    if (!parsed || typeof parsed !== 'object' || !parsed.files || typeof parsed.files !== 'object') {
        throw new Error(`Манифест повреждён (нет объекта "files"): ${file}`);
    }

    return parsed;
}

/**
 * Сохраняет манифест компактным JSON, атомарно (tmp + rename).
 */
export async function saveManifest(root, manifest) {
    const file = path.join(root, '.img-manifest.json');
    const tmp = `${file}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;

    try {
        await fs.writeFile(tmp, JSON.stringify(manifest));
        await fs.rename(tmp, file);
    } catch (err) {
        await fs.rm(tmp, { force: true });
        throw err;
    }
}
