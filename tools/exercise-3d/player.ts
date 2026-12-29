// The 3D exercise player, bundled with three.js into exercise-3d/player.js by
// tools/build-exercise-3d.mjs. Never loaded by the app as it stands here.
//
// asset.ts, skin.ts and paint.ts are the upstream files, unchanged. This one is
// upstream's index.ts (github.com/cihataykas/talktofit-3d-exercises, MIT, see
// exercise-3d/LICENSES.txt) cut down and changed for this app:
//   · no slow spin and no tap-a-muscle: the camera moves only under a finger
//   · file addresses go through `url`, so the app can stamp each one (sw.js)
//   · colours come from the app's theme; the mistake colour is an option
//   · a lost GPU context is reported, the loop stops while the page is hidden,
//     and dispose() hands the GPU context back at once (iPhones allow few)
import * as THREE from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { Asset, readClip, type Framing, type Header, type RigHeader, type Sex } from './asset'
import { paintMuscles, paintSpot } from './paint'
import { Skin, type Weights } from './skin'

export interface Mistake {
  id: string
  region: string
}

export interface PlayerOptions {
  /** Full address of a data file, e.g. "clips/push-up-male.bin". */
  url: (path: string) => string
  accent: string
  bad: string
  onLost?: (lost: boolean) => void
}

const FOV = 6
const STEEL = [0xd4dcde, 0xbac1c2]
const ease = (t: number) => t * t * (3 - 2 * t)
const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches

interface View {
  target: THREE.Vector3
  from: THREE.Vector3
  distance: number
}

interface Loaded {
  skin: Skin
  group: THREE.Group
  body: THREE.BufferGeometry
  props: [joint: number | null, object: THREE.Object3D][]
  parts: THREE.Mesh[]
  rigid: THREE.Mesh[]
  texture: THREE.Texture
}

export class ExercisePlayer {
  private readonly renderer: THREE.WebGLRenderer
  private readonly scene = new THREE.Scene()
  private readonly camera = new THREE.PerspectiveCamera(FOV, 1, 0.1, 200)
  private readonly controls: OrbitControls
  private readonly size: ResizeObserver
  private readonly paint = {
    tint: { value: new THREE.Color() },
    gain: { value: 0 },
    most: { value: 0 },
  }
  private readonly request = new AbortController()
  private loaded: Loaded | null = null
  private raf = 0
  private last = 0
  private clock = 0
  private running = true
  private disposed = false
  private weights: Weights = { good: 1 }
  private change: { from: Weights; to: string; time: number } | null = null
  private move: { from: View; to: View; time: number } | null = null
  private home: View | null = null
  private opacity: number[] = []
  private mistake: Mistake | null = null

