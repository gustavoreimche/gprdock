import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import {registerClass} from './registerClass.js';

const RADIUS = 12;
const EFFECT = 'gprdock-corners';
const IGNORED = /^(openlogi-|dev\.gpr\.GprEngine)/;
const BINDINGS = ['visible', 'opacity', 'pivot-point', 'scale-x', 'scale-y',
    'translation-x', 'translation-y'];

const DECLARATIONS = 'uniform vec4 bounds; uniform float radius; uniform vec2 pixelStep;';
// Apaga o que fica fora do retângulo de cantos redondos.
const CODE = `
    vec2 p = cogl_tex_coord0_in.xy / pixelStep;
    vec2 center = clamp(p, bounds.xy + radius, bounds.zw - radius);
    float alpha = clamp(radius - distance(p, center) + 0.5, 0.0, 1.0);
    if (p.x < bounds.x || p.y < bounds.y || p.x > bounds.z || p.y > bounds.w)
        alpha = 0.0;
    cogl_color_out *= alpha;`;

const CornersEffect = registerClass(
class CornersEffect extends Shell.GLSLEffect {
    vfunc_build_pipeline() {
        this.add_glsl_snippet(Cogl.SnippetHook.FRAGMENT, DECLARATIONS, CODE, false);
    }

    update(bounds, width, height) {
        this._locations ??= ['bounds', 'radius', 'pixelStep']
            .map(name => this.get_uniform_location(name));
        const [b, r, p] = this._locations;
        this.set_uniform_float(b, 4, bounds);
        this.set_uniform_float(r, 1, [RADIUS]);
        this.set_uniform_float(p, 2, [1 / width, 1 / height]);
        this.queue_repaint();
    }
});

// Cantos redondos e uma sombra simples em cada janela. A sombra é um quadro
// atrás da janela: sem recorte e fora da animação de troca de área, que é o
// que custa caro.
export class WindowCorners {
    constructor() {
        this._windows = new Map();     // ator -> sombra
        global.display.connectObject(
            'window-created', (_display, window) => this._onCreated(window),
            'restacked', () => this._restack(), this);
        global.get_window_actors().forEach(actor => this._add(actor));
    }

    _onCreated(window) {
        const actor = window.get_compositor_private();
        actor?.connectObject('first-frame', () => {
            actor.disconnectObject(this);
            this._add(actor);
        }, this);
    }

    _add(actor) {
        const window = actor.meta_window;
        const type = window.get_window_type();
        if (this._windows.has(actor) || IGNORED.test(window.get_wm_class() ?? '') ||
                ![Meta.WindowType.NORMAL, Meta.WindowType.DIALOG,
                    Meta.WindowType.MODAL_DIALOG].includes(type))
            return;

        const shadow = new St.Bin({
            style: `border-radius: ${RADIUS}px; background-color: #000;` +
                'box-shadow: 0 3px 24px 1px rgba(0, 0, 0, 0.9);',
        });
        global.window_group.insert_child_below(shadow, actor);
        const constraints = [Clutter.BindCoordinate.X, Clutter.BindCoordinate.Y,
            Clutter.BindCoordinate.WIDTH, Clutter.BindCoordinate.HEIGHT]
            .map(coordinate => new Clutter.BindConstraint({source: actor, coordinate}));
        constraints.forEach(c => shadow.add_constraint(c));
        BINDINGS.forEach(name => actor.bind_property(name, shadow, name, 1 << 1));

        const entry = {shadow, constraints, effect: new CornersEffect()};
        this._windows.set(actor, entry);
        actor.add_effect_with_name(EFFECT, entry.effect);
        window.connectObject('size-changed', () => this._update(actor), this);
        actor.connectObject('destroy', () => {
            this._windows.delete(actor);
            shadow.destroy();
        }, this);
        this._update(actor);
    }

    _update(actor) {
        const entry = this._windows.get(actor);
        if (!entry)
            return;
        const window = actor.meta_window;
        const frame = window.get_frame_rect();
        const buffer = window.get_buffer_rect();
        const x = frame.x - buffer.x;
        const y = frame.y - buffer.y;
        // Maximizada ou em tela cheia: encosta na borda, sem cantos.
        const rounded = !window.is_maximized() && !window.is_fullscreen();
        // Nada mudou: não repinta.
        const key = [x, y, frame.width, frame.height, buffer.width, buffer.height, rounded].join();
        if (key === entry.key)
            return;
        entry.key = key;
        entry.effect.set_enabled(rounded);
        entry.shadow.style_class = rounded ? '' : 'gprdock-shadow-off';
        entry.shadow.set_size(frame.width, frame.height);
        [x + 2, y + 2, frame.width - buffer.width - 4, frame.height - buffer.height - 4]
            .forEach((offset, i) => entry.constraints[i].set_offset(offset));
        entry.shadow.visible = rounded && actor.visible;
        // 1 px para dentro: corta o contorno que o próprio app desenha na borda.
        entry.effect.update([x + 1, y + 1, x + frame.width - 1, y + frame.height - 1],
            buffer.width, buffer.height);
    }

    // Cada sombra logo abaixo da janela dela.
    _restack() {
        for (const [actor, {shadow}] of this._windows) {
            // Mexer no que já está no lugar custaria uma repintura à toa.
            if (actor.get_parent() === global.window_group &&
                    shadow.get_next_sibling() !== actor)
                global.window_group.set_child_below_sibling(shadow, actor);
        }
    }

    destroy() {
        global.display.disconnectObject(this);
        global.get_window_actors().forEach(actor => actor.disconnectObject(this));
        for (const [actor, {shadow}] of this._windows) {
            actor.meta_window?.disconnectObject(this);
            actor.remove_effect_by_name(EFFECT);
            shadow.destroy();
        }
        this._windows.clear();
    }
}
