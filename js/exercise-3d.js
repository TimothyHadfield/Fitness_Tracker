// The full-screen 3D figure behind an exercise's name (2026-12-29).
//
// Tim: "that talktofit app is pretty cool. Is there any way we could apply that
// to our fitness app?" and "alright Start adding the Talktofit designs to the
// Fitness app now."
//
// ⚠️ LOADED ONLY WHEN A NAME IS TAPPED (exerciseLabel in js/ui.js imports it
// then). So are the figure's files and three.js itself, about 2 MB the first
// time; sw.js keeps them. Nothing 3D is ever in the app's own start-up.
//
// ⚠️ EVERY FAILURE STAYS IN HERE. The runner may be open underneath with a set
// half typed: no signal, no WebGL and a lost GPU context each end in one short
// line and a working close button, never in a thrown error.
import { el, icon, iconBtn, leave, setChildren, wireSegmented, trackSurface } from './ui.js';
import { store } from './store.js';
import { moveFor } from './exercise-moves.js';
import { LIFTS, FILES } from './exercise-3d-data.js';

/** The address of one file. The version makes it safe to keep for good. */
export const fileUrl = (path) => new URL(`../exercise-3d/${path}?v=${FILES[path]}`, import.meta.url).href;

/** Strongest muscle at full colour, the rest in proportion. */
export const paintStrength = (shares) => {
  const top = Math.max(...shares);
  return shares.map((s) => s / top);
};