  constructor(
    readonly canvas: HTMLCanvasElement,
    private readonly options: PlayerOptions,
  ) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true })
    this.renderer.setPixelRatio(Math.min(2, devicePixelRatio))
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0xb9c3cf, 1.5))
    for (const [strength, ...at] of [[2.1, -2.5, 5, 3.5], [0.9, 2, 2, -3], [0.5, 1, 0, 2]]) {
      const light = new THREE.DirectionalLight(0xffffff, strength)
      light.position.set(at[0], at[1], at[2])
      this.scene.add(light)
    }
    this.controls = new OrbitControls(this.camera, canvas)
    this.controls.enablePan = false
    // Never from under the floor.
    this.controls.maxPolarAngle = 0.54 * Math.PI
    this.controls.addEventListener('start', () => (this.move = null))
    this.controls.addEventListener('change', () => this.wake())
    this.size = new ResizeObserver(() => this.resize())
    this.size.observe(canvas)
    canvas.addEventListener('webglcontextlost', this.onLost)
    canvas.addEventListener('webglcontextrestored', this.onBack)
    document.addEventListener('visibilitychange', this.onVisible)
  }

  private readonly onLost = () => {
    if (!this.disposed) this.options.onLost?.(true)
  }

  private readonly onBack = () => {
    if (this.disposed) return
    this.options.onLost?.(false)
    this.wake()
  }

  private readonly onVisible = () => {
    if (document.hidden) {
      cancelAnimationFrame(this.raf)
      this.raf = 0
      this.last = 0
    } else this.wake()
  }

  get playing() {
    return this.running
  }

  get frame() {
    return Math.floor(this.clock)
  }

  get frames() {
    return this.loaded?.skin.frames ?? 0
  }

  /** The frame furthest from the start: the bottom of a squat, the top of a curl. */
  get peak() {
    if (!this.loaded) return 0
    const { skin } = this.loaded
    skin.pose(0, { good: 1 })
    const start = skin.points.slice()
    let [peak, most] = [0, 0]
    for (let step = 1; step < 16; step++) {
      const frame = Math.round((step * skin.frames) / 16)
      skin.pose(frame, { good: 1 })
      let far = 0
      for (let i = 0; i < start.length; i++) far += (skin.points[i] - start[i]) ** 2
      if (far > most) [peak, most] = [frame, far]
    }
    this.draw()
    return peak
  }

  private async get(path: string) {
    const response = await fetch(this.options.url(path), { signal: this.request.signal })
    if (!response.ok) throw new Error(`${response.status} for ${path}`)
    return response
  }

  private async pair<H extends Header>(folder: string, name: string) {
    const [header, bytes] = await Promise.all([
      this.get(`${folder}/${name}.json`).then((r) => r.json() as Promise<H>),
      this.get(`${folder}/${name}.bin`).then((r) => r.arrayBuffer()),
    ])
    return new Asset<H>(header, bytes)
  }

  private async picture(sex: Sex) {
    const texture = await new THREE.TextureLoader().loadAsync(this.options.url(`skins/${sex}.jpg`))
    texture.colorSpace = THREE.SRGBColorSpace
    // The rigs count v from the top of the picture.
    texture.flipY = false
    texture.needsUpdate = true
    texture.anisotropy = 4
    return texture
  }

  /** Loads the one exercise this player shows. `opacity`: strength per muscle, 0 to 1. */
  async load(id: string, sex: Sex, opacity: number[] = []) {
    const clip = readClip(await (await this.get(`clips/${id}-${sex}.bin`)).arrayBuffer())
    const { rig, prop, stationary, pieces = [], rigid = [] } = clip.header
    const shared = new Map<string, Promise<Asset>>()
    const gear = (name: string) => {
      if (!shared.has(name)) shared.set(name, this.pair('equipment', name))
      return shared.get(name)!
    }
    const [bones, moving, fixed, texture, ...machine] = await Promise.all([
      this.pair<RigHeader>('rigs', rig),
      prop ? gear(prop) : null,
      stationary ? gear(stationary) : null,
      this.picture(sex),
      ...[...pieces.map(([name]) => name), ...rigid].map(gear),
    ])
    if (this.disposed) {
      texture.dispose()
      return false
    }
    const skin = new Skin(clip, bones)

    const group = new THREE.Group()
    const body = new THREE.BufferGeometry()
    const count = skin.weld.length
    for (const [name, size] of [['position', 3], ['normal', 3], ['paint', 1]] as const) {
      body.setAttribute(name, new THREE.BufferAttribute(new Float32Array(count * size), size))
    }
    body.setAttribute('uv', new THREE.BufferAttribute(bones.array('uv', Uint16Array), 2, true))
    body.setIndex(new THREE.BufferAttribute(skin.indices, 1))
    const figure = new THREE.Mesh(body, this.skinMaterial(texture))
    figure.frustumCulled = false
    group.add(figure)

    if (fixed) group.add(equipment(fixed))
    const props: Loaded['props'] = []
    if (moving) {
      const mesh = equipment(moving)
      const joints = skin.propJoints.length ? skin.propJoints : [null]
      joints.forEach((joint, i) => props.push([joint, i ? mesh.clone() : mesh]))
      group.add(...props.map(([, object]) => object))
    }
    const parts: THREE.Mesh[] = []
    for (const part of clip.header.parts ?? []) {
      const mesh = primitive(part)
      group.add(mesh)
      if (part.length === 4) parts.push(mesh)
      else stretch(mesh, part, 4)
    }
    machine.forEach((asset, i) => {
      const mesh = equipment(asset as Asset)
      if (i < pieces.length) place(mesh, pieces[i].slice(1) as number[], 0)
      group.add(mesh)
    })
    const turning = rigid.length ? (group.children.slice(-rigid.length) as THREE.Mesh[]) : []
    if (clip.header.shadows) group.add(floor(clip.header.shadows))
    this.scene.add(group)
    this.loaded = { skin, group, body, props, parts, rigid: turning, texture }

    this.opacity = opacity.map((o) => 0.8 * o)
    this.home = this.view(clip.header.camera)
    this.controls.minDistance = this.home.distance * 0.35
    this.controls.maxDistance = this.home.distance * 1.6
    this.look(this.home)
    this.draw()
    this.repaint()
    this.wake()
    return true
  }

  play() {
    this.running = true
    this.wake()
  }

  pause() {
    this.running = false
    this.wake()
  }

  seek(frame: number) {
    if (!this.frames) return
    this.clock = ((Math.round(frame) % this.frames) + this.frames) % this.frames
    this.draw()
    this.wake()
  }

  /** Show a mistake and mark its place on the body, or the correct form with null. */
  show(mistake: Mistake | null) {
    if (!this.loaded) return
    this.mistake = mistake
    const to = mistake ? mistake.id : 'good'
    if (still()) {
      this.change = null
      this.weights = { [to]: 1 }
      this.draw()
    } else {
      this.change = this.weights[to] === 1 ? null : { from: { ...this.weights }, to, time: 0 }
    }
    const guide = mistake && this.loaded.skin.clip.header.guides?.[mistake.id]
    const view = guide ? this.near(guide) : this.home
    if (view) this.go(view)
    this.repaint()
    this.wake()
  }

  dispose() {
    if (this.disposed) return
    this.disposed = true
    this.request.abort()
    cancelAnimationFrame(this.raf)
    this.size.disconnect()
    this.controls.dispose()
    this.canvas.removeEventListener('webglcontextlost', this.onLost)
    this.canvas.removeEventListener('webglcontextrestored', this.onBack)
    document.removeEventListener('visibilitychange', this.onVisible)
    if (this.loaded) {
      this.scene.remove(this.loaded.group)
      this.loaded.group.traverse((object) => {
        if (!(object instanceof THREE.Mesh)) return
        object.geometry.dispose()
        for (const material of [object.material].flat() as THREE.Material[]) {
          if (material instanceof THREE.MeshBasicMaterial) material.map?.dispose()
          material.dispose()
        }
      })
      this.loaded.texture.dispose()
      this.loaded = null
    }
    this.renderer.dispose()
    this.renderer.forceContextLoss()
  }

  private skinMaterial(map: THREE.Texture) {
    const material = new THREE.MeshStandardMaterial({ map, color: 0xcad5e1, roughness: 0.6, side: THREE.DoubleSide })
    material.onBeforeCompile = (shader) => {
      for (const [name, uniform] of Object.entries(this.paint)) shader.uniforms['paint_' + name] = uniform
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nattribute float paint;\nvarying float vPaint;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvPaint = paint;')
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          '#include <common>\nvarying float vPaint;\nuniform vec3 paint_tint;\nuniform float paint_gain, paint_most;',
        )
        .replace(
          '#include <map_fragment>',
          `#include <map_fragment>
          float mark = smoothstep(0.0, 1.0, clamp(vPaint * paint_gain, 0.0, 1.0));
          diffuseColor.rgb = mix(diffuseColor.rgb, paint_tint, paint_most * mark);`,
        )
    }
    return material
  }

  private repaint() {
    if (!this.loaded) return
    const { skin, body } = this.loaded
    const radius = this.mistake && skin.clip.header.guides?.[this.mistake.id]?.radius
    const spot = this.mistake && radius ? paintSpot(skin, this.mistake.region, radius) : null
    const weights = spot ?? paintMuscles(skin, this.opacity)
    const { tint, gain, most } = this.paint
    tint.value.set(spot ? this.options.bad : this.options.accent)
    most.value = spot ? 0.9 : 0.8
    gain.value = spot ? 1.2 : 1
    const paint = body.getAttribute('paint') as THREE.BufferAttribute
    skin.weld.forEach((id, i) => paint.setX(i, weights[id]))
    paint.needsUpdate = true
  }

  private draw() {
    if (!this.loaded) return
    const { skin, body, props, parts, rigid } = this.loaded
    skin.pose(this.frame, this.weights)
    const position = body.getAttribute('position').array as Float32Array
    const normal = body.getAttribute('normal').array as Float32Array
    for (let i = 0; i < skin.weld.length; i++) {
      const k = 3 * skin.weld[i]
      for (let c = 0; c < 3; c++) {
        position[3 * i + c] = skin.points[k + c]
        normal[3 * i + c] = skin.normals[k + c]
      }
    }
    body.getAttribute('position').needsUpdate = true
    body.getAttribute('normal').needsUpdate = true
    for (const [joint, object] of props) {
      if (joint === null) object.position.copy(skin.bar)
      else skin.hold(joint, object.position, object.quaternion)
    }
    parts.forEach((part, i) => stretch(part, skin.ends, 6 * i))
    rigid.forEach((part, i) => place(part, skin.places, 7 * i))
  }

  private wake() {
    if (this.disposed || document.hidden) return
    this.raf ||= requestAnimationFrame((time) => this.tick(time))
  }

  private tick(time: number) {
    this.raf = 0
    if (this.disposed) return
    // A page in the background must not jump ahead when it comes back.
    const dt = Math.min(1 / 12, this.last ? (time - this.last) / 1000 : 0)
    this.last = time
    let stale = false
    if (this.loaded) {
      if (this.change) {
        const change = this.change
        change.time += dt
        const t = Math.min(1, change.time / 0.6)
        this.weights = Object.fromEntries(Object.entries(change.from).map(([k, w]) => [k, w * (1 - ease(t))]))
        this.weights[change.to] = (this.weights[change.to] ?? 0) + ease(t)
        if (t === 1) {
          this.weights = { [change.to]: 1 }
          this.change = null
        }
        stale = true
      }
      if (this.move) {
        const move = this.move
        move.time += dt
        const t = ease(Math.min(1, move.time / 0.44))
        this.look({
          target: move.from.target.clone().lerp(move.to.target, t),
          from: move.from.from.clone().lerp(move.to.from, t).normalize(),
          distance: move.from.distance + (move.to.distance - move.from.distance) * t,
        })
        if (t === 1) this.move = null
      }
      if (this.running) {
        const before = this.frame
        const rush = this.loaded.skin.rushes ? (this.weights.tempo ?? 0) : 0
        const fps = this.loaded.skin.clip.header.fps ?? 30
        this.clock = (this.clock + dt * fps * (1 + rush)) % this.frames
        stale ||= before !== this.frame
      }
      if (stale) this.draw()
    }
    this.renderer.render(this.scene, this.camera)
    if (this.loaded && (this.running || this.change || this.move)) this.wake()
    else this.last = 0
  }

  private view({ center, from, height, width }: Framing): View {
    const tall = Math.max(height, width / this.camera.aspect)
    return {
      target: new THREE.Vector3(...center),
      from: new THREE.Vector3(...from).normalize(),
      distance: tall / (2 * Math.tan(THREE.MathUtils.degToRad(FOV / 2))),
    }
  }

  /** A mistake, from its own side but only half as close: right up to it, a phone cut the head off. */
  private near(guide: Framing): View {
    const [close, home] = [this.view(guide), this.home!]
    return {
      target: close.target.lerp(home.target, 0.5),
      from: close.from,
      distance: Math.max(close.distance, (close.distance + home.distance) / 2),
    }
  }

  private look({ target, from, distance }: View) {
    this.controls.target.copy(target)
    this.camera.position.copy(target).addScaledVector(from, distance)
    this.camera.lookAt(target)
  }

  private go(to: View) {
    if (still()) return this.look(to)
    const from = this.camera.position.clone().sub(this.controls.target)
    const distance = from.length()
    this.move = { from: { target: this.controls.target.clone(), from: from.normalize(), distance }, to, time: 0 }
  }

  private resize() {
    const { clientWidth, clientHeight } = this.canvas
    if (!clientWidth || !clientHeight) return
    this.renderer.setSize(clientWidth, clientHeight, false)
    this.camera.aspect = clientWidth / clientHeight
    this.camera.updateProjectionMatrix()
    const header = this.loaded?.skin.clip.header
    if (header) {
      this.home = this.view(header.camera)
      const guide = this.mistake && header.guides?.[this.mistake.id]
      this.move = null
      this.look(guide ? this.near(guide) : this.home)
    }
    this.wake()
  }
}

