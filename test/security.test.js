import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import sharp from 'sharp';

import { imagePipeline } from '../src/index.js';
import { loadManifest, saveManifest } from '../src/manifest.js';
import { publishFolder } from '../src/publish.js';
import { parseArgs, validateSettings } from '../src/cli-args.js';

const BREAKPOINTS = [200, 100];

const tmpDir = () => fs.mkdtemp(path.join(os.tmpdir(), 'imgsec-'));
const exists = p => fs.access(p).then(() => true, () => false);
const sha1 = buf => crypto.createHash('sha1').update(buf).digest('hex');
const makeJpeg = (w, h, color) =>
    sharp({ create: { width: w, height: h, channels: 3, background: color } }).jpeg().toBuffer();
const run = (dir, extra = {}) =>
    imagePipeline({ imagesCollectionDir: dir, breakpoints: BREAKPOINTS, format: 'webp', quality: 80, publish: true, ...extra });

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

// ---------- пути из манифеста ----------

test('publishFolder: ключ ../../outside и variantHash с .. не создают файлов вне коллекции', async () => {
    const base = await tmpDir();
    const root = path.join(base, 'coll');
    await fs.mkdir(root);
    const good = 'a'.repeat(40);
    await fs.mkdir(path.join(base, 'outside'));
    await fs.mkdir(path.join(root, good));

    const manifest = {
        files: {
            '../../outside': { format: 'webp', variants: { 200: good } },
            [good]: {
                format: 'webp',
                variants: { 200: '../../../../etc/passwd', '../x': good, 100: '..' },
            },
            ['b'.repeat(40)]: { format: '../evil', variants: { 200: good } },
        },
    };

    const { published, errors } = await publishFolder(root, { format: 'webp' }, manifest);

    assert.equal(published, 0);
    assert.ok(errors.length >= 5, JSON.stringify(errors));
    assert.ok(errors.some(e => e.hash === '../../outside'));
    assert.deepEqual(await fs.readdir(path.join(base, 'outside')), []);
    assert.deepEqual((await fs.readdir(base)).sort(), ['coll', 'outside']);
    assert.deepEqual(await fs.readdir(path.join(root, good)), []);
});

test('publishFolder: settings.format вне белого списка даёт ошибку, а не путь', async () => {
    const root = await tmpDir();
    const h = 'c'.repeat(40);
    const { published, errors } = await publishFolder(root, { format: 'a/b' }, { files: { [h]: { variants: { 200: h } } } });
    assert.equal(published, 0);
    assert.equal(errors.length, 1);
});

test('imagePipeline: манифест с ../../outside не создаёт файлов вне коллекции, ошибка сообщена', async () => {
    const base = await tmpDir();
    const root = path.join(base, 'coll');
    await fs.mkdir(root);
    await saveManifest(root, { files: { '../../outside': { format: 'webp', variants: { 200: '..' } } } });

    const out = await capture(() => run(root));
    assert.equal(out.exitCode, 1);
    assert.match(out.errors.join('\n'), /\.\.\/\.\.\/outside/);
    assert.deepEqual((await fs.readdir(base)).sort(), ['coll']);
});

test('processFolder: variantHash с .. в записи не читается, фото перекодируется', async () => {
    const root = await tmpDir();
    const src = await makeJpeg(300, 200, { r: 3, g: 3, b: 3 });
    await fs.writeFile(path.join(root, 'a.jpg'), src);
    const bucket = sha1(src);
    await saveManifest(root, {
        files: { [bucket]: { format: 'webp', quality: 80, variants: { 200: '..', 100: '..' } } },
    });

    const out = await capture(() => run(root, { publish: false }));
    assert.equal(out.exitCode, 0);
    const entry = (await loadManifest(root)).files[bucket];
    assert.match(entry.variants[200], /^[0-9a-f]{40}$/);
    assert.match(entry.variants[100], /^[0-9a-f]{40}$/);
});

// ---------- .store и предки ----------

