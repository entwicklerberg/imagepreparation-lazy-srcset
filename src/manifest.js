import fs from 'fs/promises';
import path from 'path';

export async function loadManifest(root) {
    const file = path.join(root, '.img-manifest.json');

    try {
        const raw = await fs.readFile(file, 'utf-8');
        return JSON.parse(raw);
    } catch {
        return { files: {} };
    }
}

export async function saveManifest(root, manifest) {
    const file = path.join(root, '.img-manifest.json');

    await fs.writeFile(file, JSON.stringify(manifest, null, 2));
}