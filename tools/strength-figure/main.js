// The Strength figure test page. Bundled with three.js into strength-figure/figure.js by bundle.mjs.
// Made-up numbers only: it reads nothing from an account or from this phone.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { readBody, grow, muscleSize, levelColour } from './core.js';

/* global VERSIONS */ // file → hash, filled in by bundle.mjs

const FOV = 12;
const HEIGHT = { male: 1.82, female: 1.71 };
const TINT = 0.8;
const $ = (id) => document.getElementById(id);
const state = { sex: 'male', show: 'both', chest: 73, shoulders: 73, quads: 73, weeks: 0 };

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

  async load(sex) {
    if (this.bodies[sex]) return this.bodies[sex];
    const url = (name) => new URL(`${name}?v=${VERSIONS[name]}`, import.meta.url).href;
    const [buffer, map] = await Promise.all([
      fetch(url(`${sex}.bin`)).then((r) => { if (!r.ok) throw new Error(r.status); return r.arrayBuffer(); }),
      new THREE.TextureLoader().loadAsync(url(`${sex}.webp`)),
    ]);
    if (this.over) { map.dispose(); return null; }
    if (this.bodies[sex]) { map.dispose(); return this.bodies[sex]; }
    map.colorSpace = THREE.SRGBColorSpace;
    map.flipY = false;
    map.anisotropy = 4;
    const body = readBody(buffer);
    const n = body.weld.length;
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(3 * n), 3));
    geometry.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(3 * n), 3));
    geometry.setAttribute('tint', new THREE.BufferAttribute(new Uint8Array(4 * n), 4, true));
    geometry.setAttribute('uv', new THREE.BufferAttribute(body.uv, 2, true));
    geometry.setIndex(new THREE.BufferAttribute(body.faces, 1));
    const material = new THREE.MeshStandardMaterial({ map, color: 0xcad5e1, roughness: 0.6, side: THREE.DoubleSide });
    material.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nattribute vec4 tint;\nvarying vec4 vTint;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvTint = tint;');
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying vec4 vTint;')
        // The picture's lines stay visible through the colour.
        .replace('#include <map_fragment>', `#include <map_fragment>
          float line = 0.35 + 0.65 * sampledDiffuseColor.r;
          if (vTint.a > 0.0) diffuseColor.rgb = mix(diffuseColor.rgb, vTint.rgb / vTint.a * line, ${TINT} * vTint.a);`);
    };
    const mesh = new THREE.Mesh(geometry, material);
    mesh.frustumCulled = false;
    return (this.bodies[sex] = { body, mesh });
  }

  show(sex) {
    for (const [name, { mesh }] of Object.entries(this.bodies)) {
      if (name === sex) this.scene.add(mesh); else this.scene.remove(mesh);
    }
    const first = !this.sex;
    this.sex = sex;
    this.frame(first);
    this.wake();
  }

  /** `sizes`: 0 to 1 per muscle. */
  set(sizes, show) {
    this.next = { sizes, show };
    this.wake();
  }

  shape() {
    const loaded = this.bodies[this.sex];
    if (!loaded || !this.next) return;
    const { sizes, show } = this.next;
    this.next = null;
    const { body, mesh } = loaded;
    grow(body, show === 'color' ? sizes.map(() => 0) : sizes);
    const colours = sizes.map((s) => levelColour(s).map((c) => 255 * (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)));
    const { position, normal, tint } = mesh.geometry.attributes;
    for (let i = 0; i < body.weld.length; i++) {
      const w = body.weld[i], k = 3 * w;
      for (let c = 0; c < 3; c++) {
        position.array[3 * i + c] = body.points[k + c];
        normal.array[3 * i + c] = body.normals[k + c];
      }
      let r = 0, g = 0, b = 0, a = 0;
      if (show !== 'size') {
        for (let m = 0; m < colours.length; m++) {
          const q = body.paint[m][w] / 255 * (1 - a);
          r += q * colours[m][0]; g += q * colours[m][1]; b += q * colours[m][2]; a += q;
        }
      }
      tint.array[4 * i] = r; tint.array[4 * i + 1] = g; tint.array[4 * i + 2] = b; tint.array[4 * i + 3] = 255 * a;
    }
    position.needsUpdate = normal.needsUpdate = tint.needsUpdate = true;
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
    const h = HEIGHT[this.sex] ?? 1.82;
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
    for (const { mesh } of Object.values(this.bodies)) {
      mesh.material.map.dispose();
      mesh.material.dispose();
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
  const names = ['chest', 'shoulders', 'quads'];
  const sizes = names.map((m) => muscleSize(state[m], state.weeks));
  names.forEach((m, i) => {
    $(`${m}-rank`).textContent = ordinal(state[m]);
    $(`${m}-size`).textContent = `${Math.round(sizes[i] * 100)}%`;
  });
  $('weeks-size').textContent = state.weeks;
  for (const name of ['sex', 'show']) {
    for (const button of $(name).children) button.setAttribute('aria-pressed', button.dataset.value === state[name]);
  }
  view?.set(sizes, state.show);
}

async function body() {
  const [here, sex] = [view, state.sex];
  if (!here) return;
  try {
    if (!here.bodies[sex]) say('Loading…');
    await here.load(sex);
    if (here !== view || sex !== state.sex) return;
    say('');
    here.show(sex);
    update();
  } catch (error) {
    if (here !== view || sex !== state.sex) return;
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

for (const name of ['chest', 'shoulders', 'quads', 'weeks']) {
  $(name).value = state[name];
  $(name).addEventListener('input', () => { state[name] = +$(name).value; update(); });
}
for (const name of ['sex', 'show']) {
  $(name).addEventListener('click', (e) => {
    const value = e.target.closest('button')?.dataset.value;
    if (!value || value === state[name]) return;
    state[name] = value;
    update();
    if (name === 'sex') body();
  });
}
addEventListener('pagehide', () => { view?.release(); view = null; });
addEventListener('pageshow', (e) => { if (e.persisted) start(); });
start();
