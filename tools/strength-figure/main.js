// The Strength figure test page. Bundled with three.js into strength-figure/figure.js by bundle.mjs.
// Made-up numbers only: it reads nothing from an account or from this phone.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { readBody, grow, muscleSize, strengthPart, levelColour } from './core.js';

/* global VERSIONS */ // file → hash, filled in by bundle.mjs

const FOV = 12;
const HEIGHT = { male: 1.82, female: 1.71 };
const SRGB = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);

/* Muscle colours and the lines between muscles. The areas picture holds how much each section owns a
   spot (build.py CHANNEL): chest R upper, G lower; shoulders B front, R side, G rear; quads R middle,
   G outer, B inner. A border is where two owners are equal, so it is as sharp as the screen. */
const AREAS = `
uniform sampler2D areas;
uniform vec3 colours[3];
uniform float paint, parts, crisp;
varying vec4 vWhere;
float border(float d, float width) {
  float soft = max(fwidth(d), 1e-4);
  return 1.0 - smoothstep(width, width + 1.5 * soft, abs(d));
}
void paintMuscles(inout vec3 base, float picture) {
  vec3 w = texture2D(areas, vMapUv).rgb * step(0.5, vWhere.z) * (gl_FrontFacing ? 1.0 : 0.0);  // never the inside, seen through a gap
  float rest = 1.0 - w.r - w.g - w.b;
  bool leg = vWhere.y > 0.5, side = vWhere.x > 0.5;
  // A small body has shallow muscles: its picture is flatter.
  picture = mix(0.66, picture, 0.3 + 0.7 * crisp) * (gl_FrontFacing ? 1.0 : 0.85);
  base = vec3(0.60, 0.67, 0.75) * picture;
  float chest = leg || side ? 0.0 : w.r + w.g;
  float shoulder = leg ? 0.0 : w.b + (side ? w.r + w.g : 0.0);
  float quad = leg ? w.r + w.g + w.b : 0.0;
  float muscle = max(chest, max(shoulder, quad));
  float inside = smoothstep(-1.0, 1.0, (muscle - rest) / max(fwidth(muscle - rest), 1e-4));
  vec3 colour = quad >= muscle ? colours[2] : shoulder >= muscle ? colours[1] : colours[0];
  // Sections: neighbours differ in lightness, with a fine line between them.
  float top = max(w.r, max(w.g, w.b));
  float second = w.r + w.g + w.b - top - min(w.r, min(w.g, w.b));
  float tone = w.r >= top ? 1.22 : w.g >= top ? 0.72 : 1.0;
  colour *= mix(1.0, tone, parts);
  base = mix(base, colour * (0.3 + 0.7 * picture), inside * paint * 0.86);
  float line = border(muscle - rest, 0.1) * step(0.2, muscle) * 0.5;
  if (!leg) line = max(line, border(chest - shoulder, 0.1) * step(0.2, min(chest, shoulder)) * 0.5);
  line = max(line, parts * inside * border(top - second, 0.1) * step(0.2, second) * 0.62);
  base *= 1.0 - line * max(paint, parts);
}`;
const $ = (id) => document.getElementById(id);
const state = { sex: 'male', look: 'muscles', show: 'both', chest: 50, shoulders: 50, quads: 50, rest: 50, weeks: 0 };

