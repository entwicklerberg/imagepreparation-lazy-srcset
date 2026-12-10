import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import sharp from 'sharp';

import { imagePipeline } from '../src/index.js';
import { loadManifest, saveManifest } from '../src/manifest.js';
import { saveToCAS, getPath } from '../src/casStore.js';
import { createLimiter } from '../src/limiter.js';

const BREAKPOINTS = [200, 100, 50];

async function tmpDir() {
    return fs.mkdtemp(path.join(os.tmpdir(), 'imgprep-'));
}

async function makeJpeg(width, height, color) {
    return sharp({ create: { width, height, channels: 3, background: color } }).jpeg().toBuffer();
}

function run(dir, extra = {}) {
    return imagePipeline({
        imagesCollectionDir: dir,
        breakpoints: BREAKPOINTS,
        format: 'webp',
        quality: 80,
        publish: true,
        ...extra,
    });
}

async function exists(p) {
    return fs.access(p).then(() => true, () => false);
}

function sha1(buf) {
    return crypto.createHash('sha1').update(buf).digest('hex');
}

for (const [name, width] of [['меньше самого узкого breakpoint', 40], ['между breakpoints', 150]]) {
    test(`(a) маленькое фото (${name}): записи и опубликованные файлы для всех breakpoints`, async () => {
        const dir = await tmpDir();
        const src = await makeJpeg(width, 30, { r: 200, g: 50, b: 50 });
        await fs.writeFile(path.join(dir, 'photo.jpg'), src);

        await run(dir);

        const bucket = sha1(src);
        const manifest = await loadManifest(dir);
        const variants = manifest.files[bucket].variants;

        assert.deepEqual(Object.keys(variants).map(Number).sort((x, y) => x - y), [...BREAKPOINTS].sort((x, y) => x - y));

        for (const bp of BREAKPOINTS) {
            // байты те же, что давал прежний алгоритм (resize + withoutEnlargement на каждый breakpoint)
            const expected = await sharp(src).resize({ width: bp, withoutEnlargement: true }).toFormat('webp', { quality: 80 }).toBuffer();
            assert.equal(variants[bp], sha1(expected), `хеш для ${bp}`);
            assert.ok(await exists(path.join(dir, bucket, `${bucket}-${bp}.webp`)), `опубликован ${bp}`);
        }
        assert.ok(await exists(path.join(dir, bucket, `${bucket}.jpg`)), 'оригинал сохранён');
        assert.equal(await exists(path.join(dir, 'photo.jpg')), false);
    });
}

test('(b) повторный запуск на тех же байтах не перекодирует и не падает', async () => {
    const dir = await tmpDir();
    const src = await makeJpeg(300, 200, { r: 10, g: 120, b: 200 });
    await fs.writeFile(path.join(dir, 'a.jpg'), src);
    await run(dir);

    const bucket = sha1(src);
    const manifest = await loadManifest(dir);

    // Подменяем варианты на фиктивные, но существующие на диске CAS-файлы.
    // Если запуск пропускает файл, манифест останется фиктивным;
    // при перекодировании в нём снова появятся настоящие хеши.
    const fake = {};
    for (const bp of BREAKPOINTS) {
        const h = sha1(`fake-${bp}`);
        const p = getPath(path.join(dir, bucket, '.store'), h, 'webp');
        await fs.mkdir(path.dirname(p), { recursive: true });
        await fs.writeFile(p, 'x');
        fake[bp] = h;
    }
    const real = { ...manifest.files[bucket].variants };
    manifest.files[bucket].variants = fake;
    assert.equal(manifest.files[bucket].format, 'webp');
    assert.equal(manifest.files[bucket].quality, 80);
    await saveManifest(dir, manifest);

    // тот же файл загружен повторно под другим именем
    await fs.writeFile(path.join(dir, 'b.jpg'), src);
    await run(dir);

    assert.deepEqual((await loadManifest(dir)).files[bucket].variants, fake, 'перекодирования не было');
    assert.ok(await exists(path.join(dir, bucket, `${bucket}.jpg`)));
    assert.equal(await exists(path.join(dir, 'b.jpg')), false);

    // Если CAS-файла нет на диске, фото обрабатывается заново.
    await fs.rm(getPath(path.join(dir, bucket, '.store'), fake[BREAKPOINTS[0]], 'webp'));
    await fs.writeFile(path.join(dir, 'c.jpg'), src);
    await run(dir);
    assert.deepEqual((await loadManifest(dir)).files[bucket].variants, real);
});

test('(c) битый файл рядом с нормальным: нормальный обработан, манифест сохранён, exitCode 1', async () => {
    const dir = await tmpDir();
    const good = await makeJpeg(300, 200, { r: 0, g: 200, b: 0 });
    await fs.writeFile(path.join(dir, 'good.jpg'), good);
    await fs.writeFile(path.join(dir, 'bad.jpg'), 'это не картинка');

    const prevExit = process.exitCode;
    const origError = console.error;
    console.error = () => {};
    try {
        process.exitCode = 0;
        await run(dir);
        assert.equal(process.exitCode, 1);
    } finally {
        console.error = origError;
        process.exitCode = prevExit ?? 0;
    }

    const manifest = await loadManifest(dir);
    assert.deepEqual(Object.keys(manifest.files), [sha1(good)]);
    assert.ok(await exists(path.join(dir, 'bad.jpg')), 'битый файл остался на месте');
    assert.ok(await exists(path.join(dir, sha1(good), `${sha1(good)}-200.webp`)));
});

