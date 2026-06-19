export function createAdaptiveLimiter(initial = 2, options = {}) {
    const {
        min = 1,
        max = 8,
        step = 1,
        highWater = 8,   // очередь растёт → увеличиваем concurrency
        lowWater = 2,    // очередь пустая → уменьшаем
    } = options;

    let concurrency = initial;
    let active = 0;
    let queue = [];

    function adjust() {
        const queueSize = queue.length;

        // 🔼 если очередь растёт — увеличиваем
        if (queueSize > highWater && concurrency < max) {
            concurrency += step;
        }

        // 🔽 если очередь маленькая — уменьшаем
        if (queueSize < lowWater && concurrency > min) {
            concurrency -= step;
        }
    }

    async function run(task) {
        return new Promise((resolve, reject) => {
            queue.push({ task, resolve, reject });
            next();
        });
    }

    function next() {
        adjust();

        while (active < concurrency && queue.length > 0) {
            const { task, resolve, reject } = queue.shift();

            active++;

            task()
                .then(resolve)
                .catch(reject)
                .finally(() => {
                    active--;
                    next();
                });
        }
    }

    return { run, getConcurrency: () => concurrency };
}