const canDraw = () => {
  try {
    const gl = document.createElement('canvas').getContext('webgl2');
    if (!gl) return false;
    // Handed straight back: an iPhone allows only a few at once.
    const ext = gl.getExtension('WEBGL_lose_context');
    if (ext) ext.loseContext();
    return true;
  } catch (_) { return false; }
};
const stillWanted = () => Boolean(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
const token = (name) => window.getComputedStyle(document.documentElement).getPropertyValue(name).trim();

let isOpen = false;

/** Open the figure for an exercise. Does nothing if there is none. */
export function openExercise3D({ exercise, name, opener = document.activeElement }) {
  const id = moveFor(exercise);
  const lift = id && LIFTS[id];
  if (!lift || isOpen) return null;
  isOpen = true;

  let player = null;
  let canvas = null;
  let attempt = 0;
  let quit = () => {};
  let closed = false;
  let mistake = -1;                 // -1 = correct form
  let last = 0;                     // the mistake to come back to

  /* ---------- the parts ---------- */
  const msg = el('div', { class: 'ex3d-msg', role: 'status' });
  const stage = el('div', { class: 'ex3d-stage' }, msg);
  const caption = el('div', { class: 'ex3d-caption', 'aria-live': 'polite' });
  const prev = iconBtn('left', 'Previous mistake', () => step(-1), 'icon-btn ex3d-arrow');
  const next = iconBtn('right', 'Next mistake', () => step(1), 'icon-btn ex3d-arrow');
  const playBtn = el('button', { class: 'icon-btn ex3d-play', onClick: () => {
    if (!player) return;
    if (player.playing) player.pause(); else player.play();
    drawPlay();
  } });
  const seg = (on, text, pick) => el('button', {
    class: 'seg', role: 'tab', 'aria-selected': String(on), text, onClick: pick,
  });
  const good = seg(true, 'Correct form', () => show(-1));
  const bad = seg(false, 'Mistakes', () => { if (mistake < 0) show(last); });
  const root = el('div', {
    class: 'ex3d', role: 'dialog', 'aria-modal': 'true', 'aria-label': name, tabindex: '-1',
  },
    el('div', { class: 'ex3d-top' },
      el('div', { class: 'ex3d-name', text: name }),
      iconBtn('x', 'Close', () => close(), 'icon-btn ex3d-close')),
    stage,
    el('div', { class: 'ex3d-foot' },
      el('div', { class: 'ex3d-line' }, prev, caption, next),
      el('div', { class: 'ex3d-controls' }, playBtn,
        lift.mistakes.length ? el('div', { class: 'segmented', role: 'tablist' }, good, bad) : null)),
  );

  /* ---------- what is showing ---------- */
  function drawPlay() {
    const playing = Boolean(player && player.playing);
    const label = playing ? 'Pause' : 'Play';
    playBtn.setAttribute('aria-label', label);
    playBtn.title = label;
    playBtn.disabled = !player;
    setChildren(playBtn, icon(playing ? 'pause' : 'play'));
  }
  function draw() {
    const on = mistake >= 0;
    good.setAttribute('aria-selected', String(!on));
    bad.setAttribute('aria-selected', String(on));
    // Hidden, not removed: nothing may move when the switch is tapped.
    for (const b of [prev, next]) b.style.visibility = on && lift.mistakes.length > 1 ? '' : 'hidden';
    setChildren(caption, on
      ? [el('div', { class: 'ex3d-mistake', text: lift.mistakes[mistake][2] }),
        lift.mistakes.length > 1 ? el('div', { class: 'ex3d-count', text: `${mistake + 1} of ${lift.mistakes.length}` }) : null]
      : el('div', { text: lift.muscles.slice(0, 3).map(([m]) => m).join(' · ') }));
  }
  function show(i) {
    mistake = i;
    if (i >= 0) last = i;
    draw();
    if (player) player.show(i < 0 ? null : { id: lift.mistakes[i][0], region: lift.mistakes[i][1] });
  }
  function step(by) {
    const n = lift.mistakes.length;
    show((mistake + by + n) % n);
  }
  function say(text, retry = false) {
    setChildren(msg, text, retry ? el('button', { class: 'btn small', text: 'Try again', onClick: () => load() }) : null);
    msg.style.display = text ? '' : 'none';
  }

  /* ---------- loading ---------- */
  async function load() {
    const mine = ++attempt;
    const stale = () => closed || mine !== attempt;
    drop();
    say('Loading…');
    let fresh = null;
    // Closed half way through: stop the download and hand the GPU back now.
    quit = () => { if (fresh) fresh.dispose(); };
    try {
      if (!canDraw()) { say('This device can’t show 3D.'); return; }
      const profile = await store.getProfile().catch(() => null);
      const sex = profile && profile.gender === 'female' ? 'female' : 'male';
      // A failed import can be remembered by the browser for its exact address,
      // so a second try asks for a new one. sw.js files both under one key.
      const again = mine > 1 ? `&try=${mine}` : '';
      const { ExercisePlayer } = await import(fileUrl('player.js') + again);
      if (stale()) return;
      canvas = el('canvas', { class: 'ex3d-canvas', role: 'img', 'aria-label': `${name} in 3D` });
      stage.prepend(canvas);
      fresh = new ExercisePlayer(canvas, {
        url: fileUrl,
        accent: token('--accent'),
        bad: token('--danger'),
        onLost: (lost) => { if (!closed) say(lost ? 'The 3D view stopped.' : '', lost); },
      });
      if (stillWanted()) fresh.pause();
      const done = await fresh.load(id, sex, paintStrength(lift.shares));
      if (!done || stale()) { fresh.dispose(); return; }
      player = fresh;
      // Reduced motion: held at the working end of the lift, and Play still plays.
      if (!player.playing) player.seek(player.peak);
      say('');
      if (mistake >= 0) show(mistake);
      drawPlay();
    } catch (err) {
      if (fresh) { try { fresh.dispose(); } catch (_) { /* already gone */ } }
      if (stale()) return;
      console.warn('[3d]', err);
      if (canvas) { canvas.remove(); canvas = null; }
      say(navigator.onLine === false ? 'Needs internet the first time.' : 'This didn’t load.', true);
    }
  }
  function drop() {
    if (player) { try { player.dispose(); } catch (_) { /* already gone */ } }
    player = null;
    if (canvas) canvas.remove();
    canvas = null;
    drawPlay();
  }

  /* ---------- closing ----------
   * The phone's Back closes this and leaves the workout where it was: opening
   * adds one history entry with the SAME address, so no route changes and the
   * runner underneath is never redrawn. */
  function shut() {
    if (closed) return;
    closed = true;
    isOpen = false;
    untrack();
    window.removeEventListener('popstate', shut);
    document.removeEventListener('keydown', onKey, true);
    try { quit(); } catch (_) { /* already gone */ }
    player = null;
    leave(root);
    if (opener && opener.isConnected && typeof opener.focus === 'function') opener.focus({ preventScroll: true });
  }
  function close() {
    if (closed) return;
    const ours = Boolean(window.history.state && window.history.state.ex3d);
    shut();
    if (ours) window.history.back();
  }
  function onKey(e) {
    if (e.key === 'Escape') { e.stopPropagation(); close(); return; }
    if (e.key !== 'Tab') return;
    const stops = [...root.querySelectorAll('button')].filter((b) => !b.disabled && b.style.visibility !== 'hidden');
    const at = stops.indexOf(document.activeElement);
    const to = e.shiftKey ? (at <= 0 ? stops.length - 1 : at - 1) : (at + 1) % stops.length;
    e.preventDefault();
    stops[to].focus();
  }

  const untrack = trackSurface(shut);
  window.history.pushState({ ...window.history.state, ex3d: true }, '');
  window.addEventListener('popstate', shut);
  document.addEventListener('keydown', onKey, true);
  document.body.append(root);
  wireSegmented(root);
  draw();
  drawPlay();
  root.focus({ preventScroll: true });
  load();
  return { close };
}
