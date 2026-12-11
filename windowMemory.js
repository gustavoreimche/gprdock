import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Mtk from 'gi://Mtk';

// ms depois de a janela aparecer em que o lugar é aplicado de novo: vários
// apps se redimensionam sozinhos logo após o primeiro quadro.
const RETRY_TIME = 200;
// ms até a janela nova passar a ser observada, para o tamanho inicial dela
// não sobrescrever o guardado.
const SETTLE_TIME = 1000;
const SAVE_TIME = 1000;
const IGNORED = /^(openlogi-|dev\.gpr\.GprEngine)/;

// Lembra posição e tamanho das janelas de cada app em cada área de trabalho
// (logo, em cada perfil). Não muda janela de área.
export class WindowMemory {
    constructor() {
        this._file = GLib.build_filenamev([GLib.get_user_state_dir(), 'gprdock-janelas.json']);
        this._places = {};
        try {
            const [, bytes] = GLib.file_get_contents(this._file);
            this._places = JSON.parse(new TextDecoder().decode(bytes));
        } catch {
            // Ainda não há nada guardado.
        }
        this._timers = new Set();
        this._windows = new Set();
        this._saveId = 0;

        global.display.connectObject('window-created',
            (_display, window) => this._onCreated(window), this);
        global.display.list_all_windows().forEach(window => this._follow(window));
    }

    _later(ms, fn) {
        const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
            this._timers.delete(id);
            fn();
            return GLib.SOURCE_REMOVE;
        });
        this._timers.add(id);
    }

    // Só janelas principais: diálogos e pop-ups ficam onde o app puser.
    _wanted(window) {
        const name = window.get_wm_class();
        return window.get_window_type() === Meta.WindowType.NORMAL &&
            !window.get_transient_for() && Boolean(name) && !IGNORED.test(name);
    }

    _onCreated(window) {
        const actor = window.get_compositor_private();
        // Antes do primeiro quadro não se sabe de que app a janela é.
        actor?.connectObject('first-frame', () => {
            actor.disconnectObject(this);
            if (!this._wanted(window))
                return;
            this._windows.add(window);
            window.connectObject('unmanaged', () => this._windows.delete(window), this);
            this._restore(window);
            this._later(RETRY_TIME, () => this._windows.has(window) && this._restore(window));
            this._later(SETTLE_TIME, () => this._windows.has(window) && this._follow(window));
        }, this);
    }

    _restore(window) {
        const workspace = window.get_workspace();
        const name = window.get_wm_class();
        // Sem lugar nesta área, vale o último usado pelo app em qualquer uma.
        const place = this._places[`${workspace?.index()}|${name}`] ??
            this._places[`*|${name}`];
        // Só a primeira janela do app na área: as outras ficariam por cima.
        const another = global.display.list_all_windows().some(other => other !== window &&
            other.get_wm_class() === name && other.get_workspace() === workspace &&
            this._wanted(other));
        if (!place || another || window.is_fullscreen())
            return;

        // O monitor guardado pode não estar mais ligado.
        const visible = place.width && global.display.get_monitor_index_for_rect(
            new Mtk.Rectangle({x: place.x, y: place.y,
                width: place.width, height: place.height})) >= 0;
        if (visible) {
            window.unmaximize();
            window.move_resize_frame(true, place.x, place.y, place.width, place.height);
        }
        if (place.maximized)
            window.maximize();
    }

    _follow(window) {
        if (!this._wanted(window))
            return;
        this._windows.add(window);
        const remember = () => this._remember(window);
        window.connectObject('position-changed', remember, 'size-changed', remember,
            'workspace-changed', remember,
            'unmanaged', () => this._windows.delete(window), this);
        remember();
    }

    _remember(window) {
        const index = window.get_workspace()?.index();
        if (index === undefined || window.minimized || window.is_fullscreen() ||
                window.is_on_all_workspaces())
            return;
        const name = window.get_wm_class();
        const key = `${index}|${name}`;
        const maximized = window.is_maximized();
        const {x, y, width, height} = window.get_frame_rect();
        // Maximizada: guarda o fato e mantém o tamanho de antes.
        const place = maximized
            ? {...this._places[key], maximized}
            : {x, y, width, height, maximized};
        this._places[key] = place;
        this._places[`*|${name}`] = place;
        this._saveId ||= GLib.timeout_add(GLib.PRIORITY_DEFAULT, SAVE_TIME, () => {
            this._saveId = 0;
            this._save();
            return GLib.SOURCE_REMOVE;
        });
    }

    _save() {
        try {
            GLib.mkdir_with_parents(GLib.path_get_dirname(this._file), 0o700);
            GLib.file_set_contents(this._file, JSON.stringify(this._places));
        } catch (e) {
            console.warn(`gprdock: não guardou as posições das janelas: ${e.message}`);
        }
    }

    destroy() {
        global.display.disconnectObject(this);
        global.display.list_all_windows().forEach(window => {
            window.disconnectObject(this);
            window.get_compositor_private()?.disconnectObject(this);
        });
        this._timers.forEach(id => GLib.source_remove(id));
        this._timers.clear();
        if (this._saveId) {
            GLib.source_remove(this._saveId);
            this._saveId = 0;
            this._save();
        }
        this._windows.clear();
    }
}