function equipment(asset: Asset<Header>) {
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(asset.floats('positions'), 3))
  geometry.setAttribute('normal', new THREE.BufferAttribute(asset.floats('normals'), 3))
  geometry.setIndex(new THREE.BufferAttribute(asset.array('indices', Uint16Array), 1))
  let start = 0
  const materials = asset.header.colors.map((color, i) => {
    geometry.addGroup(start, asset.header.counts[i], i)
    start += asset.header.counts[i]
    return new THREE.MeshStandardMaterial({ color, roughness: 0.6, side: THREE.DoubleSide })
  })
  return new THREE.Mesh(geometry, materials)
}

/** Benches, bands and machines are made of cylinders, boxes and balls. */
function primitive([shape, width, depth, color]: number[]) {
  const geometry =
    shape === 0 ? new THREE.CylinderGeometry(0.5, 0.5, 1, 24) : shape === 1 ? new THREE.BoxGeometry() : new THREE.SphereGeometry(0.5, 24, 16)
  const roughness = STEEL.includes(color) ? 0.35 : 0.72
  const mesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ color, roughness }))
  mesh.scale.set(width, 1, depth)
  return mesh
}

const up = new THREE.Vector3(0, 1, 0)
const head = new THREE.Vector3()
const tail = new THREE.Vector3()