/** One 3D view. Draws only when something moved. */
class View {
  constructor(canvas, onLost) {
    this.canvas = canvas;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
    this.renderer.setPixelRatio(Math.min(2, devicePixelRatio));
    this.scene = new THREE.Scene();
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0xb9c3cf, 1.5));
    for (const [strength, x, y, z] of [[2.1, -2.5, 5, 3.5], [0.9, 2, 2, -3], [0.5, 1, 0, 2]]) {
      const light = new THREE.DirectionalLight(0xffffff, strength);
      light.position.set(x, y, z);
      this.scene.add(light);
    }
    this.camera = new THREE.PerspectiveCamera(FOV, 1, 0.1, 100);
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enablePan = false;
    this.controls.minPolarAngle = 0.3 * Math.PI;
    this.controls.maxPolarAngle = 0.54 * Math.PI;
    this.controls.addEventListener('change', () => this.wake());
    this.bodies = {};
    this.frames = 0;
    this.lost = () => onLost(true);
    this.back = () => { onLost(false); this.wake(); };
    canvas.addEventListener('webglcontextlost', this.lost);
    canvas.addEventListener('webglcontextrestored', this.back);
    this.size = new ResizeObserver(() => this.resize());
    this.size.observe(canvas);
  }

  /** `name`: male, female (muscles) or male-skin, female-skin. The skin look loads when it is first asked for. */
  async load(name) {
    if (this.bodies[name]) return this.bodies[name];
    const url = (file) => new URL(`${file}?v=${VERSIONS[file]}`, import.meta.url).href;
    const picture = (file) => new THREE.TextureLoader().loadAsync(url(file));
    const [sex, skin] = name.split('-');
    const [buffer, map, second] = await Promise.all([
      fetch(url(`${name}.bin`)).then((r) => { if (!r.ok) throw new Error(r.status); return r.arrayBuffer(); }),
      picture(`${name}.webp`), picture(skin ? `${sex}-hair.webp` : `${sex}-areas.webp`),
    ]);
    if (this.over || this.bodies[name]) { map.dispose(); second.dispose(); return this.over ? null : this.bodies[name]; }
    map.colorSpace = THREE.SRGBColorSpace;
    map.flipY = second.flipY = false;
    map.anisotropy = second.anisotropy = 4;
    return (this.bodies[name] = { ...(skin ? this.skin : this.muscles).call(this, readBody(buffer), map, second, sex), pictures: [map, second] });
  }

  /** A person: skin and clothes in one picture, hair, eyes, brows and lashes in the other. */
  skin(body, map, hair) {
    const n = body.weld.length;
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(3 * n), 3));
    geometry.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(3 * n), 3));
    geometry.setAttribute('uv', new THREE.BufferAttribute(body.uv, 2, true));
    geometry.setIndex(new THREE.BufferAttribute(body.faces, 1));
    geometry.addGroup(0, 3 * body.solid, 0);
    geometry.addGroup(3 * body.solid, body.faces.length - 3 * body.solid, 1);
    geometry.addGroup(3 * body.solid, body.faces.length - 3 * body.solid, 2);
    hair.colorSpace = THREE.SRGBColorSpace;
    const mesh = new THREE.Mesh(geometry, [
      new THREE.MeshStandardMaterial({ map, roughness: 0.58, color: 0xe8e0dc }),
      new THREE.MeshStandardMaterial({ map: hair, roughness: 0.7, side: THREE.DoubleSide, alphaTest: 0.6 }),
      // Drawn again on top, only the see-through edges: single hairs, brows and lashes stay soft.
      new THREE.MeshStandardMaterial({ map: hair, roughness: 0.7, side: THREE.DoubleSide, transparent: true, depthWrite: false, alphaTest: 0.03 }),
    ]);
    mesh.frustumCulled = false;
    return { body, mesh };
  }

  muscles(body, map, areas, sex) {
    areas.generateMipmaps = false;
    areas.minFilter = THREE.LinearFilter;
    const n = body.weld.length;
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(3 * n), 3));
    geometry.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(3 * n), 3));
    // x: 0 on the chest, 1 on the side of the shoulder. y: 1 on the legs. Tells which muscle a channel means.
    // z: 1 near a muscle; other parts of the body use the same bits of the picture.
    const where = new Uint8Array(4 * n);
    for (let i = 0; i < n; i++) {
      const w = body.weld[i];
      where[4 * i] = body.arm[w];
      where[4 * i + 1] = body.rest[3 * w + 1] < 0.62 * HEIGHT[sex] ? 255 : 0;
      where[4 * i + 2] = body.arm[w] === 1 ? 0 : 255;
    }
    geometry.setAttribute('where', new THREE.BufferAttribute(where, 4, true));
    geometry.setAttribute('uv', new THREE.BufferAttribute(body.uv, 2, true));
    geometry.setIndex(new THREE.BufferAttribute(body.faces, 1));
    const material = new THREE.MeshStandardMaterial({ map, color: 0xcad5e1, roughness: 0.62, side: THREE.DoubleSide });
    const uniforms = {
      areas: { value: areas },
      colours: { value: [0, 1, 2].map(() => new THREE.Color()) },
      paint: { value: 0 }, parts: { value: 0 }, crisp: { value: 1 },
    };
    material.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, uniforms);
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nattribute vec4 where;\nvarying vec4 vWhere;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvWhere = where;');
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <map_pars_fragment>', `#include <map_pars_fragment>\n${AREAS}`)
        .replace('#include <map_fragment>', '#include <map_fragment>\npaintMuscles(diffuseColor.rgb, sampledDiffuseColor.r);');
    };
    const mesh = new THREE.Mesh(geometry, material);
    mesh.frustumCulled = false;
    return { body, mesh, uniforms };
  }

  show(name) {
    for (const [other, { mesh }] of Object.entries(this.bodies)) {
      if (other === name) this.scene.add(mesh); else this.scene.remove(mesh);
    }
    const [before, now] = [this.name, name].map((x) => x?.split('-')[0]);
    this.name = name;
    // Another look at the same person keeps the view he turned and zoomed to.
    if (before !== now) this.frame(!before);
    this.wake();
  }

  /** `sizes`: 0 to 1 for chest, shoulders, quads and the rest of the body. */
  set(sizes, show, look) {
    this.next = { sizes, show, look };
    this.wake();
  }

  shape() {
    const loaded = this.bodies[this.name];
    if (!loaded || !this.next) return;
    const { sizes, show, look } = this.next;
    this.next = null;
    const { body, mesh, uniforms } = loaded;
    const shown = uniforms && show === 'color' ? sizes.map(() => strengthPart(50)) : sizes;
    grow(body, shown);
    if (uniforms) {
      // The rest of the body has no colour of its own.
      uniforms.colours.value.forEach((c, i) => c.setRGB(...levelColour(sizes[i]).map(SRGB)));
      uniforms.paint.value = show === 'size' ? 0 : 1;
      uniforms.parts.value = look === 'sections' ? 1 : 0;
      uniforms.crisp.value = shown.reduce((a, b) => a + b, 0) / shown.length;
    }
    const { position, normal } = mesh.geometry.attributes;
    for (let i = 0; i < body.weld.length; i++) {
      const k = 3 * body.weld[i];
      for (let c = 0; c < 3; c++) {
        position.array[3 * i + c] = body.points[k + c];
        normal.array[3 * i + c] = body.normals[k + c];
      }
    }
    position.needsUpdate = normal.needsUpdate = true;
  }

  resize() {
    const { clientWidth: w, clientHeight: h } = this.canvas;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.frame();
    this.wake();
  }

  /** Whole body in view; keeps the side he turned it to. */
  frame(start) {
    const h = HEIGHT[this.name?.split('-')[0]] ?? 1.82;
    const tall = Math.max(h * 1.06, h * 0.66 / this.camera.aspect);
    const distance = tall / (2 * Math.tan(THREE.MathUtils.degToRad(FOV / 2)));
    const from = start ? new THREE.Vector3(-0.35, 0.06, 1) : this.camera.position.clone().sub(this.controls.target);
    if (!from.lengthSq()) from.set(0, 0, 1);
    this.controls.target.set(0, h * 0.5, 0);
    this.camera.position.copy(this.controls.target).addScaledVector(from.normalize(), distance);
    this.controls.minDistance = distance * 0.35;
    this.controls.maxDistance = distance * 1.3;
    this.controls.update();
  }

  /** Degrees: 0 front, 90 one side, 180 back. For the checks. */
  turn(degrees) {
    const away = this.camera.position.distanceTo(this.controls.target);
    const a = degrees * Math.PI / 180;
    this.camera.position.copy(this.controls.target).add(new THREE.Vector3(-Math.sin(a) * away, 0, Math.cos(a) * away));
    this.controls.update();
    this.wake();
  }

  wake() {
    if (!this.over) this.raf ||= requestAnimationFrame(() => { this.raf = 0; this.draw(); });
  }

  draw() {
    this.shape();
    this.renderer.render(this.scene, this.camera);
    this.frames++;
  }

  /** Hands the memory and the 3D context back at once: iPhones allow few. */
  release() {
    this.over = true;
    cancelAnimationFrame(this.raf);
    this.size.disconnect();
    this.controls.dispose();
    this.canvas.removeEventListener('webglcontextlost', this.lost);
    this.canvas.removeEventListener('webglcontextrestored', this.back);
    for (const { mesh, pictures } of Object.values(this.bodies)) {
      for (const picture of pictures) picture.dispose();
      for (const material of [mesh.material].flat()) material.dispose();
      mesh.geometry.dispose();
    }
    this.renderer.dispose();
    this.renderer.forceContextLoss();
  }
}

