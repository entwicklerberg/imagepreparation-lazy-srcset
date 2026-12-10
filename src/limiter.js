import os from 'os';

/**
 * Простой пул с фиксированной параллельностью.
 * Очередь реализована связным списком: постановка и извлечение за O(1)
 * (без Array.shift в цикле).
 *
 * @param {number} [n=os.availableParallelism()] максимум одновременно выполняемых задач
 * @returns {{ run: (task: () => Promise<any>) => Promise<any> }}
 */
export function createLimiter(n = os.availableParallelism()) {
    const limit = Math.max(1, Math.floor(Number(n)) || 1);

    let active = 0;
    let head = null;
    let tail = null;

    function next() {
        while (active < limit && head) {
            const node = head;
            head = node.next;
            if (!head) tail = null;

            active++;

            Promise.resolve()
                .then(node.task)
                .then(node.resolve, node.reject)
                .finally(() => {
                    active--;
                    next();
                });
        }
    }

    function run(task) {
        return new Promise((resolve, reject) => {
            const node = { task, resolve, reject, next: null };
            if (tail) tail.next = node;
            else head = node;
            tail = node;
            next();
        });
    }

    return { run };
}
