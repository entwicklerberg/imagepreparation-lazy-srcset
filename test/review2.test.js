import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import sharp from 'sharp';

import { imagePipeline } from '../src/index.js';
import { loadManifest } from '../src/manifest.js';
import { parseArgs } from '../src/cli-args.js';

const BREAKPOINTS = [200, 100];

const tmpDir = () => fs.mkdtemp(path.join(os.tmpdir(), 'imgprep2-'));
const exists = p => fs.access(p).then(() => true, () => false);
const sha1 = buf => crypto.createHash('sha1').update(buf).digest('hex');
const makeJpeg = (w, h, color) =>
    sharp({ create: { width: w, height: h, channels: 3, background: color } }).jpeg().toBuffer();

const run = (dir, extra = {}) =>
    imagePipeline({ imagesCollectionDir: dir, breakpoints: BREAKPOINTS, format: 'webp', quality: 80, publish: true, ...extra });

// Перехват консоли и exitCode; возвращает собранные сообщения.
async function capture(fn) {
    const prevExit = process.exitCode;
    const orig = { error: console.error, warn: console.warn, log: console.log };
    const out = { errors: [], warns: [] };
    console.error = (...a) => out.errors.push(a.join(' '));
    console.warn = (...a) => out.warns.push(a.join(' '));
    console.log = () => {};
    try {
        process.exitCode = 0;
        await fn();
        out.exitCode = process.exitCode;
        return out;
    } finally {
        Object.assign(console, orig);
        process.exitCode = prevExit ?? 0;
    }
}

// ---------- parseArgs ----------

test('parseArgs: каталог в любой позиции, флаги со значением не принимаются за каталог', () => {
    assert.equal(parseArgs(['--format', 'avif', './photos']).dir, './photos');
    assert.equal(parseArgs(['--format', 'avif', './photos']).format, 'avif');
    assert.equal(parseArgs(['--publish', './photos']).dir, './photos');
    assert.equal(parseArgs(['--publish', './photos']).publish, true);
    assert.equal(parseArgs(['./photos', '--quality', '70', '--publish']).quality, 70);
    assert.equal(parseArgs(['--quality=70']).quality, 70);
    assert.deepEqual(parseArgs([]), {
        dir: './img', format: 'webp', quality: 82, breakpoints: [1920, 1440, 1280, 1024, 768, 640, 480, 320], publish: false,
    });
    assert.deepEqual(parseArgs(['--breakpoints', '300, 100', 'x']).breakpoints, [300, 100]);
});

test('parseArgs: --format нормализуется и проверяется по белому списку', () => {
    assert.equal(parseArgs(['--format', 'WEBP']).format, 'webp');
    assert.equal(parseArgs(['--format', 'JPG']).format, 'jpeg');
    assert.equal(parseArgs(['--format', 'png']).format, 'png');
    assert.throws(() => parseArgs(['--format', 'gif']), /--format/);
    assert.throws(() => parseArgs(['--format', '../x']), /--format/);
});

test('parseArgs: пропущенное значение и мусор дают понятную ошибку', () => {
    assert.throws(() => parseArgs(['./photos', '--format']), /--format.*нет значения/);
    assert.throws(() => parseArgs(['--format', '--publish']), /--format.*нет значения/);
    assert.throws(() => parseArgs(['--quality']), /--quality.*нет значения/);
    assert.throws(() => parseArgs(['--breakpoints']), /--breakpoints.*нет значения/);
    assert.throws(() => parseArgs(['--quality', '0']), /--quality/);
    assert.throws(() => parseArgs(['--quality', '1.5']), /--quality/);
    assert.throws(() => parseArgs(['--breakpoints', '100,abc']), /--breakpoints/);
    assert.throws(() => parseArgs(['--nope']), /неизвестный флаг/);
    assert.throws(() => parseArgs(['a', 'b']), /лишний аргумент/);
});

// ---------- publish ----------