let view = null;

function say(text) {
  $('note').textContent = text;
  $('note').hidden = !text;
}

function ordinal(n) {
  const t = n % 100;
  return n + (t > 10 && t < 14 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] ?? 'th');
}

function update() {
  const names = ['chest', 'shoulders', 'quads', 'rest'];
  const sizes = names.map((m) => muscleSize(state[m], state.weeks));
  names.forEach((m, i) => {
    $(`${m}-rank`).textContent = ordinal(state[m]);
    $(`${m}-size`).textContent = `${Math.round(sizes[i] * 100)}%`;
  });
  $('weeks-size').textContent = state.weeks;
  for (const name of ['sex', 'look', 'show']) {
    for (const button of $(name).children) button.setAttribute('aria-pressed', button.dataset.value === state[name]);
  }
  // Skin has no muscle colors.
  for (const button of $('show').children) button.disabled = state.look === 'skin';
  view?.set(sizes, state.show, state.look);
}

const wanted = () => state.sex + (state.look === 'skin' ? '-skin' : '');

async function body() {
  const [here, name] = [view, wanted()];
  if (!here) return;
  try {
    if (!here.bodies[name]) say('Loading…');
    await here.load(name);
    if (here !== view || name !== wanted()) return;
    say('');
    here.show(name);
    update();
  } catch (error) {
    if (here !== view || name !== wanted()) return;
    console.warn(error);
    say("Couldn't load the figure. Check your signal and reload.");
  }
}

function start() {
  const canvas = document.createElement('canvas');
  canvas.setAttribute('aria-label', 'Strength figure');
  $('stage').querySelector('canvas')?.remove();
  $('stage').prepend(canvas);
  try {
    view = new View(canvas, (lost) => say(lost ? '3D stopped. Reload the page.' : ''));
  } catch {
    view = null;
    canvas.remove();
    say("3D isn't available on this device.");
  }
  window.strengthFigure = { get view() { return view; }, state, update, body };
  body();
  update();
}

for (const name of ['chest', 'shoulders', 'quads', 'rest', 'weeks']) {
  $(name).value = state[name];
  $(name).addEventListener('input', () => { state[name] = +$(name).value; update(); });
}
for (const name of ['sex', 'look', 'show']) {
  $(name).addEventListener('click', (e) => {
    const value = e.target.closest('button')?.dataset.value;
    if (!value || value === state[name]) return;
    state[name] = value;
    update();
    if (name !== 'show') body();
  });
}
addEventListener('pagehide', () => { view?.release(); view = null; });
addEventListener('pageshow', (e) => { if (e.persisted) start(); });
start();
