import "@fontsource/pixelify-sans/500.css";
import "@fontsource/pixelify-sans/700.css";
import "./style.css";
import { createInput } from "./input.js";
import { createPad } from "./pad.js";
import { createRenderer } from "./render.js";
import { newRun, recompute, enterDistrict, update, nextWave, startWave, darkness, stayOut, rainAt } from "./game.js";
import { show, renderTitle, renderHangar, renderLevelUp, renderPaused, renderEnd, updateHud } from "./ui.js";
import { botMove, botShop, botLevelUp } from "./bot.js";
import { play, setRain, probe, SFX_NAMES } from "./audio.js";
import { toggle as toggleFullscreen, syncButtons as syncFs } from "./fullscreen.js";
import { updateMusic, stinger, musicState, renderPreview, musicEnabled } from "./music.js";
import { WAVES, DISTRICT_WAVES, districtOf, pastCurfew } from "./content.js";
import { getMeta, saveSettings, allowedWeapons, recordProgress, recordEnd, saveRun, loadRun, savedRunSummary, unlockForSession } from "./meta.js";

// URL knobs for testing: see the test hooks block at the end of this file
const params = new URLSearchParams(location.search);
const BOT = params.has("bot");
const TIME_SCALE = Math.max(0.1, Math.min(16, +params.get("ts") || 1));
const STEP = 1 / 60;

const canvas = document.getElementById("game");
if (params.has("sheet")) { (await import("./sheet.js")).drawSheet(canvas); throw new Error("sprite sheet mode"); }
if (params.has("sheet2")) { (await import("./sheet2.js")).drawSheet2(canvas); throw new Error("sprite sheet mode"); }
const hudEl = document.getElementById("hud");
const input = createInput(canvas);
const renderer = createRenderer(canvas);
renderer.setZoom(getMeta().settings.zoom || "close");
renderer.setShaders(getMeta().settings.shaders !== false && !params.has("noshaders"));   // on by default; ?noshaders for a quick compare
renderer.setCrt(params.has("crt") || !!getMeta().settings.crt);   // the retro screen: off by default; ?crt to try it
if (params.has("gloss")) renderer.setGloss(params.get("gloss"));

if (params.has("unlockall")) unlockForSession();
const saved = getMeta().settings;   // last choices, unless the URL says otherwise
const opts = {
  chassis: params.get("chassis") || saved.chassis || "warden",
  start: params.get("start") || saved.start || "autocannon",
  ventMode: params.get("vent") === "energy" ? "energy" : "all",   // full shutdown; ?vent=energy keeps the old test mode
  seed: params.has("seed") ? +params.get("seed") : null,
  targeting: params.get("target") || saved.targeting || "crowd",
  tod: params.get("tod"),
};
let run = null, paused = false, acc = 0, last = performance.now(), shownPhase = "";

function deploy() {
  if (!BOT) saveSettings({ chassis: opts.chassis, start: opts.start, targeting: opts.targeting });
  run = newRun({ seed: opts.seed ?? (Date.now() >>> 0), chassis: opts.chassis, start: opts.start, ventMode: opts.ventMode, targeting: opts.targeting, tod: opts.tod, allowed: allowedWeapons() });
  if (params.has("wave")) { run.wave = Math.max(0, Math.min(40, +params.get("wave") - 1)); run.endless = run.wave >= WAVES.length; if (run.wave >= 5) { enterDistrict(run); run.arriving = false; } startWave(run); }   // ?wave=16 is past curfew +1; the city is that wave's district
  else if (!BOT && !params.has("nointro") && (!params.has("go") || params.has("intro"))) { run.intro = { t: 0 }; run.events.push({ type: "dropship" }); }   // round 1: the drop (?go test runs skip it unless &intro)
  paused = false; acc = 0; shownPhase = "";
  input.reset();
  syncScreens();
}

/** A new district: the dropship sets the mech down again (not for the bot or ?nointro) */
function arrive() {
  if (!run.arriving) return;
  run.arriving = false;
  if (!BOT && !params.has("nointro")) { run.intro = { t: 0 }; run.events.push({ type: "dropship" }); }
}

function toTitle() {
  if (run && !run.ended && run.phase === "combat") { run.ended = true; recordEnd(run); }   // abandoned
  run = null; paused = false;
  hudEl.hidden = true;
  renderTitle(opts, deploy, resumeRun);
}

function resumeRun() {
  const r = loadRun(newRun);
  if (!r) return toTitle();
  run = r; paused = false; acc = 0; shownPhase = "";
  input.reset();
  syncScreens();
}

