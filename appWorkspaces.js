import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

// s em que um navegador aberto por um app preso ainda conta como dele (ver
// _ownerOf).
const FRESH_PROCESS = 20;
// ms que se espera o app de uma janela nova ser conhecido.
const APP_WAIT = 2000;
// ms em que um link anunciado por um app preso (opening) ainda vale para a
// aba ou a janela do navegador que aparecer.
const OPENING_TIME = 8000;

const now = () => GLib.get_monotonic_time() / 1000;

const textDecoder = new TextDecoder();

// {id do app: id do perfil}
export function readRules(settings) {
    try {
        const rules = JSON.parse(settings.get_string('app-workspaces'));
        return rules && typeof rules === 'object' ? rules : {};
    } catch {
        return {};
    }
}

export function writeRule(settings, appId, profileId) {
    const rules = readRules(settings);
    if (profileId)
        rules[appId] = profileId;
    else
        delete rules[appId];
    settings.set_string('app-workspaces', JSON.stringify(rules));
}

// Área de trabalho (índice) em que ficam as janelas do app; -1 se ele não
// estiver preso a nenhum perfil (ou se o perfil não existir mais).
export function workspaceFor(settings, appId) {
    const profileId = readRules(settings)[appId];
    if (!profileId)
        return -1;
    try {
        return JSON.parse(settings.get_string('profiles')).findIndex(p => p.id === profileId);
    } catch {
        return -1;
    }
}

const isBrowser = app =>
    app?.get_app_info()?.get_supported_types?.()?.includes('x-scheme-handler/http') ?? false;

function processEnv(pid) {
    try {
        const [, bytes] = GLib.file_get_contents(`/proc/${pid}/environ`);
        const env = {};
        for (const line of textDecoder.decode(bytes).split('\0')) {
            const at = line.indexOf('=');
            if (at > 0)
                env[line.slice(0, at)] = line.slice(at + 1);
        }
        return env;
    } catch {
        return null;
    }
}

// Há quantos segundos o processo começou.
function processAge(pid) {
    try {
        const [, stat] = GLib.file_get_contents(`/proc/${pid}/stat`);
        const [, uptime] = GLib.file_get_contents('/proc/uptime');
        // O nome do programa (2º campo) pode ter espaços: conta depois do ")".
        const fields = textDecoder.decode(stat).split(') ')[1].split(' ');
        const start = Number(fields[19]) / 100;   // starttime, em ticks de 1/100 s
        return Number(textDecoder.decode(uptime).split(' ')[0]) - start;
    } catch {
        return Infinity;
    }
}

// Prende apps a um perfil: as janelas de um app preso abrem na área de
// trabalho do perfil, e também as janelas de tudo o que ele abrir (terminais,
// outros apps, um navegador novo). Quem é "aberto por ele" se sabe pelo
// ambiente do processo: o GNOME põe em GIO_LAUNCHED_DESKTOP_FILE o atalho do
// app que lançou, e os filhos herdam, mesmo os que se desligam do pai. Os
// apps Electron põem também CHROME_DESKTOP, que vale quando o app não foi
// aberto pelo GNOME.
//
// Links que o app abre numa janela do navegador que já está aberto não criam
// janela: disso cuida a ponte com a extensão do navegador (linkBridge.js).
// Para os abertos em segundo plano (um agente rodando num terminal do app),
// o browser/xdg-open avisa antes (opening) de que processo o link saiu.
export class AppWorkspaces {
    constructor(settings) {
        this._settings = settings;
        this._owners = new Map();     // pid -> id do app preso que o abriu
        this._waiting = new Set();
        this._opening = null;         // {workspace, at} do último link anunciado
        global.display.connectObject('window-created',
            (_display, window) => this._onCreated(window), this);
    }

    workspaceFor(appId) {
        return workspaceFor(this._settings, appId);
    }

    // Nomes pelos quais o ambiente de um processo aponta cada app preso:
    // o atalho e, nos apps Electron, "<StartupWMClass>.desktop".
    _matchers() {
        const matchers = new Map();
        const appSystem = Shell.AppSystem.get_default();
        for (const appId of Object.keys(readRules(this._settings))) {
            matchers.set(appId, appId);
            const wmClass = appSystem.lookup_app(appId)?.get_app_info()?.get_startup_wm_class();
            if (wmClass)
                matchers.set(`${wmClass}.desktop`, appId);
        }
        return matchers;
    }

