#!/usr/bin/env node

import { imagePipeline } from '../src/index.js';

const args = process.argv.slice(2);

function getArg(flag, defaultValue) {
    const index = args.indexOf(flag);
    if (index === -1) return defaultValue;
    return args[index + 1];
}

const dir = args[0] || './img';

const format = getArg('--format', 'webp');
const quality = Number(getArg('--quality', 82));

const breakpoints = getArg('--breakpoints', '1920, 1440, 1280, 1024, 768, 640, 480, 320')
    .split(',')
    .map(Number);

const publish = args.includes('--publish');

await imagePipeline({
    imagesCollectionDir: dir,
    format,
    quality,
    breakpoints,
    publish,
}).catch(console.error);