test('вход внутри .store отклоняется, файлы не двигаются', async () => {
    const dir = await tmpDir();
    const src = await makeJpeg(300, 200, { r: 1, g: 100, b: 1 });
    await fs.writeFile(path.join(dir, 'a.jpg'), src);
    await run(dir);

    const bucket = sha1(src);
    const store = path.join(dir, bucket, '.store');
    const [ab] = await fs.readdir(store);
    const [cd] = await fs.readdir(path.join(store, ab));
    const inner = path.join(store, ab, cd);
    const stray = path.join(inner, 'stray.jpg');
    await fs.writeFile(stray, await makeJpeg(50, 50, { r: 9, g: 9, b: 9 }));
    const before = (await fs.readdir(inner)).sort();

    for (const input of [inner, stray]) {
        const out = await capture(() => run(input));
        assert.equal(out.exitCode, 1, input);
        assert.match(out.errors.join('\n'), /папки-хеша/);
    }

    assert.deepEqual((await fs.readdir(inner)).sort(), before);
    assert.ok(await exists(stray));
});

test('вход глубоко под папкой-хешем (не прямой потомок) отклоняется', async () => {
    const dir = await tmpDir();
    const src = await makeJpeg(300, 200, { r: 7, g: 70, b: 7 });
    await fs.writeFile(path.join(dir, 'a.jpg'), src);
    await run(dir);

    const bucket = sha1(src);
    const deep = path.join(dir, bucket, 'sub', 'deeper');
    await fs.mkdir(deep, { recursive: true });
    await fs.writeFile(path.join(deep, 'x.jpg'), await makeJpeg(50, 50, { r: 1, g: 2, b: 3 }));

    const out = await capture(() => run(deep));
    assert.equal(out.exitCode, 1);
    assert.ok(await exists(path.join(deep, 'x.jpg')));
});

// ---------- parseArgs ----------

test('parseArgs: всё после -- позиционное', () => {
    assert.equal(parseArgs(['--', '--weird']).dir, '--weird');
    assert.equal(parseArgs(['--quality', '70', '--', '-x']).dir, '-x');
    assert.equal(parseArgs(['--', '--publish']).publish, false);
    assert.throws(() => parseArgs(['--', 'a', 'b']), /лишний аргумент/);
});

test('parseArgs: повтор флага с разным значением - ошибка, с тем же - нет', () => {
    assert.throws(() => parseArgs(['--quality', '70', '--quality', '80']), /повторён/);
    assert.throws(() => parseArgs(['--format=png', '--format', 'avif']), /повторён/);
    assert.equal(parseArgs(['--quality', '70', '--quality=70']).quality, 70);
});

// ---------- imagePipeline: валидация настроек ----------

test('validateSettings: приведение и отказ', () => {
    assert.deepEqual(validateSettings({ format: 'JPG', quality: '82', breakpoints: [100, '200'] }),
        { format: 'jpeg', quality: 82, breakpoints: [100, 200] });
    assert.throws(() => validateSettings({ format: 'webp', quality: 101, breakpoints: [1] }), /quality/);
    assert.throws(() => validateSettings({ format: 'webp', quality: 80, breakpoints: [0] }), /breakpoints/);
    assert.throws(() => validateSettings({ format: 'webp', quality: 80, breakpoints: [1.5] }), /breakpoints/);
    assert.throws(() => validateSettings({ format: 'webp', quality: 80, breakpoints: [] }), /breakpoints/);
});

test("imagePipeline({quality:'82'}) не перекодирует при повторном запуске", async () => {
    const dir = await tmpDir();
    const src = await makeJpeg(300, 200, { r: 40, g: 40, b: 200 });
    await fs.writeFile(path.join(dir, 'a.jpg'), src);
    await run(dir, { quality: '82' });

    const bucket = sha1(src);
    const m = await loadManifest(dir);
    assert.equal(m.files[bucket].quality, 82);

    // Подмена варианта на существующий CAS-файл: перекодирование вернуло бы настоящий хеш.
    const real = m.files[bucket].variants[100];
    const fake = 'f'.repeat(40);
    const sd = path.join(dir, bucket, '.store');
    const from = path.join(sd, real.slice(0, 2), real.slice(2, 4), `${real}.webp`);
    const to = path.join(sd, fake.slice(0, 2), fake.slice(2, 4), `${fake}.webp`);
    await fs.mkdir(path.dirname(to), { recursive: true });
    await fs.copyFile(from, to);
    m.files[bucket].variants[100] = fake;
    await saveManifest(dir, m);

    await run(dir, { quality: '82' });
    assert.equal((await loadManifest(dir)).files[bucket].variants[100], fake);
});

