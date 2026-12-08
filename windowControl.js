import Gio from 'gi://Gio';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';

import {MAX_TILED_ANY, toggleTile} from './windowTiling.js';

// Janelas que não são apps: sobreposições que o OpenLogi abre como janela
// comum porque o GNOME não oferece camada própria (layer-shell).
export const OVERLAY_WM_CLASSES = new Set([
    'openlogi-action-ring',
    'openlogi-notice',
    'openlogi-lock-key-osd',
    'openlogi-backlight-osd',
]);

export const isOverlay = window => OVERLAY_WM_CLASSES.has(window?.get_wm_class());

const PATH = '/io/github/gustavoreimche/gprdock/Windows';
const INTERFACE = `<node>
  <interface name="io.github.gustavoreimche.gprdock.Windows">
    <method name="Tile">
      <arg type="s" name="scope" direction="in"/>
      <arg type="u" name="count" direction="out"/>
    </method>
  </interface>
</node>`;

// Duas coisas para o Actions Ring do OpenLogi (e quem mais precisar):
//
// - O anel abre como janela comum e o GNOME dá o teclado a ela. O atalho de
//   um slot (copiar, colar...) é mandado com o anel ainda fechando, e ia para
//   o anel em vez do app. Aqui, uma sobreposição que ganha o foco o devolve
//   na hora à janela que o tinha, sem trazê-la para a frente; o mouse
//   continua funcionando no anel, que não lê teclado.
//
// - Tile(scope) pelo D-Bus, para um slot "rodar comando": põe lado a lado,
//   no monitor em que está o cursor, as janelas do app em foco ('app') ou
//   todas as da área de trabalho naquele monitor ('monitor'). Se já estão
//   arrumadas, voltam a como estavam. Devolve quantas mexeu.
//
//   gdbus call --session --dest org.gnome.Shell \
//     --object-path /io/github/gustavoreimche/gprdock/Windows \
//     --method io.github.gustavoreimche.gprdock.Windows.Tile app
export class WindowControl {
    constructor() {
        this._last = null;      // a última janela de verdade em foco
        global.display.connectObject('notify::focus-window', () => this._onFocus(), this);
        this._onFocus();

        this._dbus = Gio.DBusExportedObject.wrapJSObject(INTERFACE, this);
        try {
            this._dbus.export(Gio.DBus.session, PATH);
        } catch (e) {
            console.warn('gprdock: o comando de janelas não subiu', e);
            this._dbus = null;
        }
    }

    _onFocus() {
        const window = global.display.focus_window;
        if (!window)
            return;
        if (!isOverlay(window)) {
            this._setLast(window);
            return;
        }
        const last = this._last;
        if (last && !last.minimized)
            last.focus(global.get_current_time());
    }

    _setLast(window) {
        if (window === this._last)
            return;
        this._last?.disconnectObject(this);
        this._last = window;
        window.connectObject('unmanaged', () => {
            if (this._last === window)
                this._last = null;
        }, this);
    }

    // A janela em foco, sem contar as sobreposições.
    get focused() {
        const window = global.display.focus_window;
        return window && !isOverlay(window) ? window : this._last;
    }

    Tile(scope) {
        const focused = this.focused;
        // O monitor em que está o cursor: o anel abre onde o mouse está, e é
        // ali que se quer arrumar, seja no ultrawide ou no do notebook.
        const monitor = global.display.get_current_monitor();
        const workspace = global.workspace_manager.get_active_workspace();
        const tracker = Shell.WindowTracker.get_default();
        const app = focused ? tracker.get_window_app(focused) : null;
        const all = global.display.list_all_windows()
            .filter(w => w.get_window_type() === Meta.WindowType.NORMAL &&
                !w.skip_taskbar && !isOverlay(w) && w.located_on_workspace(workspace))
            .sort((a, b) => a.get_stable_sequence() - b.get_stable_sequence());
        let windows;
        if (scope === 'app') {
            if (!app)
                return 0;
            // As do app neste monitor; se aqui não houver duas, todas as do
            // app vêm para cá.
            const mine = all.filter(w => tracker.get_window_app(w) === app);
            const here = mine.filter(w => w.get_monitor() === monitor);
            windows = here.length >= 2 ? here : mine;
        } else {
            windows = all.filter(w => !w.minimized && w.get_monitor() === monitor);
        }
        windows = windows.slice(0, MAX_TILED_ANY);
        if (windows.length < 2)
            return 0;
        // Já arrumadas: voltam a como estavam.
        const done = toggleTile(windows, monitor);
        // A que estava em foco termina em foco, se entrou na arrumação.
        if (done && focused && windows.includes(focused))
            focused.activate(global.get_current_time());
        return windows.length;
    }

    destroy() {
        global.display.disconnectObject(this);
        this._last?.disconnectObject(this);
        this._last = null;
        this._dbus?.unexport();
        this._dbus = null;
    }
}
