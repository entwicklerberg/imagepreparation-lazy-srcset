import fs from 'fs/promises';
import path from 'path';
import crypto from 'crypto';

function hash(buffer) {
    return crypto.createHash('sha1').update(buffer).digest('hex');
}

function getPath(storeDir, hash, format) {
    const dir1 = hash.slice(0, 2);
    const dir2 = hash.slice(2, 4);

    return path.join(storeDir, dir1, dir2, `${hash}.${format}`);
}

export async function saveToCAS(storeDir, buffer, format) {
    const fileHash = hash(buffer);
    const filePath = getPath(storeDir, fileHash, format);

    try {
        await fs.access(filePath);
        return { fileHash, filePath, cached: true };
    } catch {}

    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, buffer);

    return { fileHash, filePath, cached: false };
}