export const FORMATS = new Set(['webp', 'avif', 'jpeg', 'png']);
const VALUE_FLAGS = new Set(['--format', '--quality', '--breakpoints']);
const BOOL_FLAGS = new Set(['--publish']);

const DEFAULT_BREAKPOINTS = '1920, 1440, 1280, 1024, 768, 640, 480, 320';

/**
 * Чистый разбор аргументов CLI (без process.argv и без побочных эффектов).
 * Каталог - первый аргумент, который не флаг и не значение флага; порядок
 * флагов не важен. Поддерживаются `--flag value` и `--flag=value`.
 * Ошибки ввода бросаются как Error с понятным сообщением.
 *
 * @param {string[]} argv аргументы без `node` и пути скрипта
 * @returns {{dir: string, format: string, quality: number, breakpoints: number[], publish: boolean}}
 */
export function parseArgs(argv) {
    const values = {};
    let dir;
    let publish = false;
    let positionalOnly = false;

    for (let i = 0; i < argv.length; i++) {
        let arg = String(argv[i]);

        if (positionalOnly) {
            if (dir === undefined) dir = arg;
            else throw new Error(`лишний аргумент "${arg}": каталог уже задан ("${dir}")`);
        } else if (arg === '--') {
            positionalOnly = true;
        } else if (arg.startsWith('--')) {
            let inline;
            const eq = arg.indexOf('=');
            if (eq !== -1) {
                inline = arg.slice(eq + 1);
                arg = arg.slice(0, eq);
            }

            if (BOOL_FLAGS.has(arg)) {
                if (inline !== undefined) throw new Error(`флаг ${arg} не принимает значение`);
                publish = true;
            } else if (VALUE_FLAGS.has(arg)) {
                let value = inline;
                if (value === undefined) {
                    value = argv[i + 1];
                    if (value === undefined || String(value).startsWith('--')) {
                        throw new Error(`у флага ${arg} нет значения`);
                    }
                    i++;
                }
                if (String(value).trim() === '') throw new Error(`у флага ${arg} пустое значение`);
                if (arg in values && values[arg] !== String(value)) {
                    throw new Error(`флаг ${arg} повторён с разным значением ("${values[arg]}" и "${value}")`);
                }
                values[arg] = String(value);
            } else {
                throw new Error(`неизвестный флаг ${arg}`);
            }
        } else if (dir === undefined) {
            dir = arg;
        } else {
            throw new Error(`лишний аргумент "${arg}": каталог уже задан ("${dir}")`);
        }
    }

    const { format, quality, breakpoints } = validateSettings({
        format: values['--format'] ?? 'webp',
        quality: values['--quality'] ?? '82',
        breakpoints: values['--breakpoints'] ?? DEFAULT_BREAKPOINTS,
    }, { flagNames: true });

    return { dir: dir ?? './img', format, quality, breakpoints, publish };
}

/**
 * Общая валидация настроек для CLI и библиотеки. Возвращает нормализованные
 * `{format, quality, breakpoints}`; при ошибке бросает Error.
 * format: регистронезависимо, jpg -> jpeg, белый список FORMATS.
 * quality: число или строка с целым 1..100. breakpoints: массив (или строка
 * через запятую) положительных целых.
 *
 * @param {{format: unknown, quality: unknown, breakpoints: unknown}} raw
 * @param {{flagNames?: boolean}} [opts] flagNames: имена в сообщениях как у CLI-флагов
 */
export function validateSettings(raw, { flagNames = false } = {}) {
    const n = name => (flagNames ? `--${name}` : name);

    if (typeof raw.format !== 'string') {
        throw new Error(`${n('format')}: ожидается строка, получено "${raw.format}"`);
    }
    let format = raw.format.trim().toLowerCase();
    if (format === 'jpg') format = 'jpeg';
    if (!FORMATS.has(format)) {
        throw new Error(`${n('format')}: допустимо webp, avif, jpeg (jpg), png; получено "${raw.format}"`);
    }

    const qualityRaw = typeof raw.quality === 'number' ? String(raw.quality) : raw.quality;
    if (typeof qualityRaw !== 'string' || !/^\d+$/.test(qualityRaw.trim())) {
        throw new Error(`${n('quality')} должен быть целым числом 1..100, получено "${raw.quality}"`);
    }
    const quality = Number(qualityRaw.trim());
    if (!Number.isInteger(quality) || quality < 1 || quality > 100) {
        throw new Error(`${n('quality')} должен быть целым числом 1..100, получено "${raw.quality}"`);
    }

    const items = typeof raw.breakpoints === 'string'
        ? raw.breakpoints.split(',')
        : Array.isArray(raw.breakpoints) ? raw.breakpoints : null;
    const breakpoints = (items ?? [])
        .map(x => (typeof x === 'number' ? String(x) : x))
        .map(x => (typeof x === 'string' ? x.trim() : x))
        .filter(x => x !== '')
        .map(x => (typeof x === 'string' && /^\d+$/.test(x) ? Number(x) : NaN));
    if (breakpoints.length === 0 || breakpoints.some(b => !Number.isSafeInteger(b) || b <= 0)) {
        throw new Error(`${n('breakpoints')} должен быть списком положительных целых${flagNames ? ' через запятую' : ''}, получено "${raw.breakpoints}"`);
    }

    return { format, quality, breakpoints };
}
