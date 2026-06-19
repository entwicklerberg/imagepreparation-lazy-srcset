export function createProgress(total) {
    let done = 0;
    const start = Date.now();

    function render() {
        const percent = Math.round((done / total) * 100);

        const size = 20;
        const filled = Math.round((done / total) * size);
        const empty = size - filled;

        const bar =
            '█'.repeat(filled) +
            '░'.repeat(empty);

        const elapsed = (Date.now() - start) / 1000;

        const speed = done / elapsed || 0; // защита от /0

        const eta = speed
            ? ((total - done) / speed).toFixed(1)
            : '∞';

        process.stdout.write(
            `\r[${bar}] ${percent}% ETA: ${eta}s (${done}/${total})`
        );
    }

    function tick() {
        done++;
        render();

        if (done === total) {
            process.stdout.write('\n');
        }
    }

    return { tick };
}