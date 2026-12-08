import Meta from 'gi://Meta';
import Shell from 'gi://Shell';

// "Abrir sempre em" › monitor: cada janela nova de um app vai para o monitor
// escolhido para ele. O monitor é guardado pelo conector (HDMI-1, eDP-1),
// que não muda quando o outro é desligado, ao contrário do número.

// {id do app: conector}
export function readMonitorRules(settings) {
    try {
        const rules = JSON.parse(settings.get_string('app-monitors'));
        return rules && typeof rules === 'object' ? rules : {};
    } catch {
        return {};
    }
}

export function writeMonitorRule(settings, appId, connector) {
    const rules = readMonitorRules(settings);
    if (connector)
        rules[appId] = connector;
    else
        delete rules[appId];
    settings.set_string('app-monitors', JSON.stringify(rules));
}

const manager = () => global.backend.get_monitor_manager();

// Os monitores ligados, na ordem do GNOME: {connector, label, index}.
export function listMonitors() {
    return manager().get_logical_monitors().flatMap(logical => {
        const [monitor] = logical.get_monitors();
        if (!monitor)
            return [];
        const connector = monitor.get_connector();
        const name = monitor.is_builtin() ? 'Tela do notebook' : monitor.get_display_name();
        return [{connector, label: `${name} (${connector})`, index: logical.get_number()}];
    }).sort((a, b) => a.index - b.index);
}

export class AppMonitors {
    constructor(settings) {
        this._settings = settings;
        this._tracker = Shell.WindowTracker.get_default();
        global.display.connectObject('window-created',
            (_display, window) => this._onCreated(window), this);
    }

    _onCreated(window) {
        if (window.get_window_type() !== Meta.WindowType.NORMAL || window.get_transient_for())
            return;
        // O app de uma janela nova só se sabe com certeza quando ela aparece.
        window.connectObject('shown', () => {
            window.disconnectObject(this);
            this._place(window);
        }, 'unmanaged', () => window.disconnectObject(this), this);
    }

    _place(window) {
        if (window.skip_taskbar)
            return;
        const app = this._tracker.get_window_app(window);
        const connector = app ? readMonitorRules(this._settings)[app.get_id()] : null;
        if (!connector)
            return;
        const index = manager().get_monitor_for_connector(connector);
        if (index >= 0 && window.get_monitor() !== index)
            window.move_to_monitor(index);
    }

    destroy() {
        global.display.disconnectObject(this);
        for (const actor of global.get_window_actors())
            actor.meta_window.disconnectObject(this);
    }
}