test('publish после смены format не даёт ошибок и публикует то, что в записи', async () => {
    const dir = await tmpDir();
    const src = await makeJpeg(300, 200, { r: 9, g: 9, b: 200 });
    await fs.writeFile(path.join(dir, 'a.jpg'), src);
    await run(dir);

    const bucket = sha1(src);
    await fs.rm(path.join(dir, bucket, `${bucket}-200.webp`));

    const out = await capture(() => run(dir, { format: 'avif', quality: 50, breakpoints: [200, 100, 50] }));
    assert.equal(out.exitCode, 0);
    assert.deepEqual(out.errors, []);
    assert.equal(out.warns.length, 1, 'ровно одно предупреждение');
    assert.match(out.warns[0], /1 фото обработаны с другими настройками и не пересобраны/);
    assert.ok(await exists(path.join(dir, bucket, `${bucket}-200.webp`)));
    assert.equal(await exists(path.join(dir, bucket, `${bucket}-200.avif`)), false);
});

// ---------- вход внутри папки-хеша ----------

test('вход внутри папки-хеша отклоняется, файлы не двигаются', async () => {
    const dir = await tmpDir();
    const src = await makeJpeg(300, 200, { r: 1, g: 200, b: 1 });
    await fs.writeFile(path.join(dir, 'a.jpg'), src);
    await run(dir);

    const bucket = sha1(src);
    const bucketDir = path.join(dir, bucket);
    const before = (await fs.readdir(bucketDir)).sort();

    for (const input of [bucketDir, path.join(bucketDir, `${bucket}.jpg`)]) {
        const out = await capture(() => run(input));
        assert.equal(out.exitCode, 1, input);
        assert.match(out.errors.join('\n'), /папки-хеша/);
    }

    assert.deepEqual((await fs.readdir(bucketDir)).sort(), before);
    assert.ok(await exists(path.join(bucketDir, `${bucket}.jpg`)));
});

// ---------- ошибка в подпапке ----------

test('подпапка без прав не роняет остальные: ошибка сообщена, exitCode 1, publish выполнен', {
    skip: process.platform === 'win32' || (process.getuid && process.getuid() === 0),
}, async () => {
    const dir = await tmpDir();
    const locked = path.join(dir, 'locked');
    const open = path.join(dir, 'open');
    await fs.mkdir(locked);
    await fs.mkdir(open);
    await fs.writeFile(path.join(locked, 'x.jpg'), await makeJpeg(300, 200, { r: 5, g: 5, b: 5 }));
    const good = await makeJpeg(300, 200, { r: 100, g: 5, b: 5 });
    await fs.writeFile(path.join(open, 'y.jpg'), good);

    await fs.chmod(locked, 0o000);
    let out;
    try {
        out = await capture(() => run(dir));
    } finally {
        await fs.chmod(locked, 0o755);
    }

    assert.equal(out.exitCode, 1);
    assert.ok(out.errors.join('\n').includes(locked));

    const bucket = sha1(good);
    assert.ok((await loadManifest(dir)).files[bucket]);
    assert.ok(await exists(path.join(dir, bucket, `${bucket}-200.webp`)), 'publish выполнен');
});

// ---------- регистр расширения ----------

test('.JPG и .jpg с теми же байтами дают один оригинал в нижнем регистре', async () => {
    const dir = await tmpDir();
    const src = await makeJpeg(300, 200, { r: 50, g: 60, b: 70 });
    await fs.writeFile(path.join(dir, 'A.JPG'), src);
    await fs.writeFile(path.join(dir, 'b.jpg'), src);

    const out = await capture(() => run(dir));
    assert.equal(out.exitCode, 0);

    const bucket = sha1(src);
    const originals = (await fs.readdir(path.join(dir, bucket))).filter(n => /\.jpe?g$/i.test(n));
    assert.deepEqual(originals, [`${bucket}.jpg`]);
});
