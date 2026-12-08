import Clutter from 'gi://Clutter';
import St from 'gi://St';

import {InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Workspace from 'resource:///org/gnome/shell/ui/workspace.js';
import * as WorkspaceThumbnail from 'resource:///org/gnome/shell/ui/workspaceThumbnail.js';
import {canTile, tileWindows} from './windowTiling.js';

const BUTTON_GAP = 16;      // px lógicos entre o botão e o dock

// Abre a visão geral (a da tecla Super) mostrando só as janelas de um app,
// para escolher uma delas. O filtro é uma troca temporária da função que a
// visão geral usa para decidir quais janelas mostrar; ao sair dela, volta
// tudo ao normal. Com 2 a 4 janelas, um botão acima do dock abre todas
// lado a lado, em vez de escolher uma.
export class AppSpread {
    constructor(dock) {
        this._dock = dock;
        this._injections = new InjectionManager();
        this._app = null;
        this._windows = [];
        this._button = null;
    }

    // Segundo clique no mesmo app fecha a visão.
    toggle(app, windows) {
        const same = this._app === app;
        if (Main.overview.visible)
            Main.overview.hide();
        if (!same)
            this._show(app, windows);
    }

    _show(app, windows) {
        this._end();
        this._app = app;
        this._windows = windows;

        const spread = this;
        this._injections.overrideMethod(Workspace.Workspace.prototype, '_isOverviewWindow',
            original => function (window) {
                return original.call(this, window) && spread._windows.includes(window);
            });
        this._injections.overrideMethod(
            WorkspaceThumbnail.WorkspaceThumbnail.prototype, '_isOverviewWindow',
            original => function (actor) {
                return original.call(this, actor) && spread._windows.includes(actor.metaWindow);
            });

        Main.overview.connectObject('hidden', () => this._end(), this);
        // Fechou janelas dentro da visão e sobrou uma só: não há o que escolher.
        app.connectObject('windows-changed', () => {
            const open = app.get_windows();
            this._windows = this._windows.filter(w => open.includes(w));
            if (this._windows.length <= 1)
                Main.overview.hide();
            else
                this._syncButton();
        }, this);

        Main.overview.show();
        this._syncButton();
    }

    // O botão "lado a lado", centrado acima do dock.
    _syncButton() {
        if (!canTile(this._windows)) {
            this._destroyButton();
            return;
        }
        if (!this._button) {
            this._button = new St.Button({
                style_class: 'gprdock-spread-tile',
                can_focus: true,
                child: new St.BoxLayout({
                    style_class: 'gprdock-spread-tile-box',
                    children: [
                        new St.Icon({icon_name: 'view-dual-symbolic'}),
                        new St.Label({
                            text: 'Abrir lado a lado',
                            y_align: Clutter.ActorAlign.CENTER,
                        }),
                    ],
                }),
            });
            this._button.connect('clicked', () => {
                const windows = this._windows;
                Main.overview.hide();
                tileWindows(windows);
            });
            Main.layoutManager.addTopChrome(this._button);
        }
        const monitor = this._dock.monitor;
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const [, width] = this._button.get_preferred_width(-1);
        const [, height] = this._button.get_preferred_height(-1);
        this._button.set_position(
            Math.round(monitor.x + (monitor.width - width) / 2),
            Math.round(this._dock.container.y - height - BUTTON_GAP * scale));
    }

    _destroyButton() {
        if (!this._button)
            return;
        Main.layoutManager.removeChrome(this._button);
        this._button.destroy();
        this._button = null;
    }

    _end() {
        this._destroyButton();
        if (!this._app)
            return;
        this._injections.clear();
        Main.overview.disconnectObject(this);
        this._app.disconnectObject(this);
        this._app = null;
        this._windows = [];
    }

    destroy() {
        this._end();
    }
}
