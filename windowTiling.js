import * as Main from 'resource:///org/gnome/shell/ui/main.js';

export const MAX_TILED = 4;       // mais que isso, lado a lado fica apertado
const TILE_SLACK = 48;            // px de folga ao conferir se já está arrumado

// Dá para pôr estas janelas lado a lado?
export function canTile(windows) {
    return windows.length > 1 && windows.length <= MAX_TILED;
}

// A janela usada por último.
function latestOf(windows) {
    return [...windows].sort((a, b) => b.get_user_time() - a.get_user_time())[0];
}

// Onde cada janela fica, lado a lado na área útil do monitor: duas em
// metades, três em colunas, quatro em quadrantes.
function tileRects(windows, monitor) {
    const area = windows[0].get_work_area_for_monitor(monitor);
    const n = windows.length;
    const cols = n === 4 ? 2 : n;
    const rows = n === 4 ? 2 : 1;
    const w = Math.floor(area.width / cols);
    const h = Math.floor(area.height / rows);
    return windows.map((_, i) => {
        const col = i % cols;
        const row = Math.floor(i / cols);
        return {
            x: area.x + col * w,
            y: area.y + row * h,
            // A última coluna e a última linha levam a sobra do arredondamento.
            width: col === cols - 1 ? area.width - col * w : w,
            height: row === rows - 1 ? area.height - row * h : h,
        };
    });
}

// Já estão arrumadas assim? Há apps (terminais) que só redimensionam em
// passos, por isso a folga.
export function isTiled(windows) {
    if (!canTile(windows))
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
// monitor da usada por último, que termina em foco.
export function tileWindows(windows) {
    if (!canTile(windows))
        return;
    const latest = latestOf(windows);
    const monitor = latest.get_monitor();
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
