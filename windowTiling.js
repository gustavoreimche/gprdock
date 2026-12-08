import * as Main from 'resource:///org/gnome/shell/ui/main.js';

export const MAX_TILED = 4;       // nos botões do dock; mais que isso fica apertado
export const MAX_TILED_ANY = 12;  // pelo comando (todas as janelas do monitor)
const TILE_SLACK = 48;            // px de folga ao conferir se já está arrumado

// Como cada janela estava antes de ser arrumada, para voltar com o mesmo
// comando: {rect, maximized}. Sai da lista quando a janela fecha.
const saved = new Map();

function remember(window) {
    if (!saved.has(window)) {
        window.connectObject('unmanaged', () => {
            saved.delete(window);
            window.disconnectObject(saved);
        }, saved);
    }
    saved.set(window, {
        rect: window.get_frame_rect(),
        maximized: window.is_maximized(),
    });
}

// Devolve as janelas ao que eram antes de arrumadas. Falso se nenhuma tinha
// para onde voltar.
export function untileWindows(windows) {
    const back = windows.filter(w => saved.has(w));
    for (const window of back) {
        const {rect, maximized} = saved.get(window);
        saved.delete(window);
        window.disconnectObject(saved);
        if (maximized) {
            window.maximize();
        } else if (window.allows_move() && window.allows_resize()) {
            if (window.is_maximized())
                window.unmaximize();
            window.move_resize_frame(true, rect.x, rect.y, rect.width, rect.height);
        }
    }
    return back.length > 0;
}

// Arruma; se já estão arrumadas (por aqui), volta a como estavam.
// Devolve 'tiled', 'restored' ou null.
export function toggleTile(windows, monitor = null) {
    if (isTiled(windows, monitor) && untileWindows(windows))
        return 'restored';
    if (!canTile(windows, MAX_TILED_ANY))
        return null;
    tileWindows(windows, monitor);
    return 'tiled';
}

// Dá para pôr estas janelas lado a lado?
export function canTile(windows, max = MAX_TILED) {
    return windows.length > 1 && windows.length <= max;
}

// A janela usada por último.
function latestOf(windows) {
    return [...windows].sort((a, b) => b.get_user_time() - a.get_user_time())[0];
}

// Quantas linhas usar: a divisão em que cada janela fica mais perto de um
// quadrado. Num ultrawide (2560x1080) quatro janelas viram quatro colunas;
// num 16:9 ou 16:10, quadrantes. Três ou menos ficam sempre em colunas.
function rowsFor(n, area) {
    if (n <= 3)
        return 1;
    let best = 1;
    let bestScore = Infinity;
    for (let rows = 1; rows <= n; rows++) {
        const cols = Math.ceil(n / rows);
        if (Math.ceil(n / cols) < rows)
            continue;   // linhas a mais ficariam vazias
        const score = Math.abs(Math.log((area.width / cols) / (area.height / rows)));
        if (score < bestScore) {
            best = rows;
            bestScore = score;
        }
    }
    return best;
}

// Onde cada janela fica, lado a lado na área útil do monitor, linha a linha,
// cada linha dividida entre as janelas dela.
function tileRects(windows, monitor) {
    const area = windows[0].get_work_area_for_monitor(monitor);
    const n = windows.length;
    const rows = rowsFor(n, area);
    const rects = [];
    let placed = 0;
    for (let row = 0; row < rows; row++) {
        // As linhas de cima levam a sobra: 5 janelas viram 3 + 2.
        const count = Math.ceil((n - placed) / (rows - row));
        const y = area.y + Math.floor(area.height * row / rows);
        const height = area.y + Math.floor(area.height * (row + 1) / rows) - y;
        for (let col = 0; col < count; col++) {
            const x = area.x + Math.floor(area.width * col / count);
            const width = area.x + Math.floor(area.width * (col + 1) / count) - x;
            rects.push({x, y, width, height});
        }
        placed += count;
    }
    return rects;
}

// Já estão arrumadas assim? Há apps (terminais) que só redimensionam em
// passos, por isso a folga.
export function isTiled(windows, monitor = null) {
    if (!canTile(windows, MAX_TILED_ANY))
        return false;
    const rects = tileRects(windows, monitor ?? latestOf(windows).get_monitor());
    return windows.every((window, i) => {
        if (window.minimized)
            return false;
        const f = window.get_frame_rect();
        const r = rects[i];
        return Math.abs(f.x - r.x) <= TILE_SLACK && Math.abs(f.y - r.y) <= TILE_SLACK &&
            Math.abs(f.width - r.width) <= TILE_SLACK &&
            Math.abs(f.height - r.height) <= TILE_SLACK;
    });
}

// Abre todas as janelas de uma vez, lado a lado (na ordem em que vieram), no
// monitor dado ou no da usada por último, que termina em foco.
export function tileWindows(windows, monitor = null) {
    if (!canTile(windows, MAX_TILED_ANY))
        return;
    const latest = latestOf(windows);
    monitor ??= latest.get_monitor();
    const rects = tileRects(windows, monitor);
    const time = global.get_current_time();
    windows.forEach((window, i) => {
        remember(window);
        window.unminimize();
        if (window.is_fullscreen())
            window.unmake_fullscreen();
        if (window.is_maximized())
            window.unmaximize();
        if (window.get_monitor() !== monitor)
            window.move_to_monitor(monitor);
        if (window.allows_move() && window.allows_resize()) {
            const r = rects[i];
            window.move_resize_frame(true, r.x, r.y, r.width, r.height);
        }
        if (window !== latest)
            window.activate(time);
    });
    Main.activateWindow(latest, time);
}
