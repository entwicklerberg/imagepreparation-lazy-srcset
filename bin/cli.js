#!/usr/bin/env node

import { imagePipeline } from '../src/index.js';
import { parseArgs } from '../src/cli-args.js';

async function main() {
    let opts;
    try {
        opts = parseArgs(process.argv.slice(2));
    } catch (err) {
        console.error(`Ошибка: ${err.message}`);
        process.exitCode = 1;
        return;
    }

    try {
        await imagePipeline({
            imagesCollectionDir: opts.dir,
            format: opts.format,
            quality: opts.quality,
            breakpoints: opts.breakpoints,
            publish: opts.publish,
        });
    } catch (err) {
        console.error(err);
        process.exitCode = 1;
    }
}

await main();