test('(d) битый .img-manifest.json даёт ошибку, а не пустой манифест', async () => {
    const dir = await tmpDir();
    await fs.writeFile(path.join(dir, '.img-manifest.json'), '{ not json');
    await assert.rejects(() => loadManifest(dir), /\.img-manifest\.json/);

    // отсутствие файла - это пустой манифест
    const empty = await tmpDir();
    assert.deepEqual(await loadManifest(empty), { files: {} });
});

test('(e) casStore: два параллельных saveToCAS одного буфера', async () => {
    const dir = await tmpDir();
    const buf = crypto.randomBytes(100000);
    const results = await Promise.all(Array.from({ length: 8 }, () => saveToCAS(dir, buf, 'webp')));

    assert.equal(new Set(results.map(r => r.fileHash)).size, 1);
    assert.deepEqual(await fs.readFile(results[0].filePath), buf);

    const left = (await fs.readdir(path.dirname(results[0].filePath))).filter(n => n.endsWith('.tmp'));
    assert.deepEqual(left, []);
});

test('(f) limiter не превышает заданную параллельность', async () => {
    const limiter = createLimiter(3);
    let active = 0;
    let max = 0;
    let done = 0;

    await Promise.all(Array.from({ length: 20 }, () => limiter.run(async () => {
        active++;
        max = Math.max(max, active);
        await new Promise(r => setTimeout(r, 5));
        active--;
        done++;
    })));

    assert.equal(done, 20);
    assert.equal(max, 3);
});

async function silenceErrors(fn) {
    const prevExit = process.exitCode;
    const origError = console.error;
    const messages = [];
    console.error = (...a) => messages.push(a.join(' '));
    try {
        process.exitCode = 0;
        await fn();
        return { exitCode: process.exitCode, messages };
    } finally {
        console.error = origError;
        process.exitCode = prevExit ?? 0;
    }
}

test('(g) два файла с одинаковыми байтами в одном батче: одна запись, один оригинал, без ошибок', async () => {
    const dir = await tmpDir();
    const src = await makeJpeg(300, 200, { r: 90, g: 90, b: 10 });
    await fs.writeFile(path.join(dir, 'one.jpg'), src);
    await fs.writeFile(path.join(dir, 'two.jpg'), src);

    const { exitCode, messages } = await silenceErrors(() => run(dir));
    assert.equal(exitCode, 0);
    assert.deepEqual(messages, []);

    const bucket = sha1(src);
    assert.deepEqual(Object.keys((await loadManifest(dir)).files), [bucket]);
    const originals = (await fs.readdir(path.join(dir, bucket))).filter(n => n.endsWith('.jpg'));
    assert.deepEqual(originals, [`${bucket}.jpg`]);
    assert.equal(await exists(path.join(dir, 'one.jpg')), false);
    assert.equal(await exists(path.join(dir, 'two.jpg')), false);
});

test('(h) --publish с записью манифеста без CAS-файла: не падает, остальные опубликованы, ошибка сообщена', async () => {
    const dir = await tmpDir();
    const good = await makeJpeg(300, 200, { r: 1, g: 2, b: 3 });
    await fs.writeFile(path.join(dir, 'good.jpg'), good);

    const manifest = await loadManifest(dir);
    const ghost = sha1('ghost');
    manifest.files[ghost] = { format: 'webp', quality: 80, variants: { 200: sha1('nofile') } };
    manifest.files[sha1('old')] = {}; // старый формат: нет variants
    await saveManifest(dir, manifest);

    const { exitCode, messages } = await silenceErrors(() => run(dir));
    assert.equal(exitCode, 1);
    assert.ok(messages.some(m => m.includes(ghost)), 'ошибка про ghost сообщена');
    assert.ok(messages.some(m => m.includes(sha1('old'))), 'ошибка про запись без variants');

    const bucket = sha1(good);
    for (const bp of BREAKPOINTS) {
        assert.ok(await exists(path.join(dir, bucket, `${bucket}-${bp}.webp`)));
    }
});

test('(i) исходник name-640.webp обрабатывается как обычный', async () => {
    const dir = await tmpDir();
    const src = await sharp({ create: { width: 300, height: 200, channels: 3, background: { r: 5, g: 5, b: 200 } } }).webp().toBuffer();
    await fs.writeFile(path.join(dir, 'hero-640.webp'), src);

    await run(dir, { breakpoints: [640, 320] });

    const bucket = sha1(src);
    assert.ok((await loadManifest(dir)).files[bucket]);
    assert.equal(await exists(path.join(dir, 'hero-640.webp')), false);
    assert.ok(await exists(path.join(dir, bucket, `${bucket}.webp`)));
});

test('(j) смена quality перекодирует', async () => {
    const dir = await tmpDir();
    const src = await makeJpeg(300, 200, { r: 200, g: 100, b: 50 });
    await fs.writeFile(path.join(dir, 'a.jpg'), src);
    await run(dir, { quality: 80 });

    const bucket = sha1(src);
    const before = (await loadManifest(dir)).files[bucket];
    assert.equal(before.quality, 80);

    await fs.writeFile(path.join(dir, 'a2.jpg'), src);
    await run(dir, { quality: 30 });

    const after = (await loadManifest(dir)).files[bucket];
    assert.equal(after.quality, 30);
    assert.notDeepEqual(after.variants, before.variants);
});