function syncScreens() {
  if (!run) return;
  const key = run.phase + (paused ? "+p" : "");
  if (key === shownPhase) return;
  shownPhase = key;
  hudEl.hidden = run.phase !== "combat";
  if (run.phase === "combat") {
    if (paused) renderPaused(run, resume, toTitle);
    else show(null);
  } else if (run.phase === "levelup") {
    input.reset();
    recordProgress(run, run.wave + 2); saveRun(run);
    if (BOT) { setTimeout(() => { botLevelUp(run); syncScreens(); }, 300); }
    renderLevelUp(run, syncScreens);
  } else if (run.phase === "hangar") {
    input.reset();
    recordProgress(run, run.wave + 2); saveRun(run);
    if (BOT) { botShop(run); setTimeout(() => { nextWave(run); arrive(); syncScreens(); }, 400); }
    renderHangar(run, () => { opts.targeting = run.targeting; nextWave(run); arrive(); syncScreens(); });
  } else {
    if (!run.ended) { run.ended = true; recordEnd(run); }
    if (BOT && run.phase === "won" && params.has("endless")) setTimeout(stay, 400);
    renderEnd(run, deploy, toTitle, stay);
  }
}

function stay() {   // after the wave-5 boss: carry on past curfew instead of extracting
  if (run?.phase !== "won") return;
  stayOut(run); run.ended = false;
  syncScreens();
}

function pause() { if (run?.phase === "combat" && !paused) { paused = true; input.reset(); syncScreens(); } }
function resume() { paused = false; last = performance.now(); syncScreens(); }

const pad = createPad({ onPause: () => (paused ? resume() : pause()), inCombat: () => !!run && run.phase === "combat" && !paused });
hudEl.querySelector(".pause").addEventListener("click", pause);
hudEl.querySelector(".fs").addEventListener("click", () => toggleFullscreen());
syncFs();
addEventListener("keydown", (e) => {
  if (e.code === "Escape" || e.code === "KeyP") paused ? resume() : pause();
  if (e.code === "KeyF" && !e.repeat && !(e.target instanceof HTMLInputElement)) toggleFullscreen();
});
if (!BOT) {
  document.addEventListener("visibilitychange", () => { if (document.hidden) pause(); });
  addEventListener("blur", pause);
}

// One bad frame must never freeze the game: the next frame is always scheduled first, and an
// error is reported on screen (once per message) while the loop carries on.
// The bar stays until tapped (a freeze would otherwise hide the only clue), and the title screen shows
// the saved error with a Copy button. `count` says whether it happened once or on every frame.
const seenErrors = new Map();
function reportError(err) {
  const msg = String(err?.message || err);
  const seen = seenErrors.get(msg);
  if (seen) {   // a repeat: just count it (every 60th, so an error on every frame doesn't hammer storage)
    if (++seen.count % 60 === 0 || seen.count < 5) { try { localStorage.setItem("mech.lastError", JSON.stringify(seen)); } catch {} }
    return;
  }
  console.error(err);
  const info = { msg, count: 1, stack: String(err?.stack || "").split("\n").slice(0, 8).join("\n"), at: new Date().toISOString(),
    wave: run ? run.wave + 1 : null, waveTime: run ? +run.waveTime.toFixed(1) : null, phase: run?.phase, chassis: run?.chassisKey,
    weapons: run?.weapons.map((w) => w.key + w.tier), enemies: run?.enemies.length, ua: navigator.userAgent };
  seenErrors.set(msg, info);
  try { localStorage.setItem("mech.lastError", JSON.stringify(info)); } catch {}
  let el = document.getElementById("errbar");
  if (!el) { el = document.createElement("div"); el.id = "errbar"; el.onclick = () => { el.hidden = true; }; document.body.appendChild(el); }
  el.textContent = `Something went wrong: ${msg} · wave ${info.wave ?? "-"} (tap to hide; it's saved on the title screen)`;
  el.hidden = false;
}

let lastFrameAt = performance.now(), simSeen = { t: -1, at: 0 };
function frame(now) {
  requestAnimationFrame(frame);
  lastFrameAt = performance.now();
  try { pad.poll(); step(now); } catch (err) { reportError(err); }
}

// Watchdog for freezes that throw nothing: the browser stops giving us frames, or frames arrive but
// the simulation doesn't advance, or the canvas loses its graphics context. Runs on a timer (like the
// music), so it still fires when the frame loop doesn't; whatever it sees lands in mech.lastError.
setInterval(() => {
  if (!run || run.phase !== "combat" || paused || document.visibilityState !== "visible") { simSeen.t = -1; return; }
  const now = performance.now();
  if (now - lastFrameAt > 2500) reportError(new Error(`no frames for ${((now - lastFrameAt) / 1000).toFixed(0)}s`));
  const clock = run.waveTime + (run.intro ? run.intro.t : 0);   // the round-1 drop holds the wave clock but runs its own
  if (clock !== simSeen.t) simSeen = { t: clock, at: now };
  else if (now - simSeen.at > 3000) reportError(new Error(`simulation stuck at ${run.waveTime.toFixed(1)}s (freeze ${run.freeze}, player ${Math.round(run.player.x)},${Math.round(run.player.y)})`));
}, 1000);
canvas.addEventListener("contextlost", () => reportError(new Error("the screen lost its graphics context")));
canvas.addEventListener("contextrestored", () => reportError(new Error("graphics context restored")));