function stretch(mesh: THREE.Mesh, ends: ArrayLike<number>, at: number) {
  tail.set(ends[at], ends[at + 1], ends[at + 2])
  head.set(ends[at + 3], ends[at + 4], ends[at + 5])
  const length = tail.distanceTo(head)
  mesh.visible = length > 0.0001
  if (!mesh.visible) return
  mesh.position.lerpVectors(tail, head, 0.5)
  mesh.scale.y = length
  mesh.quaternion.setFromUnitVectors(up, head.sub(tail).divideScalar(length))
}

function place(mesh: THREE.Mesh, at: ArrayLike<number>, i: number) {
  mesh.position.set(at[i], at[i + 1], at[i + 2])
  mesh.quaternion.set(at[i + 3], at[i + 4], at[i + 5], at[i + 6]).normalize()
}

function floor(spots: [number, number, number, number][]) {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 512
  const ctx = canvas.getContext('2d')!
  for (const [x, z, radius, opacity] of spots) {
    const [cx, cy, r] = [(x + 1.25) * 204.8, (z + 1.25) * 204.8, radius * 204.8]
    const fade = ctx.createRadialGradient(cx, cy, 0, cx, cy, r)
    fade.addColorStop(0, `rgba(0, 0, 0, ${opacity})`)
    fade.addColorStop(1, 'rgba(0, 0, 0, 0)')
    ctx.fillStyle = fade
    ctx.fillRect(0, 0, 512, 512)
  }
  const map = new THREE.CanvasTexture(canvas)
  const mesh = new THREE.Mesh(
    new THREE.PlaneGeometry(2.5, 2.5),
    new THREE.MeshBasicMaterial({ map, transparent: true, depthWrite: false }),
  )
  mesh.rotation.x = -Math.PI / 2
  return mesh
}