test("imagePipeline({format:'a/b'}) и неверные quality/breakpoints бросают", async () => {
    const dir = await tmpDir();
    await assert.rejects(imagePipeline({ imagesCollectionDir: dir, format: 'a/b' }), /format/);
    await assert.rejects(imagePipeline({ imagesCollectionDir: dir, quality: 'abc' }), /quality/);
    await assert.rejects(imagePipeline({ imagesCollectionDir: dir, quality: 500 }), /quality/);
    await assert.rejects(imagePipeline({ imagesCollectionDir: dir, breakpoints: [-1] }), /breakpoints/);
});

// ---------- симлинки и legacy-записи ----------

test('вход - симлинк на файл вне коллекции: отклоняется, цель и коллекция не тронуты', async () => {
    const base = await tmpDir();
    const coll = path.join(base, 'coll');
    const photos = path.join(base, 'photos');
    await fs.mkdir(coll);
    await fs.mkdir(photos);
    await fs.writeFile(path.join(photos, 'x.jpg'), await makeJpeg(300, 200, { r: 5, g: 5, b: 50 }));
    await fs.symlink(path.join(photos, 'x.jpg'), path.join(coll, 'new.jpg'));

    const out = await capture(() => run(path.join(coll, 'new.jpg')));
    assert.equal(out.exitCode, 1);
    assert.match(out.errors.join('\n'), /символическая ссылка/);
    assert.deepEqual(await fs.readdir(photos), ['x.jpg']);
    assert.deepEqual(await fs.readdir(coll), ['new.jpg']);
    assert.ok((await fs.lstat(path.join(coll, 'new.jpg'))).isSymbolicLink());
});

test('вход - файл в папке-симлинке: root = реальный путь, обработка работает', async () => {
    const base = await tmpDir();
    const real = path.join(base, 'real');
    await fs.mkdir(real);
    const link = path.join(base, 'link');
    await fs.symlink(real, link);
    const src = await makeJpeg(300, 200, { r: 9, g: 80, b: 9 });
    await fs.writeFile(path.join(real, 'a.jpg'), src);

    const out = await capture(() => run(path.join(link, 'a.jpg'), { publish: false }));
    assert.equal(out.exitCode, 0);
    assert.ok(await exists(path.join(real, '.img-manifest.json')));
    assert.ok(await exists(path.join(real, sha1(src), `${sha1(src)}.jpg`)));
});

test('вход - симлинк на папку коллекции: root = реальный путь', async () => {
    const base = await tmpDir();
    const real = path.join(base, 'real');
    await fs.mkdir(real);
    const link = path.join(base, 'link');
    await fs.symlink(real, link);
    const src = await makeJpeg(300, 200, { r: 90, g: 9, b: 9 });
    await fs.writeFile(path.join(real, 'a.jpg'), src);

    const out = await capture(() => run(link, { publish: false }));
    assert.equal(out.exitCode, 0);
    assert.ok(await exists(path.join(real, sha1(src), `${sha1(src)}.jpg`)));
    assert.deepEqual((await fs.readdir(base)).sort(), ['link', 'real']);
});

test('publishFolder: запись без format публикуется как webp при settings.format avif', async () => {
    const root = await tmpDir();
    const h = 'd'.repeat(40);
    const v = 'e'.repeat(40);
    const store = path.join(root, h, '.store', 'ee', 'ee');
    await fs.mkdir(store, { recursive: true });
    await fs.writeFile(path.join(store, `${v}.webp`), 'x');

    const { published, errors } = await publishFolder(root, { format: 'avif' }, { files: { [h]: { variants: { 200: v } } } });
    assert.deepEqual(errors, []);
    assert.equal(published, 1);
    assert.ok(await exists(path.join(root, h, `${h}-200.webp`)));
});

test('старый манифест без format/quality: нет предупреждения при дефолтных настройках', async () => {
    const dir = await tmpDir();
    const h = 'a1'.repeat(20);
    const v = 'b2'.repeat(20);
    const bps = [1920, 1440, 1280, 1024, 768, 640, 480, 320];
    await saveManifest(dir, { files: { [h]: { variants: Object.fromEntries(bps.map(b => [b, v])) } } });

    const out = await capture(() => imagePipeline({ imagesCollectionDir: dir }));
    assert.equal(out.warns.length, 0, out.warns.join('\n'));
});