function step(now) {
  const dt = Math.min(0.1, Math.max(0, (now - last) / 1000));
  last = now;
  if (run && run.phase === "combat" && !paused && run.freeze > 0) run.freeze -= dt;
  else if (run && run.phase === "combat" && !paused) {
    acc += dt * TIME_SCALE;
    let steps = 0;
    const maxSteps = Math.ceil(6 * TIME_SCALE);
    while (acc >= STEP && steps++ < maxSteps) {
      update(run, STEP, BOT ? botMove(run) : input.move());
      acc -= STEP;
      if (run.phase !== "combat") { acc = 0; break; }
    }
    if (steps > maxSteps) acc = 0;
    syncScreens();
  }
  updateMusic(musicContext(), dt);
  setRain(run?.phase === "combat" ? rainAt(darkness(run)) * (paused ? 0.35 : 1) : 0);   // the rain hiss follows the weather
  if (run) {
    for (const e of run.events) {   // musical punctuation for the big moments
      if (e.type === "waveClear") stinger(run.wave === WAVES.length - 1 && !run.endless ? "won" : "clear");
      else if (e.type === "spawnBoss") stinger("boss");
      else if (e.type === "dead") stinger("dead");
    }
    // the wave-clear jingle is only for when the music is off: with it on, the fanfare (on the beat, in key) says it
    if (musicEnabled()) for (let i = run.events.length - 1; i >= 0; i--) if (run.events[i].type === "waveClear") run.events.splice(i, 1);
    play(run.events);
    renderer.draw(run, dt, input);
    if (run.phase === "combat") updateHud(run);
  }
}

// What the score should be doing right now
function musicContext() {
  if (!run) return { mode: "title" };
  if (run.phase === "hangar" || run.phase === "levelup") return { mode: "hangar" };
  if (run.phase !== "combat") return { mode: "over" };
  if (run.clearing > 0) return { mode: "hangar" };   // the wave is won and the survivors are popping: the fanfare is already playing
  const p = run.player;
  let near = 0, boss = false;
  for (const e of run.enemies) {
    if (e.d.boss) boss = true;
    const d = Math.hypot(e.x - p.x, e.y - p.y);
    if (d < 170) near += (e.d.boss ? 6 : e.d.mass >= 3 ? 3 : e.elite ? 2 : 1) * (d < 80 ? 1.5 : 1);
  }
  return {
    mode: "combat", boss, paused, vent: run.cap.vent > 0, darkness: darkness(run),
    threat: Math.min(1, near / 28 + (pastCurfew(run.wave) ? 0.4 : (run.wave % DISTRICT_WAVES) * 0.08 + districtOf(run.wave) * 0.04)),
    danger: p.hp / run.stats.maxHp < 0.35 ? 1 : 0,
  };
}

// ---------------------------------------------------------------- test hooks
// Everything the game offers to test and tooling scripts, in one place. Nothing in the game depends on any of it:
// change or remove freely (tools/ and any external scripts adapt; the game itself won't notice).
//
// URL knobs (read above):
//   ?go            skip the title and deploy      ?bot        autopilot + auto-shop (bot.js)   ?endless  the bot stays out past curfew
//   ?chassis=kestrel|warden|bulwark|tempest   ?start=<weapon key>   ?seed=N   ?wave=N (16+ = past curfew)   ?tod=day|dusk|night
//   ?ts=0.1..16    time scale                     ?unlockall  unlock everything this session    ?target=crowd|heavies|nearest
//   ?vent=energy   the old energy-only vent mode  ?intro / ?nointro  force or skip the round-1 drop (?go skips it by default)
//   ?noshaders     plain Canvas2D output          ?sheet / ?sheet2  sprite sheets instead of the game
//   ?crt           retro screen on                ?gloss=0.5..4  how mirror-like wet streets are (1 = default)
//
// window.__mech: live handles (run, paused, deploy, pause, resume, resumeRun, opts, renderer, music, lastError), plus
// window.__mech.test: helpers with no use in the game: strike() (lightning now, heavy rain only), probe(type, e, filter, raw)
// (render one sound effect offline), sfxNames, renderPreview(timeline, bars) (render the score offline), give(module key)
// (install a module or keystone), sync() (show the screen for the run's current phase).
window.__mech = {
  get run() { return run; }, get paused() { return paused; }, deploy, pause, resume, resumeRun, opts, renderer,
  music: musicState,
  lastError: () => { try { return JSON.parse(localStorage.getItem("mech.lastError")); } catch { return null; } },
  test: { strike: renderer.test.strike, probe, sfxNames: SFX_NAMES, renderPreview, give: (k) => { run.modules.push(k); recompute(run); }, sync: () => syncScreens() },
};
if (params.has("go")) deploy(); else toTitle();
addEventListener("mech:zoom", (e) => renderer.setZoom(e.detail));
addEventListener("mech:shaders", (e) => renderer.setShaders(e.detail));
addEventListener("mech:crt", (e) => renderer.setCrt(e.detail));
requestAnimationFrame(frame);