    // O app preso apontado pelo ambiente do processo, se houver.
    _ownerFromEnv(pid) {
        const env = pid > 0 ? processEnv(pid) : null;
        if (!env)
            return null;
        const matchers = this._matchers();
        const launcher = GLib.path_get_basename(env.GIO_LAUNCHED_DESKTOP_FILE ?? '');
        return matchers.get(launcher) ?? matchers.get(env.CHROME_DESKTOP ?? '') ?? null;
    }

    // Um processo vai abrir um link (browser/xdg-open). Se ele foi aberto
    // por um app preso, a aba ou janela que o navegador criar em seguida é
    // daquele perfil. true se for o caso.
    opening(pid) {
        const owner = this._ownerFromEnv(pid);
        const index = owner ? this.workspaceFor(owner) : -1;
        this._opening = index >= 0 ? {workspace: index, at: now()} : null;
        return index >= 0;
    }

    // Área de trabalho do link anunciado há pouco; -1 se nenhum.
    get openingWorkspace() {
        const opening = this._opening;
        return opening && now() - opening.at < OPENING_TIME ? opening.workspace : -1;
    }

    // O app preso que abriu o processo da janela, se houver.
    _ownerOf(window, app) {
        const pid = window.get_pid();
        if (pid <= 0)
            return null;
        if (this._owners.has(pid))
            return this._owners.get(pid);

        const owner = this._ownerFromEnv(pid);
        if (!owner)
            return null;
        // Um navegador aberto por um app preso continua sendo o navegador de
        // todo mundo: só a primeira janela, a do link que o abriu, vai junto.
        if (isBrowser(app))
            return processAge(pid) < FRESH_PROCESS ? owner : null;
        if (this._owners.size > 500)
            this._owners.clear();
        this._owners.set(pid, owner);
        return owner;
    }

    _onCreated(window) {
        if (window.get_window_type() !== Meta.WindowType.NORMAL || window.get_transient_for())
            return;
        // No Wayland o app da janela só é conhecido depois que ela diz quem
        // é; até lá o GNOME lhe dá um app provisório ("window:...").
        const tracker = Shell.WindowTracker.get_default();
        const known = () => {
            const app = tracker.get_window_app(window);
            return app && !app.get_id().startsWith('window:') ? app : null;
        };
        if (known()) {
            this._place(window, known());
            return;
        }

        this._waiting.add(window);
        const done = () => {
            if (!this._waiting.delete(window))
                return;
            window.disconnect(signal);
            GLib.source_remove(timeout);
            this._place(window, known() ?? tracker.get_window_app(window));
        };
        const signal = window.connect('notify::wm-class', () => known() && done());
        const timeout = GLib.timeout_add(GLib.PRIORITY_DEFAULT, APP_WAIT, () => {
            done();
            return GLib.SOURCE_REMOVE;
        });
        window.connect('unmanaged', () => {
            if (this._waiting.delete(window))
                GLib.source_remove(timeout);
        });
    }

    _place(window, app) {
        if (window.is_on_all_workspaces() || window.get_window_type() !== Meta.WindowType.NORMAL)
            return;
        const appId = app?.get_id() ?? '';
        let index = this.workspaceFor(appId);
        const own = index >= 0;
        if (!own) {
            const owner = this._ownerOf(window, app);
            index = owner ? this.workspaceFor(owner) : -1;
        }
        // Janela nova do navegador logo depois de um app preso anunciar um link.
        if (index < 0 && isBrowser(app))
            index = this.openingWorkspace;
        if (index < 0 || index >= global.workspace_manager.get_n_workspaces())
            return;

        if (window.get_workspace()?.index() !== index)
            window.change_workspace_by_index(index, false);
        // Uma janela do próprio app foi pedida por você: vai até ela. As do
        // que ele abriu (um agente abrindo o navegador, por exemplo) esperam
        // lá, sem tirar você do que está fazendo.
        if (own && global.workspace_manager.get_active_workspace_index() !== index)
            Main.activateWindow(window);
    }

    destroy() {
        global.display.disconnectObject(this);
        this._waiting.clear();
        this._owners.clear();
    }
}
