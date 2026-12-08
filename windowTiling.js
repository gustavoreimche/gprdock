import * as Main from 'resource:///org/gnome/shell/ui/main.js';

export const MAX_TILED = 4;       // nos botões do dock; mais que isso fica apertado
export const MAX_TILED_ANY = 12;  // pelo comando (todas as janelas do monitor)
const TILE_SLACK = 48;            // px de folga ao conferir se já está arrumado

// Dá para pôr estas janelas lado a lado?
export function canTile(windows, max = MAX_TILED) {
    return windows.length > 1 && windows.length <= max;
}

// A janela usada por último.
function latestOf(windows) {
    return [...windows].sort((a, b) => b.get_user_time() - a.get_user_time())[0];
}

// Onde cada janela fica, lado a lado na área útil do monitor: até três em
// colunas; mais que isso, em linhas (quatro em quadrantes, cinco em 3 + 2...),
// cada linha dividida entre as janelas dela.
function tileRects(windows, monitor) {
    const area = windows[0].get_work_area_for_monitor(monitor);
    const n = windows.length;
    const rows = n <= 3 ? 1 : Math.ceil(n / Math.ceil(Math.sqrt(n)));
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
export function isTiled(windows) {
    if (!canTile(windows, MAX_TILED_ANY))
        return false;
    const rects = tileRects(windows, latestOf(windows).get_monitor());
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
