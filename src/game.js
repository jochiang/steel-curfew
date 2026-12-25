import {
  ARENA, BUILDING_DMG, CHASSIS, HARDPOINT, RAM, WEAPONS, MODULES, ENEMIES, WAVES, HEAT, SHOP, TIER_DMG, TIER_PRICE,
  PLAYER_IFRAMES, PICKUP_RADIUS, MAX_ENEMIES, ELITE, XP, PERKS, CROWD_NEED, HOLD_GIVEUP, GROUP_GROW, GROUP_GROW_MAX, loadSpeed, armorMul, waveHpMul, waveDmgMul,
  waveDef, pastCurfew, FLY_ALT, DISTRICT_WAVES, DISTRICTS, districtOf, opensDistrict, KEYSTONE, TERRAIN, LONE, PERK_NEEDS, CURFEW,
} from "./content.js";

import { mulberry32 } from "./rng.js";
import { generateCity, collide, clearLine, solidAt, blockedAt, groundAt, traverse, damageAt, damageBuilding, TILE, T, G as GROUND, COLS as TCOLS, ROWS as TROWS } from "./city.js";
import { makeField, updateField, steer, reachable } from "./flow.js";

// ---------------------------------------------------------------- utils
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const angDiff = (a, b) => Math.abs(((a - b + Math.PI * 3) % (Math.PI * 2)) - Math.PI);
const pick = (rand, pool) => {
  let t = pool.reduce((s, [, w]) => s + w, 0) * rand();
  for (const [k, w] of pool) if ((t -= w) <= 0) return k;
  return pool[pool.length - 1][0];
};

// ---------------------------------------------------------------- spatial grid (enemies)
const CELL = 32, COLS = Math.ceil(ARENA.w / CELL), ROWS = Math.ceil(ARENA.h / CELL);
const grid = Array.from({ length: COLS * ROWS }, () => []);
function buildGrid(enemies) {
  for (const c of grid) c.length = 0;
  for (const e of enemies) {
    const cx = clamp((e.x / CELL) | 0, 0, COLS - 1), cy = clamp((e.y / CELL) | 0, 0, ROWS - 1);
    grid[cy * COLS + cx].push(e);
  }
}
function near(x, y, r, fn) {
  const x0 = clamp(((x - r) / CELL) | 0, 0, COLS - 1), x1 = clamp(((x + r) / CELL) | 0, 0, COLS - 1);
  const y0 = clamp(((y - r) / CELL) | 0, 0, ROWS - 1), y1 = clamp(((y + r) / CELL) | 0, 0, ROWS - 1);
  for (let cy = y0; cy <= y1; cy++) for (let cx = x0; cx <= x1; cx++) for (const e of grid[cy * COLS + cx]) fn(e);
}

const mod = (n, m) => ((n % m) + m) % m;

// ---------------------------------------------------------------- run setup
export const TIMES_OF_DAY = ["day", "dusk", "night"];
// How dark it is at the start of each wave (0 = full day, 1 = night). Within a wave the light
// fades towards the next key, so the last wave (the boss) is fought in the dark.
export const DUSK_KEYS = [0, 0.3, 0.52, 0.76, 1];
export function darkness(run) {
  if (run.tod === "day") return 0;
  if (run.tod === "dusk") return 0.55;
  if (run.tod === "night") return 1;
  const last = DUSK_KEYS.length - 1, w = pastCurfew(run.wave) ? last : run.wave % DISTRICT_WAVES;   // every district has its own day
  if (w >= last) return 1;
  const f = Math.min(1, run.waveTime / WAVES[run.wave].duration);
  return DUSK_KEYS[w] + (DUSK_KEYS[w + 1] - DUSK_KEYS[w]) * f;
}
// Rain comes in with the dark: none by day, starting at twilight, pouring at night (and past curfew)
export const rainAt = (d) => Math.max(0, Math.min(1, (d - 0.62) / 0.3));
export const timeLabel = (d) => (d < 0.15 ? "day" : d < 0.4 ? "afternoon" : d < 0.62 ? "dusk" : d < 0.9 ? "twilight" : "night");
export function newRun({ seed = Date.now(), chassis = "warden", start = "autocannon", ventMode = "all", targeting = "crowd", tod = null, allowed = null } = {}) {
  const run = {
    rand: mulberry32(seed), seed, ventMode, targeting,
    tod: TIMES_OF_DAY.includes(tod) ? tod : "cycle",   // "cycle": the day wears on as the waves go (?tod= fixes it)
    chassisKey: CHASSIS[chassis] ? chassis : "warden", chassis: CHASSIS[chassis] || CHASSIS.warden,
    phase: "combat", wave: 0, time: 0, waveTime: 0,
    salvage: 0, kills: 0,
    weapons: [], modules: [],
    player: { x: ARENA.w / 2, y: ARENA.h / 2, hp: 0, iframes: 0, aim: 0, moving: false, hurt: 0 },
    city: generateCity(seed, DISTRICTS[0].layout),   // persists for the whole run: damage piles up wave after wave
    field: makeField(false), heavyField: makeField(true),
    cap: { charge: 0, vent: 0, ventMax: 1, hold: 0 },
    enemies: [], shots: [], bolts: [], pickups: [], marks: [], fx: [], parts: [], texts: [], shells: [], missiles: [], lobs: [], pools: [],
    shake: 0, freeze: 0, spawnT: 0, bossSpawned: false, clearing: 0,
    endless: false, curfew: 0,   // stayed out past curfew (endless), and how many waves held there
    events: [],   // for sound; drained by the page, capped here so headless runs don't grow it
    shop: { offers: [], rerolls: 0 },
    xp: 0, level: 1, pending: 0, perks: [], perkOffers: [], perkRerolls: 0,
    allowed,                                             // weapon keys the shop may offer (null = all)
    tally: { kills: 0, elites: 0, bosses: 0, buildings: 0 },   // for career progress
    // balance metrics (cumulative; tools/balance.mjs reads them per wave)
    m: { dealt: 0, hpSpawned: 0, hits: 0, glanced: 0, takenRaw: 0, taken: 0, earned: 0, spent: 0, bossSpawnT: null, bossKillT: null, bossType: null, bossHp: 0, bySrc: {},
      dmgBy: {}, prop: { you: 0, invaders: 0 }, leveled: { you: 0, invaders: 0 }, props: { lamp: 0, car: 0, tree: 0 }, fires: 0, cityHp: 0 },   // the After-Action Report's ledger
    stats: null, load: 0,
  };
  addWeapon(run, start, 0);
  recompute(run);
  startWave(run);
  attachLedger(run);
  return run;
}

function addWeapon(run, key, tier) {
  run.weapons.push({ key, tier, cd: 0, mag: WEAPONS[key].mag || 0, reloadT: 0 });
}

const MAX_VOLLEY = 4;   // rounds one gun can fire in a single step
// Where a stat stops: chances at 100% (glancing at 60%). Reload, charge and vent speed have no cap (see timeMul).
const STAT_CAP = { dodge: 0.6, energyIgnite: 1, energyArc: 1, ballisticIgnite: 1, pierce: 1 };
const EPS = 1e-6;
/** Would another copy of this module add nothing? True when every stat it gives is already at its limit. */
export function moduleSpent(run, key) {
  const s = run.stats;
  return Object.keys(MODULES[key].fx).every((k) => k in STAT_CAP && s[k] >= STAT_CAP[k] - EPS);
}

/** Reload / charge / vent time as a share of the base: a frame's direct cut (`xMul`, floored), divided by stacked speed (`xSpd`). */
export const timeMul = (s, k) => Math.max(0.3, 1 + s[k + "Mul"]) / (1 + s[k + "Spd"]);

export function recompute(run) {
  const s = {
    maxHp: run.chassis.hp, armor: run.chassis.armor, regen: 0, speedMul: 0, dmgBallistic: 0, dmgEnergy: 0, dmgMelee: 0,
    rangeMul: 0, reloadMul: 0, fillMul: 0, ventMul: 0, fireMul: 0, reloadSpd: 0, fillSpd: 0, ventSpd: 0, fireSpd: 0, pickup: PICKUP_RADIUS, ventSpeed: 0, ventBurst: 0, isolatedLoops: 0,
    dodge: 0, ram: 0, capacity: 0, energyIgnite: 0, energyArc: 0, ballisticIgnite: 0, pierce: 0,
    bonusSalvage: 0, discount: 0, freeReroll: 0, volleyBounty: 0,   // frame signatures (Kestrel, Warden, Tempest)
    ricochet: 0, chainReaction: 0, staticField: 0, twinCap: 0, afterburn: 0, wrecking: 0, dmgAll: 0, hpMul: 0,   // keystones
  };
  for (const pk of run.perks) for (const [k, v] of Object.entries(pk.fx)) s[k] += v;
  for (const [k, v] of Object.entries(run.chassis.fx)) s[k] += v;
  for (const m of run.modules) for (const [k, v] of Object.entries(MODULES[m].fx)) s[k] += v;
  for (const [k, cap] of Object.entries(STAT_CAP)) s[k] = Math.min(cap, s[k]);
  s.maxHp = Math.max(1, Math.round(s.maxHp * (1 + s.hpMul)));   // Glass Reactor
  run.mounts = assignMounts(run);
  run.stats = s;
  run.load = run.weapons.reduce((t, w) => t + WEAPONS[w.key].weight, 0) + run.modules.reduce((t, m) => t + MODULES[m].weight, 0);
}

// ---------------------------------------------------------------- the round-1 drop (user: "a drop ship flying over and
// the mech dropping and landing ... per mech landing animation"). main.js starts it on a fresh deploy (run.intro);
// sims and bots never do. The ship flies in, lets go at DROP.release, and each frame comes down its own way.
// Gameplay (and the wave clock) waits for touchdown + settle; the ship keeps flying off after that.
export const DROP = { release: 1.1, alt: 46, end: 3.2 };
const FALLS = {   // seconds from release to touchdown; ease > 1 = free fall, < 1 = braked; settle = crouch before control
  vulcan:  { fall: 0.6, ease: 1.4, settle: 0.45 },    // a plain hard landing
  kestrel: { fall: 0.42, ease: 2.2, settle: 0.4 },    // dropped fast, lands light and skids
  warden:  { fall: 0.75, ease: 0.6, settle: 0.4 },    // retro-thrusters brake the last stretch
  bulwark: { fall: 0.4, ease: 2.6, settle: 0.6 },     // no brakes: free fall and a slam
  tempest: { fall: 1.1, ease: 1.0, settle: 0.4 },     // floats down on its capacitor
};
export function dropState(run) {
  const I = run.intro, F = FALLS[run.chassisKey] || FALLS.warden, t = I ? I.t : 99, land = DROP.release + F.fall;
  const alt = t < DROP.release ? DROP.alt : t < land ? DROP.alt * (1 - ((t - DROP.release) / F.fall) ** F.ease) : 0;
  return { t, land, alt, released: t >= DROP.release, landed: t >= land, play: land + F.settle };
}
/** Where the dropship is, relative to the drop point: in, a hover, out (world offsets) */
export function dropshipAt(t) {
  const ease = (u) => u * u * (3 - 2 * u);
  if (t < 0.95) { const u = ease(t / 0.95); return { dx: -190 + 190 * u, dy: 150 - 154 * u }; }
  if (t < 1.35) return { dx: 0, dy: -4 + Math.sin((t - 0.95) * 8) * 1.2 };
  const u = Math.min(1, (t - 1.35) / (DROP.end - 1.35)) ** 2; return { dx: 230 * u, dy: -4 - 170 * u };
}
function tickIntro(run, dt) {
  const I = run.intro, p = run.player, was = dropState(run), k = run.chassisKey, rand = run.rand;
  I.t += dt;
  const now = dropState(run);
  if (!was.released && now.released) run.events.push({ type: "dropRelease" });
  if (now.released && !now.landed) {   // on the way down
    const feet = p.y + 9 - now.alt;
    if (k === "warden" && now.alt < DROP.alt * 0.7) for (const s of [-4, 4]) run.parts.push({ x: p.x + s, y: feet + 2, vx: (rand() - 0.5) * 8, vy: 60 + rand() * 40, t: 0.18, max: 0.18, color: rand() < 0.5 ? "#fff1b0" : "#ffb347", size: 1, fire: true });
    if (k === "tempest" && rand() < dt * 30) run.parts.push({ x: p.x + (rand() - 0.5) * 14, y: feet + rand() * 3, vx: (rand() - 0.5) * 30, vy: (rand() - 0.5) * 10, t: 0.25, max: 0.25, color: rand() < 0.5 ? "#bff4ff" : "#4fb6de", size: 1, spark: true, energy: true });
  }
  if (!was.landed && now.landed) touchdown(run);
  if (k === "kestrel" && now.landed && I.t < now.land + 0.3) {   // the skid
    p.x += dt * 50 * (1 - (I.t - now.land) / 0.3);
    if (rand() < dt * 40) run.parts.push({ x: p.x - 4, y: p.y + 8, vx: -20 - rand() * 20, vy: -rand() * 10, t: 0.5, max: 0.5, color: "#8c867c", size: 2, steam: true });
  }
  if (I.t > DROP.end) run.intro = null;
  else if (I.t >= now.play) I.playing = true;
}
function touchdown(run) {
  const p = run.player, k = run.chassisKey;
  run.events.push({ type: "land", kind: k });
  if (k === "bulwark") {   // the slam: a shockwave, a crater, and whatever was parked here
    run.shake = Math.max(run.shake, 9); run.freeze = 0.12;
    run.fx.push({ type: "slam", x: p.x, y: p.y + 6, t: 0.6, max: 0.6 }, { type: "dust", x: p.x, y: p.y + 8, r: 30, t: 0.6, max: 0.6 });
    breakProps(run, p.x, p.y, 24);
  } else if (k === "tempest") {
    run.shake = Math.max(run.shake, 2);
    run.fx.push({ type: "ring", x: p.x, y: p.y, r: 34, t: 0.45, max: 0.45, color: "#8fe3ff", thick: true });
  } else if (k === "kestrel") {
    run.shake = Math.max(run.shake, 2.5);
    run.fx.push({ type: "dust", x: p.x, y: p.y + 8, r: 12, t: 0.5, max: 0.5 });
  } else {
    run.shake = Math.max(run.shake, 4.5);
    run.fx.push({ type: "dust", x: p.x, y: p.y + 8, r: 20, t: 0.6, max: 0.6 });
  }
}

// ---------------------------------------------------------------- the After-Action Report's ledger
// Who is responsible for what happens right now: "you" by default, "invaders" while enemy code runs.
// `credit` names the weapon (or other cause) behind damage to enemies.
let blame = "you", credit = "other";
/** Hook the city's damage into the run's ledger (newRun, and again after a save is loaded) */
export function attachLedger(run) {
  const m = run.m;
  m.dmgBy ||= {}; m.prop ||= { you: 0, invaders: 0 }; m.leveled ||= { you: 0, invaders: 0 }; m.props ||= { lamp: 0, car: 0, tree: 0 }; m.fires ||= 0;
  if (!m.cityHp) m.cityHp = run.city.buildings.reduce((t, b) => t + b.maxHp, 0);
  run.city.onDamage = (b, applied) => {
    if (b.hiveBank) return;   // a hive's banked building: its losses are the hive's health, not property
    const who = b.burnBy && blame === "fire" ? b.burnBy : blame === "fire" ? "you" : blame;
    m.prop[who] += applied; b.lastBlame = who;
  };
  run.city.dmgMul = () => (blame === "you" && run.stats.wrecking ? KEYSTONE.wrecking.building : 1);
}

export function startWave(run) {
  const p = run.player;
  Object.assign(p, { x: run.city.spawn.x, y: run.city.spawn.y, hp: run.stats.maxHp, iframes: 0, hurt: 0 });
  Object.assign(run.cap, { charge: 0, vent: 0, hold: 0, twin: 0, trail: null });
  for (const w of run.weapons) Object.assign(w, { cd: 0, mag: WEAPONS[w.key].mag || 0, reloadT: 0, spin: 0, heat: 0 });
  for (const k of ["enemies", "shots", "bolts", "pickups", "marks", "fx", "parts", "texts", "shells", "missiles", "lobs", "pools", "chains"]) (run[k] ||= []).length = 0;
  run.waveTime = 0; run.spawnT = 0.6; run.bossSpawned = false; run.phase = "combat"; run.clearing = 0;
  run.events.push({ type: "waveStart" });
}

// ---------------------------------------------------------------- hardpoints
/** How high a flyer is right now (the Gunship drops low to rearm) */
export const altOf = (e) => e.alt ?? e.d.alt ?? FLY_ALT;

/** Can the loadout (plus one more weapon of `extra` family) be fitted into the chassis's hardpoints?
 *  Family slots first, universal slots take the overflow. */
export function fits(run, extra = null) {
  const cap = { energy: 0, ballistic: 0, melee: 0 }, need = { energy: 0, ballistic: 0, melee: 0 };
  let uni = 0;
  for (const h of run.chassis.hardpoints) h === "U" ? uni++ : cap[HARDPOINT[h]]++;
  for (const w of run.weapons) need[WEAPONS[w.key].family]++;
  if (extra) need[extra]++;
  let over = 0;
  for (const f in need) over += Math.max(0, need[f] - cap[f]);
  return over <= uni;
}
/** For each hardpoint, the index of the weapon mounted on it (or -1). */
export function assignMounts(run) {
  const hp = run.chassis.hardpoints, out = hp.map(() => -1);
  run.weapons.forEach((w, wi) => {
    const fam = WEAPONS[w.key].family;
    let i = hp.findIndex((h, j) => out[j] < 0 && HARDPOINT[h] === fam);
    if (i < 0) i = hp.findIndex((h, j) => out[j] < 0 && h === "U");
    if (i >= 0) out[i] = wi;
  });
  return out;
}
const FACINGS = ["right", "down", "left", "up"];
/** Quantise an angle to a facing; keep the current one unless we're clearly past the diagonal. */
export function facingOf(a, cur) {
  const idx = (a2) => ((Math.round(a2 / (Math.PI / 2)) % 4) + 4) % 4;
  if (cur) {
    const c = FACINGS.indexOf(cur), centre = c * (Math.PI / 2);
    const d = Math.abs(((a - centre + Math.PI * 3) % (Math.PI * 2)) - Math.PI);
    if (d < Math.PI / 4 + 0.18) return cur;
  }
  return FACINGS[idx(a)];
}
/** Where weapon `wi` sits on the mech, for the way the torso is facing. The chassis lists a point
 *  per hardpoint for the front view (hands, shoulders, back); from behind they mirror, and in
 *  profile they swing forward, the far side's tucked behind the body. behind: draw under the torso. */
export function mountPoint(run, wi) {
  const p = run.player, hi = Math.max(0, run.mounts.indexOf(wi)), [dx, dy] = run.chassis.mounts[hi] || [0, -6];
  const f = p.facing || "down";
  if (f === "down") return { x: p.x + dx, y: p.y + dy, behind: false };
  if (f === "up") return { x: p.x - dx, y: p.y + dy, behind: true };
  const s = f === "right" ? 1 : -1, near = s > 0 ? dx >= 0 : dx <= 0;
  return { x: p.x + s * (2 + Math.abs(dx) * 0.3) - (near ? 0 : s), y: p.y + dy + (near ? 0 : -1), behind: !near };
}
/** Weapons a chassis can start with (a hardpoint of its family, or a universal one) */
export const canMount = (chassis, family) => chassis.hardpoints.some((h) => h === "U" || HARDPOINT[h] === family);

// ---------------------------------------------------------------- derived numbers (also used by UI)
export const famDmg = (s, fam) => (1 + (fam === "ballistic" ? s.dmgBallistic : fam === "energy" ? s.dmgEnergy : s.dmgMelee)) * (1 + (s.dmgAll || 0));
export const weaponDmg = (run, w) => WEAPONS[w.key].dmg * TIER_DMG[w.tier] * famDmg(run.stats, WEAPONS[w.key].family);
export const capacityOf = (run) => run.chassis.capacity + (run.stats?.capacity || 0);
export const speedOf = (run) => run.chassis.speed * loadSpeed(run.load, capacityOf(run)) * (1 + run.stats.speedMul);
export function capTimes(run) {
  const en = run.weapons.filter((w) => WEAPONS[w.key].family === "energy");
  if (!en.length) return null;
  const heat = en.reduce((t, w) => t + WEAPONS[w.key].heat, 0);
  return {
    fill: (HEAT.baseFill + HEAT.perExtraFill * (en.length - 1)) * timeMul(run.stats, "fill"),
    vent: (HEAT.baseVent + HEAT.ventPerHeat * heat) * timeMul(run.stats, "vent"),
  };
}
export const weaponsOffline = (run) =>
  run.cap.vent > 0 && run.ventMode === "all" && !run.stats.isolatedLoops;

// ---------------------------------------------------------------- simulation
export function update(run, dt, move) {
  if (run.phase !== "combat") return;
  if (run.intro) {   // the round-1 drop: nothing else happens until the mech is down
    if ((move.x || move.y) && run.intro.t > 0.25 && run.intro.t < DROP.release) run.intro.t = DROP.release;   // moving skips the approach
    const playing = run.intro.t >= dropState(run).play;
    run.intro.playing = playing;   // the HUD holds the wave banner until the mech is down
    tickIntro(run, dt);
    if (!playing) { tickFx(run, dt); return; }
  }
  if (run.events.length > 256) run.events.length = 0;
  const s = run.stats, p = run.player, rand = run.rand, wave = waveDef(run.wave);
  run.time += dt; run.waveTime += dt;

  // --- player movement
  const venting = run.cap.vent > 0;
  const wading = groundAt(run.city, p.x, p.y) === GROUND.POOL;
  const spd = speedOf(run) * (venting ? 1 + s.ventSpeed : 1) * (wading ? TERRAIN.poolSpeed : 1);
  p.wading = wading;
  p.moving = move.x !== 0 || move.y !== 0;
  const city = run.city;
  p.x += move.x * spd * dt; p.y += move.y * spd * dt;
  collide(city, p, run.chassis.radius, s.ram ? (ti) => damageAt(city, ti, RAM.building * dt * 0.5) : null);
  p.x = clamp(p.x, run.chassis.radius, ARENA.w - run.chassis.radius);
  p.y = clamp(p.y, run.chassis.radius, ARENA.h - run.chassis.radius);
  if (p.moving) { p.moveAngle = Math.atan2(move.y, move.x); breakProps(run, p.x, p.y, run.chassis.radius + 3); }
  if (wading && p.moving && rand() < dt * 22) {   // wading: spray kicked up behind the mech
    const a = Math.atan2(-move.y, -move.x) + (rand() - 0.5) * 1.6, v = 20 + rand() * 30;
    run.parts.push({ x: p.x + (rand() - 0.5) * 8, y: p.y + 2, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 14, t: 0.35, max: 0.35, color: rand() < 0.5 ? "#cfeef2" : "#7fc4cc", size: 1 });
  }
  p.iframes -= dt; p.hurt = Math.max(0, p.hurt - dt);
  p.hp = Math.min(s.maxHp, p.hp + s.regen * dt);

  // --- wave over: everything left blows up, salvage flies home, then the hangar
  if (run.clearing > 0) {
    if (run.cap.vent > 0) run.cap.vent = Math.max(0, run.cap.vent - dt);
    const elapsed = CLEAR_TIME - run.clearing;
    for (const e of run.enemies) {
      if (e.dead || e.doomAt == null || e.doomAt > elapsed) continue;
      e.dead = true;
      if (e.bigPop) { run.fx.push({ type: "boom", x: e.x, y: e.y, r: e.d.r, t: 0.45, max: 0.45 }); run.events.push({ type: "boom", r: e.d.r }); }
      else run.parts.push({ x: e.x, y: e.y, vx: 0, vy: -12, t: 0.4, max: 0.4, color: "#4a3a3a", size: 3, steam: true });
    }
    run.enemies = run.enemies.filter((e) => !e.dead);
    tickPickups(run, dt);
    tickFx(run, dt);
    if ((run.clearing -= dt) <= 0) endWave(run);
    return;
  }

  updateField(run.field, city, p.x, p.y);
  updateField(run.heavyField, city, p.x, p.y);

  // --- spawning: telegraph marks first, enemies appear when they expire
  if (run.waveTime < wave.duration - 1.5) {
    run.spawnT -= dt;
    if (run.spawnT <= 0) {
      run.spawnT = wave.interval;
      const n = wave.group + Math.min(GROUP_GROW_MAX, Math.floor(run.waveTime / GROUP_GROW));
      const c = spawnPoint(run, 110);
      for (let i = 0, tries = 0; i < n && tries < n * 4 && run.enemies.length + run.marks.length < MAX_ENEMIES; tries++) {
        const x = c.x + (rand() - 0.5) * 36, y = c.y + (rand() - 0.5) * 36;
        if (solidAt(city, x, y) || !reachable(run.field, x, y)) continue;
        run.marks.push({ x, y, t: 0.9, max: 0.9, type: pick(rand, wave.pool) });
        i++;
      }
    }
  }
  if (wave.boss && !run.bossSpawned && run.waveTime > 3) {
    run.bossSpawned = true;
    const types = Array.isArray(wave.boss) ? wave.boss : [wave.boss];
    const k = pastCurfew(run.wave);   // a different boss in each district, and past curfew they keep rotating
    const shift = k ? DISTRICTS.length - 1 + Math.floor(k / 3) : districtOf(run.wave);
    for (let i = 0; i < (wave.bossCount || 1); i++) {
      const type = types[mod(run.seed + shift + i, types.length)];   // seeds can be negative (older saves): % alone gives -1
      const b = type === "hive" ? hiveSite(run) : null;
      if (type === "hive" && !b) continue;   // no building left standing to nest in
      const c = b ? { x: (b.x + b.w / 2) * TILE, y: (b.y + b.h / 2) * TILE, bid: b.id } : spawnPoint(run, 180);
      run.marks.push({ ...c, t: 1.6 + i * 0.8, max: 1.6 + i * 0.8, type });
    }
    run.events.push({ type: "spawnBoss" });
    run.flashT = 0.6;   // lightning as it lands
  }
  for (const m of run.marks) {
    if ((m.t -= dt) > 0) continue;
    if (ENEMIES[m.type].maxAlive && run.enemies.filter((e) => e.type === m.type).length >= ENEMIES[m.type].maxAlive) m.type = pastCurfew(run.wave) ? CURFEW.overflow[Math.floor(rand() * CURFEW.overflow.length)] : "drone";   // cap: swap for filler (past curfew, for a hard type)
    const d = ENEMIES[m.type], elite = !d.boss && !m.noElite && rand() < ELITE.chance(run.wave);
    const hp = d.hp * waveHpMul(run.wave) * (elite ? ELITE.hp : 1) * (d.boss ? wave.bossHp || 1 : 1);
    run.m.hpSpawned += hp;
    if (d.boss) { run.m.bossSpawnT = run.time; run.m.bossKillT = null; run.m.bossType = m.type; run.m.bossHp = hp; }   // each district's boss is its own fight
    if (d.hive) { const b = run.city.buildings[m.bid]; b.hiveBank = b.hp = HIVE_BANK; b.hiveFrac = 1; }
    run.enemies.push({
      type: m.type, d: d.hive ? { ...d, r: Math.min(run.city.buildings[m.bid].w, run.city.buildings[m.bid].h) * TILE * 0.5 } : d, bid: m.bid,
      x: m.x, y: m.y, hp, maxHp: hp, kx: 0, ky: 0, flash: 0, ph: rand(), dead: false, elite, fromHive: !!m.fromHive,
      dmgMul: elite ? ELITE.dmg : 1, spdMul: elite ? ELITE.speed : 1,
      shootT: (d.shootEvery || d.burstEvery || d.lobEvery || d.snipe?.every || d.bomb?.every || 0) * (0.5 + rand() * 0.5),
      barT: (d.barrageEvery || 0) * 0.6, depT: (d.deployEvery || 0) * 0.5, burn: 0,
    });
  }
  run.marks = run.marks.filter((m) => m.t > 0);

  // --- enemies
  const kbDecay = Math.exp(-8 * dt);
  blame = "invaders";
  for (const e of run.enemies) {
    credit = "friendly fire";
    if (e.d.hive) { credit = "collateral"; tickHive(run, e, dt); continue; }
    const d = e.d, dx = p.x - e.x, dy = p.y - e.y, dist = Math.hypot(dx, dy) || 1;
    let mx = dx / dist, my = dy / dist;
    const lobber = d.lobEvery || d.barrageEvery;
    if (d.gunship) {   // circles at range, strafes straight over the mech, and every other run sets down low to rearm (the window)
      const D = d.gunship, G = e.gs || (e.gs = { mode: "orbit", t: D.every * 0.6, ang: Math.atan2(-dy, -dx), fire: 0, runs: 0 });
      const toward = (tx, ty) => { const ox = tx - e.x, oy = ty - e.y, ol = Math.hypot(ox, oy) || 1, k = Math.min(1, ol / 20); mx = (ox / ol) * k; my = (oy / ol) * k; return ol; };
      e.alt = e.alt ?? d.alt;
      if (G.mode === "orbit") {
        G.ang += 0.5 * dt;
        toward(p.x + Math.cos(G.ang) * 100, p.y + Math.sin(G.ang) * 70);
        e.alt = Math.min(d.alt, e.alt + 20 * dt);
        if ((G.t -= dt) <= 0) { G.mode = "run"; G.vx = dx / dist; G.vy = dy / dist; G.t = (dist + 100) / D.runSpeed; run.events.push({ type: "strafe" }); }
      } else if (G.mode === "rearm") {   // sets down near the mech, hovers low for a few seconds, lifts off
        const ol = toward(G.tx, G.ty);
        if (ol < 6) { e.alt = Math.max(D.lowAlt, e.alt - 24 * dt); G.t -= dt; mx *= 0.2; my *= 0.2; }
        if (G.t <= 0) { G.mode = "orbit"; G.t = D.every; G.ang = Math.atan2(e.y - p.y, e.x - p.x); }
      } else {
        mx = (G.vx * d.gunship.runSpeed) / d.speed; my = (G.vy * d.gunship.runSpeed) / d.speed;
        if ((G.fire -= dt) <= 0 && dist < 130) {
          G.fire = d.gunship.fireEvery;
          const a = Math.atan2(dy, dx) + (rand() - 0.5) * 0.3;
          run.bolts.push({ x: e.x, y: e.y, vx: Math.cos(a) * d.gunship.boltSpeed, vy: Math.sin(a) * d.gunship.boltSpeed, dmg: d.gunship.boltDmg * waveDmgMul(run.wave) * e.dmgMul, src: "gunship cannon" });
        }
        if ((G.t -= dt) <= 0) {
          if (++G.runs % D.rearmEvery === 0) {   // pick a clear spot ~60px from the mech to set down
            const a = rand() * Math.PI * 2; G.mode = "rearm"; G.t = D.rearm; G.tx = p.x + Math.cos(a) * 60; G.ty = p.y + Math.sin(a) * 60;
            G.tx = clamp(G.tx, 20, ARENA.w - 20); G.ty = clamp(G.ty, 20, ARENA.h - 20);
          } else { G.mode = "orbit"; G.t = D.every; G.ang = Math.atan2(e.y - p.y, e.x - p.x); }
        }
      }
    } else if (d.bomb) {   // Firebomber: can't turn tightly, so it sweeps over the mech and comes around again
      const want = Math.atan2(dy, dx); e.head = e.head ?? want;
      e.head += clamp(wrapAngle(want - e.head), -d.bomb.turn * dt, d.bomb.turn * dt);
      mx = Math.cos(e.head); my = Math.sin(e.head);
      if ((e.shootT -= dt) <= 0 && dist < d.bomb.near && !(e.stunT > 0)) {   // the canister lands a little ahead, on its own path
        e.shootT = d.bomb.every;
        lob(run, e.x, e.y - FLY_ALT, e.x + mx * d.bomb.lead, e.y + my * d.bomb.lead, d.bomb.shell, e.dmgMul, "firebomber canister");
      }
    } else if (d.flying) { /* straight at the mech, over everything */ }
    else if (lobber && dist < d.keepAway) { mx *= -0.6; my *= -0.6; }            // artillery backs off...
    else if (lobber && dist < d.keepAway * 1.3) { mx = 0; my = 0; }                // ...and holds at range
    else if (d.keepAway && dist < d.keepAway && clearLine(city, e.x, e.y, p.x, p.y)) { mx *= -0.6; my *= -0.6; }
    else if (dist > 36) {   // follow the flow field (heavies use theirs, which goes through buildings)
      const st = steer(isHeavy(e) ? run.heavyField : run.field, e.x, e.y);
      if (st) { const sx = st.x - e.x, sy = st.y - e.y, sl = Math.hypot(sx, sy) || 1; mx = sx / sl; my = sy / sl; }
    }
    if (d.charge) {   // Charger: stops, paints its lane, dashes down it, then stalls for a beat
      const C = d.charge;
      if (e.dashT > 0) {
        mx = (Math.cos(e.chargeAim) * C.speed) / d.speed; my = (Math.sin(e.chargeAim) * C.speed) / d.speed;
        if (rand() < dt * 40) run.parts.push({ x: e.x, y: e.y + d.r, vx: -mx * 4, vy: -my * 4 - 6, t: 0.35, max: 0.35, color: "#8c867c", size: 2, steam: true });
        if ((e.dashT -= dt) <= 0) { e.chargeAim = null; e.stunT = Math.max(e.stunT || 0, C.recover); }
      } else if (e.chargeWarn > 0) {
        mx = 0; my = 0;
        if ((e.chargeWarn -= dt) <= 0) { e.dashT = C.len / C.speed; run.events.push({ type: "dash" }); }
      } else if ((e.chargeT = (e.chargeT ?? C.every * C.first * (0.5 + rand())) - dt) <= 0 && dist < C.range && dist > 28 && !(e.stunT > 0) && clearLine(city, e.x, e.y, p.x, p.y)) {
        e.chargeT = C.every; e.chargeAim = Math.atan2(dy, dx); e.chargeWarn = C.warn;
        run.events.push({ type: "chargeUp", dur: C.warn });
      }
    }
    if (d.shield) {   // Shield Drone: the plate turns toward the mech, but slowly
      const want = Math.atan2(dy, dx); e.face = e.face ?? want;
      if (!(e.stunT > 0)) e.face += clamp(wrapAngle(want - e.face), -d.shield.turn * dt, d.shield.turn * dt);
      if (e.blockT > 0) e.blockT -= dt;
    }
    if (d.snipe) {   // Marksman: the line follows the mech, locks for the last beat, then fires along it (buildings stop it)
      const S = d.snipe;
      if (e.snipeWarn > 0) {
        mx = 0; my = 0;
        if (e.snipeWarn > S.lock) e.snipeAim += clamp(wrapAngle(Math.atan2(dy, dx) - e.snipeAim), -S.track * dt, S.track * dt);   // the line swings after the mech at a limited rate: strafing can outrun it
        const ca = Math.cos(e.snipeAim), sa = Math.sin(e.snipeAim);
        let len = 8; while (len < S.range && !solidAt(city, e.x + ca * len, e.y + sa * len)) len += 4;
        e.snipeLen = len;
        if ((e.snipeWarn -= dt) <= 0) {
          const along = dx * ca + dy * sa, R = run.chassis.radius;
          if (along > 0 && along < len + R && Math.abs(dx * sa - dy * ca) < S.width / 2 + R) hurtPlayer(run, S.dmg * waveDmgMul(run.wave) * e.dmgMul, "sniper shot");
          run.fx.push({ type: "snipe", x: e.x, y: e.y, a: e.snipeAim, len, t: 0.22, max: 0.22 });
          run.events.push({ type: "snipe" });
          e.snipeAim = null;
        }
      } else if ((e.shootT -= dt) <= 0 && dist < S.range && !(e.stunT > 0) && clearLine(city, e.x, e.y, p.x, p.y)) {
        e.shootT = S.every; e.snipeWarn = S.warn; e.snipeAim = Math.atan2(dy, dx); e.snipeLen = 8;
        run.events.push({ type: "snipeAim", dur: S.warn });
      }
    }
    if (d.blast) {   // sapper: arm when close, stop, and go off
      if (!e.fuse && dist < d.r + run.chassis.radius + 6) { e.fuse = d.blast.fuse; run.events.push({ type: "fuse" }); }
      if (e.fuse) { mx = 0; my = 0; if ((e.fuse -= dt) <= 0) { explode(run, e); continue; } }
    }
    if (e.burn > 0) {   // on fire: damage ticks, and a few flames
      e.burn -= dt; e.burnAcc = (e.burnAcc || 0) + dt;
      if (e.burnAcc >= 0.3) { e.burnAcc = 0; credit = e.burnSrc || "fire"; hitEnemy(run, e, e.burnDps * 0.3, 0, 0, true); credit = "friendly fire"; if (e.dead) continue; }
      if (rand() < dt * 12) run.parts.push({ x: e.x + (rand() - 0.5) * e.d.r, y: e.y - e.d.r * 0.5, vx: 0, vy: -20, t: 0.3, max: 0.3, color: rand() < 0.5 ? "#ffb347" : "#e8602c", size: 1, fire: true });
    }
    if (d.beam) {   // Crusher: plants itself, locks a lane (telegraphed), then a furnace beam down it
      const B = d.beam;
      if (e.beamAim != null) {
        mx = 0; my = 0;
        if ((e.beamWarn -= dt) <= 0) { furnaceBeam(run, e); e.beamAim = null; }
      } else if ((e.beamT = (e.beamT ?? B.every * 0.5) - dt) <= 0 && dist < B.len * 0.85 && !(e.stunT > 0)) {
        e.beamT = B.every; e.beamAim = Math.atan2(dy, dx); e.beamWarn = B.warn;
        run.events.push({ type: "beamCharge", dur: B.warn });
      }
    }
    if (e.stunT > 0) e.stunT -= dt;   // arc-stunned: frozen in place for a beat
    const spd = d.speed * (e.crushing ? 0.45 : 1) * e.spdMul * (e.stunT > 0 ? 0 : 1) * (!d.flying && groundAt(city, e.x, e.y) === GROUND.POOL ? TERRAIN.poolSpeed : 1);
    e.crushing = false;
    e.x += (mx * spd + e.kx) * dt;
    e.y += (my * spd + e.ky) * dt;
    e.kx *= kbDecay; e.ky *= kbDecay;
    e.flash -= dt;
    if (d.lobEvery && (e.shootT -= dt) <= 0 && dist < 260) {   // mortar: lob a shell at where the mech is
      e.shootT = d.lobEvery;
      lob(run, e.x, e.y - 6, p.x + (rand() - 0.5) * 16, p.y + (rand() - 0.5) * 16, d.shell, e.dmgMul, "mortar shell");
    }
    if (d.barrageEvery && (e.barT -= dt) <= 0) {   // siege walker: shells around the mech
      e.barT = d.barrageEvery;
      for (let i = 0; i < d.barrage; i++) {
        const a = rand() * Math.PI * 2, r = i === 0 ? 0 : 18 + rand() * 30;
        lob(run, e.x, e.y - 12, p.x + Math.cos(a) * r, p.y + Math.sin(a) * r, { ...d.shell, flight: d.shell.flight + i * 0.18 }, 1, "siege shell");
      }
    }
    if (d.deployEvery && (e.depT -= dt) <= 0) {   // ...and drops sappers
      e.depT = d.deployEvery;
      for (let i = 0; i < d.deploy; i++) {
        const a = rand() * Math.PI * 2, x = e.x + Math.cos(a) * (d.r + 10), y = e.y + Math.sin(a) * (d.r + 10);
        if (!blockedAt(city, x, y)) run.marks.push({ x, y, t: 0.5, max: 0.5, type: "sapper", noElite: true });
      }
    }
    if (d.shootEvery && (e.shootT -= dt) <= 0) {
      e.shootT = d.shootEvery;
      run.bolts.push({ x: e.x, y: e.y, vx: (dx / dist) * d.boltSpeed, vy: (dy / dist) * d.boltSpeed, dmg: d.boltDmg * waveDmgMul(run.wave) * e.dmgMul, src: e.type + " bolt" });
      run.events.push({ type: "enemyShot" });
    }
    if (d.burstEvery && (e.shootT -= dt) <= 0) {
      e.shootT = d.burstEvery;
      const off = rand() * Math.PI;
      for (let i = 0; i < d.burstCount; i++) {
        const a = off + (i / d.burstCount) * Math.PI * 2;
        run.bolts.push({ x: e.x, y: e.y, vx: Math.cos(a) * d.boltSpeed, vy: Math.sin(a) * d.boltSpeed, dmg: d.boltDmg * waveDmgMul(run.wave), src: e.type + " burst" });
      }
      run.fx.push({ type: "ring", x: e.x, y: e.y, r: d.r + 10, t: 0.3, max: 0.3, color: "#ff6b5a" });
      run.events.push({ type: "enemyShot" });
    }
  }
  buildGrid(run.enemies);
  // separation: push overlapping enemies apart, heavier ones move less
  for (const e of run.enemies) {
    near(e.x, e.y, e.d.r + 16, (o) => {
      if (o === e) return;
      const dx = o.x - e.x, dy = o.y - e.y, min = e.d.r + o.d.r, d2 = dx * dx + dy * dy;
      if (d2 >= min * min || d2 === 0) return;
      const d = Math.sqrt(d2), push = (min - d) / 2, me = e.d.mass || 1, mo = o.d.mass || 1;
      const fe = mo / (me + mo), fo = me / (me + mo);
      e.x -= (dx / d) * push * fe; e.y -= (dy / d) * push * fe;
      o.x += (dx / d) * push * fo; o.y += (dy / d) * push * fo;
    });
  }
  for (const e of run.enemies) {
    if (e.dead || e.d.hive) continue;
    blame = "invaders";
    if (!e.d.flying) collide(city, e, e.d.r, e.d.crush ? (ti) => { e.crushing = true; damageAt(city, ti, e.d.crush * dt * 0.5); } : null);
    if (e.d.crush && e.crushing) breakProps(run, e.x, e.y, e.d.r + 2);
    e.x = clamp(e.x, e.d.r, ARENA.w - e.d.r); e.y = clamp(e.y, e.d.r, ARENA.h - e.d.r);
    const dx = p.x - e.x, dy = p.y - e.y, r = e.d.r + run.chassis.radius;
    if (dx * dx + dy * dy < r * r) {
      const stomp = s.ram ? 1 : run.chassis.stomp || 0;
      if (stomp && !(e.d.flying && altOf(e) > 12) && !(e.ramT > run.time)) {   // every frame hurts what it walks into; the Bulwark shoulders through
        e.ramT = run.time + RAM.every;
        const d = Math.hypot(dx, dy) || 1, knock = RAM.knock * (s.ram ? 1 : 0.5);
        credit = "ramming"; hitEnemy(run, e, RAM.enemy * stomp * (p.moving ? 1 : 0.5) * (1 + 0.3 * run.wave), (-dx / d) * knock, (-dy / d) * knock);
      }
      if (e.dashT > 0) hurtPlayer(run, e.d.charge.dmg * waveDmgMul(run.wave) * e.dmgMul, "charger dash");
      else if (e.d.dmg > 0) hurtPlayer(run, e.d.dmg * waveDmgMul(run.wave) * e.dmgMul, "contact " + e.type);
    }
  }
  // buildings on fire burn down (on whoever lit them)
  blame = "fire";
  for (const b of city.buildings) if (b.burn > 0 && !b.dead) { b.burn -= dt; damageBuilding(city, b, 12 * dt, true); }
  blame = "you";

  // --- aim: face the nearest enemy, else the travel direction
  const nearest = nearestEnemy(run, 999);
  p.aim = nearest ? Math.atan2(nearest.y - p.y, nearest.x - p.x) : (p.moveAngle ?? 0);
  // torso turns to the aim, legs to the movement: 4 facings each, sticky near the diagonals
  p.facing = facingOf(p.aim, p.facing);
  if (p.moving) p.legDir = facingOf(p.moveAngle, p.legDir);

  // --- ballistic + melee
  // A gun that is due again within the same step fires again (up to MAX_VOLLEY rounds a step): its turn is
  // queued a second time with no time passing. The cooldown keeps its remainder, so fire rates are exact
  // instead of snapping to whole frames.
  const offline = weaponsOffline(run), stepDt = dt, turns = [...run.weapons], nW = turns.length, fireK = timeMul(s, "fire");
  const fired = (w, interval) => { w.cd = Math.max(w.cd, -stepDt) + interval * fireK; if (w.cd <= 0 && (w.volley = (w.volley || 0) + 1) < MAX_VOLLEY) turns.push(w); };
  for (let ti = 0; ti < turns.length; ti++) {
    const w = turns[ti], dt = ti < nW ? stepDt : 0;
    if (ti < nW) w.volley = 0;
    credit = w.key;
    const def = WEAPONS[w.key];
    w.cd -= dt;
    w.kick = Math.max(0, (w.kick || 0) - dt * 16);      // recoil springs back
    w.swingT = Math.max(0, (w.swingT || 0) - dt);       // melee lunge animation
    if (def.family === "ballistic") {
      if (def.rotary) {   // spins up while it has something to shoot; held at full tilt it overheats
        const R = def.rotary;
        if (w.reloadT > 0) {   // overheated: cooling off, barrels winding down
          w.spin = Math.max(0, (w.spin || 0) - dt / R.spinDown);
          if (rand() < dt * 14) { const m = mountPoint(run, run.weapons.indexOf(w)); run.parts.push({ x: m.x + (rand() - 0.5) * 4, y: m.y, vx: (rand() - 0.5) * 10, vy: -16 - rand() * 10, t: 0.6, max: 0.6, color: "#c9c4bc", size: 2, steam: true }); }
          if ((w.reloadT -= dt) <= 0) { w.heat = 0; run.events.push({ type: "reloaded" }); }
          continue;
        }
        const tgt = offline ? null : sightedEnemy(run, def.range * (1 + s.rangeMul));
        w.spin = tgt ? Math.min(1, (w.spin || 0) + dt / R.spinUp) : Math.max(0, (w.spin || 0) - dt / R.spinDown);
        w.heat = Math.max(0, (w.heat || 0) + (tgt && w.spin > 0.5 ? dt / R.heatTime : -dt / R.coolTime));
        if (w.heat >= 1) { w.reloadT = R.overheat; run.events.push({ type: "overheat" }); continue; }
        if (!tgt || w.cd > 0) continue;
      }
      if (w.reloadT > 0 && (w.reloadT -= dt) <= 0) { w.mag = def.mag; run.events.push({ type: "reloaded" }); }
      if (offline || w.reloadT > 0 || w.cd > 0) continue;
      if (def.napalm) {   // lob a canister over cover into the thickest crowd
        const t = densest(run, def.range * (1 + s.rangeMul), def.napalm.radius);
        if (!t) continue;
        const m = mountPoint(run, run.weapons.indexOf(w)), a0 = Math.atan2(t.y - p.y, t.x - p.x);
        run.lobs.push({ x0: m.x, y0: p.y, tx: t.x + (rand() - 0.5) * 6, ty: t.y + (rand() - 0.5) * 6, t: 0, dur: def.napalm.flight, h0: p.y - m.y, dmg: weaponDmg(run, w), N: def.napalm });
        run.events.push({ type: "napalmLaunch" });
        run.fx.push({ type: "launch", x: m.x, y: m.y, a: a0, t: 0.25, max: 0.25 });
        w.kick = 2.5; w.aim = a0; fired(w, def.interval);
        if (--w.mag <= 0) { w.reloadT = def.reload * timeMul(s, "reload"); run.events.push({ type: "reload" }); }
        continue;
      }
      if (def.missile) {   // missiles ignore cover: they arc over it
        const t = nearestEnemy(run, def.range * (1 + s.rangeMul));
        if (!t) continue;
        const m = mountPoint(run, run.weapons.indexOf(w)), a0 = Math.atan2(t.y - p.y, t.x - p.x) + (rand() - 0.5) * 1.6;
        run.missiles.push({ src: w.key, x: m.x, y: p.y, vx: Math.cos(a0) * 60, vy: Math.sin(a0) * 60, target: t, tx: t.x, ty: t.y, age: 0, z: p.y - m.y, z0: p.y - m.y,
          dmg: weaponDmg(run, w), aoe: def.missile.aoe, speed: def.missile.speed });
        run.events.push({ type: "missile" });
        run.fx.push({ type: "launch", x: m.x, y: m.y, a: a0, t: 0.25, max: 0.25 });
        w.kick = 2; w.aim = a0;
        fired(w, def.interval);
        if (--w.mag <= 0) w.reloadT = def.reload * timeMul(s, "reload");
        continue;
      }
      const t = sightedEnemy(run, def.range * (1 + s.rangeMul));
      if (!t) continue;
      // Aimed from the gun, not from the middle of the mech: the round leaves a hardpoint up to 9 px off-centre, and on
      // a line parallel to centre-to-target it passed beside anything small when firing up or down the screen.
      const m = mountPoint(run, run.weapons.indexOf(w)), ml = def.barrel + 1;
      const base = Math.atan2(t.y - p.y, t.x - m.x), dmg = weaponDmg(run, w), flak = def.pellets > 1;
      // rounds start at the barrel tip: ground position under it, flying at the weapon's height
      const tipX = m.x + Math.cos(base) * ml, tipY = p.y + Math.sin(base) * ml, h = p.y - m.y;
      // at a flyer the rounds climb to its altitude on the way (and so fly over cover): what you see is what hits
      const air = !!t.d.flying, alt = altOf(t), slope = air ? (alt - h) / Math.max(12, Math.hypot(t.x - tipX, t.y - tipY)) : 0;
      for (let i = 0; i < def.pellets; i++) {
        const a = base + (rand() - 0.5) * def.spread * (flak ? 1 : 2);
        const sp = def.speed * (flak ? 0.85 + rand() * 0.3 : 1);
        run.shots.push({ x: tipX, y: tipY, h, air, slope, alt, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, dmg, life: (def.range * (1 + s.rangeMul) * 1.15) / sp, fam: "ballistic", big: flak, src: w.key });
      }
      run.fx.push({ type: "muzzle", key: w.key, x: m.x + Math.cos(base) * ml, y: m.y + Math.sin(base) * ml, a: base, t: flak ? 0.12 : 0.07, max: flak ? 0.12 : 0.07 });
      run.fx.push({ type: "casing", x: m.x, y: m.y, a: base, n: flak ? 2 : 1, t: 0.01, max: 0.01 });   // the renderer throws the brass
      if (flak) for (let k = 0; k < 5; k++) {   // smoke from the barrel
        const sa = base + (rand() - 0.5) * 0.9, v = 20 + rand() * 30;
        run.parts.push({ x: m.x + Math.cos(base) * ml, y: m.y + Math.sin(base) * ml, vx: Math.cos(sa) * v, vy: Math.sin(sa) * v - 5, t: 0.5, max: 0.5, color: "#8a8680", size: 2, steam: true });
      }
      w.kick = flak ? 3 : 1.5; w.aim = base;
      run.shake = Math.max(run.shake, flak ? 2.4 : 0.7);
      run.events.push({ type: flak ? "flak" : "shot" });
      fired(w, def.rotary ? def.interval + (def.rotary.fast - def.interval) * (w.spin || 0) ** 1.5 : def.interval);
      if (!def.rotary && --w.mag <= 0) { w.reloadT = def.reload * timeMul(s, "reload"); run.events.push({ type: "reload" }); }
    } else if (def.family === "melee") {
      if (offline || w.cd > 0) continue;
      const reach = def.reach * (1 + s.rangeMul) + run.chassis.radius;
      const t = nearestEnemy(run, reach + 10);
      if (!t || Math.hypot(t.x - p.x, t.y - p.y) > reach + t.d.r) continue;
      const a = Math.atan2(t.y - p.y, t.x - p.x), dmg = weaponDmg(run, w);
      if (def.burn) {   // flamethrower: a cone of fire that sets things alight
        const burnDps = def.burn.dps * TIER_DMG[w.tier] * famDmg(s, "melee");
        near(p.x, p.y, reach + 20, (e) => {
          const dx = e.x - p.x, dy = e.y - p.y, d = Math.hypot(dx, dy);
          if (d > reach + e.d.r || angDiff(Math.atan2(dy, dx), a) > def.arc / 2) return;
          hitEnemy(run, e, dmg, (dx / (d || 1)) * def.knock, (dy / (d || 1)) * def.knock, true);
          if (s.staticField) staticArc(run, e, dmg);
          e.burn = Math.max(e.burn, def.burn.dur); e.burnDps = Math.max(e.burnDps || 0, burnDps); e.burnSrc = w.key;
        });
        igniteInArc(run, a, def.arc, reach + 4, def.buildingBurn);
        const m = mountPoint(run, run.weapons.indexOf(w));
        for (let k = 0; k < 7; k++) {
          const fa = a + (rand() - 0.5) * def.arc, v = 80 + rand() * 80, tip = def.barrel;
          run.parts.push({ x: m.x + Math.cos(a) * tip, y: m.y + Math.sin(a) * tip, vx: Math.cos(fa) * v, vy: Math.sin(fa) * v, t: 0.18 + rand() * 0.16, max: 0.34, color: rand() < 0.35 ? "#fff1b0" : rand() < 0.6 ? "#ffb347" : "#e8602c", size: rand() < 0.4 ? 3 : 2, fire: true });
        }
        if (rand() < 0.5) run.parts.push({ x: p.x + Math.cos(a) * reach, y: p.y + Math.sin(a) * reach, vx: Math.cos(a) * 15, vy: -14, t: 0.8, max: 0.8, color: "#3a3230", size: 3, steam: true });
        w.aim = a; w.kick = 0.6;
        run.fx.push({ type: "flamecone", x: p.x + Math.cos(a) * reach * 0.6, y: p.y + Math.sin(a) * reach * 0.6, t: 0.12, max: 0.12 });
        run.events.push({ type: "flame" });
        w.cd = def.cooldown;
        continue;
      }
      const heavy = w.key === "fist";
      let hits = 0;
      near(p.x, p.y, reach + 20, (e) => {
        const dx = e.x - p.x, dy = e.y - p.y, d = Math.hypot(dx, dy);
        if (d > reach + e.d.r || angDiff(Math.atan2(dy, dx), a) > def.arc / 2) return;
        hitEnemy(run, e, dmg, (dx / (d || 1)) * def.knock, (dy / (d || 1)) * def.knock);
        if (s.staticField) staticArc(run, e, dmg);
        hits++;
        if (!heavy) for (let k = 0; k < 3; k++) {   // chainblade: sparks off every body it bites
          const sa = a + Math.PI / 2 * (rand() < 0.5 ? 1 : -1) + (rand() - 0.5), v = 60 + rand() * 90;
          run.parts.push({ x: e.x, y: e.y, vx: Math.cos(sa) * v, vy: Math.sin(sa) * v, t: 0.18, max: 0.18, color: rand() < 0.5 ? "#fff6d6" : "#ffd36b", size: 1, spark: true });
        }
      });
      buildingsInArc(run, a, def.arc, reach + 6, dmg * BUILDING_DMG.melee);
      run.fx.push({ type: "swing", x: p.x, y: p.y, a, arc: def.arc, reach, t: heavy ? 0.16 : 0.12, max: heavy ? 0.16 : 0.12, heavy });
      if (heavy && hits) {   // the fist connects: impact star, shockwave, dust, a beat of hit-stop
        run.fx.push({ type: "punch", x: t.x, y: t.y, a, t: 0.28, max: 0.28 });
        hitStop(run, 0.045);
        run.shake = Math.max(run.shake, 3.5);
      } else if (hits) run.shake = Math.max(run.shake, 0.8);
      w.swingT = heavy ? 0.16 : 0.1; w.aim = a;
      run.events.push({ type: hits ? (heavy ? "punch" : "saw") : "swing", heavy });
      w.cd = def.cooldown;
    }
  }

  // --- energy: shared capacitor -> alpha strike -> vent
  const times = capTimes(run), cap = run.cap;
  const energyOf = () => run.weapons.filter((w) => WEAPONS[w.key].family === "energy");
  const volley = (plans) => {
    run.volley = { first: true };   // the Tempest's volley bounty counts the kills of this discharge
    for (const [w, pl] of plans) discharge(run, w, pl.aim, pl);
    run.volley = null;
    run.freeze = 0.05;   // hit-stop: render-side pause that sells the alpha strike
    run.shake = Math.max(run.shake, 5);
  };
  const startVent = (mul) => {
    cap.vent = cap.ventMax = times.vent * mul; cap.hold = 0; cap.twin = 0;
    run.events.push({ type: "vent", dur: cap.vent });
    if (s.ventBurst) {
      credit = "vent burst";
      near(p.x, p.y, 60, (e) => {
        const dx = e.x - p.x, dy = e.y - p.y, d = Math.hypot(dx, dy) || 1;
        if (d < 45 + e.d.r) hitEnemy(run, e, s.ventBurst * waveHpMul(run.wave) * 0.8, (dx / d) * 80, (dy / d) * 80);
      });
      run.fx.push({ type: "ring", x: p.x, y: p.y, r: 45, t: 0.35, max: 0.35, color: "#ffb36b" });
    }
  };
  if (!times) { cap.charge = 0; cap.vent = 0; cap.twin = 0; }
  else if (cap.vent > 0) {
    cap.vent -= dt;
    if (rand() < dt * 30) steam(run);
    if (s.afterburn) {   // Afterburn: fire wherever the venting mech has walked
      const A = KEYSTONE.afterburn, last = cap.trail;
      if (!last || Math.hypot(p.x - last.x, p.y - last.y) >= A.every) {
        cap.trail = { x: p.x, y: p.y };
        run.pools.push({ x: p.x, y: p.y, r: A.radius, t: A.dur, max: A.dur, dps: A.dps * waveHpMul(run.wave) * (1 + s.dmgAll), bb: 0, tick: 0, seed: rand(), src: "afterburn" });
      }
    }
    if (cap.vent <= 0) { cap.vent = 0; cap.charge = 0; cap.trail = null; }
  } else if (cap.twin > 0) {   // Twin Capacitor: the second volley, as soon as there is something to hit
    const T = KEYSTONE.twin;
    cap.twin += dt;
    const plans = cap.twin >= 1 + T.gap ? energyOf().map((w) => [w, plan(run, w)]) : [];
    if (plans.some(([, pl]) => pl.ready)) { volley(plans); startVent(T.vent); }
    else if (cap.twin >= 1 + T.wait) startVent(1);   // nothing came into reach: an ordinary vent
  } else {
    if (cap.charge < 1 && cap.charge + dt / times.fill >= 1) run.events.push({ type: "charged" });
    cap.charge = Math.min(1, cap.charge + dt / times.fill);
    const plans = cap.charge >= 1 ? energyOf().map((w) => [w, plan(run, w)]) : [];
    if (plans.length) cap.hold += dt;
    if (plans.some(([, pl]) => pl.ready)) {
      volley(plans);
      if (s.twinCap) { cap.twin = 1; cap.hold = 0; } else startVent(1);
    }
  }

  // --- player shots
  for (const sh of run.shots) {
    sh.x += sh.vx * dt; sh.y += sh.vy * dt; sh.life -= dt;
    if (sh.life <= 0) continue;
    if (sh.slope) {   // climbing (or dipping) to flyer altitude, then level
      const nh = sh.h + sh.slope * Math.hypot(sh.vx, sh.vy) * dt;
      const top = sh.alt ?? FLY_ALT;
      if ((sh.slope > 0 && nh >= top) || (sh.slope < 0 && nh <= top)) { sh.h = top; sh.slope = 0; } else sh.h = nh;
    }
    if (!sh.air && solidAt(city, sh.x, sh.y)) {   // cover: rounds chew into whatever they hit
      damageAt(city, Math.floor(sh.y / TILE) * TCOLS + Math.floor(sh.x / TILE), sh.dmg * BUILDING_DMG.ballistic);
      if (s.ricochet && !sh.bounced) {   // Ricochet: off the wall, toward the nearest body if there is one
        const R = KEYSTONE.ricochet, px = sh.x - sh.vx * dt, py = sh.y - sh.vy * dt, sp = Math.hypot(sh.vx, sh.vy);
        const hx = solidAt(city, sh.x, py), hy = solidAt(city, px, sh.y);
        if (hx || !hy) sh.vx = -sh.vx;
        if (hy || !hx) sh.vy = -sh.vy;
        let best = null, bd = R.seek;
        near(px, py, R.seek, (e) => {
          if (e.dead || e.d.flying) return;
          const dx = e.x - px, dy = e.y - py, d = Math.hypot(dx, dy);
          if (d < bd && dx * sh.vx + dy * sh.vy > 0) { bd = d; best = e; }   // only ones on the side it bounces to
        });
        if (best) { sh.vx = ((best.x - px) / bd) * sp; sh.vy = ((best.y - py) / bd) * sp; }
        sh.x = px; sh.y = py; sh.bounced = true; sh.dmg *= R.dmg; sh.life = Math.max(sh.life, R.life); sh.slope = 0;
        run.parts.push({ x: px, y: py, vx: sh.vx * 0.2, vy: sh.vy * 0.2, t: 0.15, max: 0.15, color: "#fff6d6", size: 1, spark: true });
        run.events.push({ type: "tink" });
        continue;
      }
      sh.life = 0;
      for (let i = 0; i < 2; i++) {
        const a = Math.atan2(-sh.vy, -sh.vx) + (rand() - 0.5) * 2, v = 30 + rand() * 50;
        run.parts.push({ x: sh.x - sh.vx * dt, y: sh.y - sh.vy * dt, vx: Math.cos(a) * v, vy: Math.sin(a) * v, t: 0.25, max: 0.25, color: rand() < 0.5 ? "#9a948a" : "#c9c0b0", size: 1 });
      }
      continue;
    }
    let hit = null;
    near(sh.x, sh.y, 20, (e) => {
      if (hit || e.dead || e === sh.through) return;   // (a round that punched through doesn't hit the same body again)
      if (e.d.flying && !sh.air && Math.abs((sh.h ?? 4) - altOf(e)) > 4) return;   // low rounds at ground targets pass under flyers, as drawn
      const dx = e.x - sh.x, dy = e.y - sh.y, r = e.d.r + 1.5;
      if (dx * dx + dy * dy < r * r) hit = e;
    });
    if (hit) {
      const sp = Math.hypot(sh.vx, sh.vy);
      credit = sh.src || "autocannon"; hitDir = Math.atan2(sh.vy, sh.vx); hitEnemy(run, hit, sh.dmg, (sh.vx / sp) * 30, (sh.vy / sp) * 30); hitDir = null; proc(run, hit, sh.dmg, "ballistic");
      if (s.pierce && (sh.pierced || 0) < 3 && rand() < s.pierce) { sh.pierced = (sh.pierced || 0) + 1; sh.through = hit; }   // AP Rounds: it keeps going
      else sh.life = 0;
      run.fx.push({ type: "impact", x: sh.x, y: sh.y - (sh.h ?? 4), t: 0.07, max: 0.07 });
      run.events.push({ type: "tink" });
      for (let i = 0; i < 3; i++) {
        const a = Math.atan2(-sh.vy, -sh.vx) + (rand() - 0.5) * 1.8, v = 40 + rand() * 60;
        run.parts.push({ x: sh.x, y: sh.y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, t: 0.15, max: 0.15, color: "#ffe9a8", size: 1, spark: true });
      }
    }
  }
  run.shots = run.shots.filter((sh) => sh.life > 0);

  // --- enemy bolts
  for (const b of run.bolts) {
    b.x += b.vx * dt; b.y += b.vy * dt;
    const dx = p.x - b.x, dy = p.y - b.y, r = run.chassis.radius + 2.5;
    if (dx * dx + dy * dy < r * r) { hurtPlayer(run, b.dmg, b.src || "bolt"); b.dead = true; }
    if (solidAt(city, b.x, b.y)) b.dead = true;
  }
  run.bolts = run.bolts.filter((b) => !b.dead);

  // --- napalm: canisters arc over everything and burst into pools of fire
  for (const l of run.lobs) {
    if ((l.t += dt) < l.dur) continue;
    l.done = true;
    credit = "napalm"; blastAt(run, l.tx, l.ty, l.N.radius * 0.6, { enemies: l.dmg, src: "napalm" });
    run.pools.push({ x: l.tx, y: l.ty, r: l.N.radius, t: l.N.dur, max: l.N.dur, dps: l.dmg * l.N.burn, bb: l.N.buildingBurn, tick: 0, seed: rand() });
    run.events.push({ type: "napalm" });
    run.shake = Math.max(run.shake, 1.5);
  }
  run.lobs = run.lobs.filter((l) => !l.done);
  for (const pl of run.pools) {
    pl.t -= dt;
    near(pl.x, pl.y, pl.r + 16, (e) => {   // whatever stands (or hovers low) in it keeps burning
      if (e.dead || (e.d.flying && altOf(e) > 12) || Math.hypot(e.x - pl.x, (e.y - pl.y) * 1.4) > pl.r + e.d.r * 0.5) return;
      e.burn = Math.max(e.burn || 0, 0.7); e.burnDps = Math.max(e.burnDps || 0, pl.dps); e.burnSrc = pl.hostile ? "friendly fire" : pl.src || "napalm";
    });
    if (pl.hostile && (pl.hurtT -= dt) <= 0 && Math.hypot(p.x - pl.x, (p.y - pl.y) * 1.4) < pl.r + 2) { pl.hurtT = 0.4; hurtPlayer(run, pl.hostile * 0.4, "burning ground"); }
    if (pl.bb && (pl.tick -= dt) <= 0) {   // and it catches the buildings it touches
      pl.tick = 0.5;
      for (const b of run.city.buildings) {
        if (b.dead) continue;
        const nx = Math.max(b.x * TILE, Math.min(pl.x, (b.x + b.w) * TILE)), ny = Math.max(b.y * TILE, Math.min(pl.y, (b.y + b.h) * TILE));
        if (Math.hypot(nx - pl.x, ny - pl.y) < pl.r) { if (!(b.burn > 0)) { run.m.fires++; b.burnBy = "you"; } b.burn = Math.max(b.burn || 0, pl.bb); }
      }
    }
  }
  run.pools = run.pools.filter((pl) => pl.t > 0);

  if (run.chains?.length) {   // Chain Reaction blasts
    const C = KEYSTONE.chain;
    credit = "chain reaction";
    for (const c of run.chains) {
      if ((c.t -= dt) > 0) continue;
      near(c.x, c.y, C.radius + 16, (e) => {
        if (e.dead || Math.hypot(e.x - c.x, e.y - c.y) > C.radius + e.d.r) return;
        e.burn = Math.max(e.burn || 0, C.burn); e.burnDps = Math.max(e.burnDps || 0, c.dmg * C.burnFrac); e.burnSrc = "chain reaction";
        hitEnemy(run, e, c.dmg, (e.x - c.x) * 3, (e.y - c.y) * 3, true);
      });
      run.fx.push({ type: "boom", x: c.x, y: c.y, r: C.radius * 0.5, t: 0.35, max: 0.35 });
      run.events.push({ type: "boom", r: 8 });
      run.shake = Math.max(run.shake, 2);
    }
    run.chains = run.chains.filter((c) => c.t > 0);
  }

  // --- artillery shells: fly over everything, land where they were aimed
  blame = "invaders"; credit = "friendly fire";
  for (const sh of run.shells) {
    if ((sh.t += dt) < sh.dur) continue;
    sh.done = true;
    blastAt(run, sh.tx, sh.ty, sh.r, { player: sh.dmg * waveDmgMul(run.wave) * sh.mul, building: sh.building, src: sh.src });
    if (sh.pool) {   // a firebomb: leaves burning ground that hurts the mech (and anything else standing in it)
      run.pools.push({ x: sh.tx, y: sh.ty, r: sh.pool.radius, t: sh.pool.dur, max: sh.pool.dur, dps: sh.pool.enemyDps, bb: 0, tick: 0, seed: rand(), hostile: sh.pool.dps * waveDmgMul(run.wave) * sh.mul, hurtT: 0 });
      run.events.push({ type: "napalm" });
    }
  }
  run.shells = run.shells.filter((sh) => !sh.done);
  blame = "you";

  // --- missiles: climb, home on their target, burst
  for (const m of run.missiles) {
    m.age += dt; m.z = Math.max(m.z0 || 0, Math.min(16, (m.z0 || 0) + m.age * 50));
    if (m.target && !m.target.dead) { m.tx = m.target.x; m.ty = m.target.y; }
    const dx = m.tx - m.x, dy = m.ty - m.y, d = Math.hypot(dx, dy) || 1, sp = Math.min(m.speed, 60 + m.age * 260);
    const k = Math.min(1, dt * 7);
    m.vx += ((dx / d) * sp - m.vx) * k; m.vy += ((dy / d) * sp - m.vy) * k;
    m.x += m.vx * dt; m.y += m.vy * dt;
    if (rand() < 0.6) run.parts.push({ x: m.x, y: m.y - m.z, vx: (rand() - 0.5) * 8, vy: -6, t: 0.45, max: 0.45, color: "#9a9590", size: 1, steam: true });
    if (d < 6 || m.age > 3) {
      m.done = true;
      credit = m.src || "missiles";
      near(m.tx, m.ty, m.aoe + 16, (e) => { if (Math.hypot(e.x - m.tx, e.y - m.ty) < m.aoe + e.d.r) proc(run, e, m.dmg, "ballistic"), hitEnemy(run, e, m.dmg, (e.x - m.tx) * 3, (e.y - m.ty) * 3); });
      buildingsAround(run, m.tx, m.ty, m.aoe, m.dmg * BUILDING_DMG.ballistic * 0.6);
      run.fx.push({ type: "boom", x: m.tx, y: m.ty, r: 6, t: 0.35, max: 0.35 });
      run.fx.push({ type: "ring", x: m.tx, y: m.ty, r: m.aoe + 4, t: 0.22, max: 0.22, color: "#ffd27a" });
      run.shake = Math.max(run.shake, 1.4);
      run.events.push({ type: "boom", r: 5 });
    }
  }
  run.missiles = run.missiles.filter((m) => !m.done);
  run.enemies = run.enemies.filter((e) => !e.dead);

  processCollapses(run);
  tickPickups(run, dt);
  tickFx(run, dt);

  if (p.hp <= 0) { p.hp = 0; run.phase = "dead"; run.events.push({ type: "dead" }); return; }
  if (run.waveTime >= wave.duration) clearWave(run);
}

// ---------------------------------------------------------------- the Hive Block
const HIVE_BANK = 1e9;   // the nest's building holds this much HP; whatever is knocked off it goes to the hive
function hiveSite(run) {   // a big standing building 90-230px from the mech (else the biggest standing one)
  const p = run.player, ok = run.city.buildings.filter((b) => !b.dead && !b.fixed && b.w * b.h >= 4);
  const score = (b) => { const d = Math.hypot((b.x + b.w / 2) * TILE - p.x, (b.y + b.h / 2) * TILE - p.y); return (d > 90 && d < 230 ? 100 : 0) + b.w * b.h; };
  return ok.sort((a, b) => score(b) - score(a))[0] || null;
}
function tickHive(run, e, dt) {
  const b = run.city.buildings[e.bid], H = e.d.hive;
  e.flash -= dt;
  if (!b || b.dead) { if (!e.dead) { e.hp = 0; hitEnemy(run, e, 1); } return; }
  const knocked = b.hiveBank - b.hp;   // damage the building took this frame
  if (knocked > 0) { b.hp = b.hiveBank; hitEnemy(run, e, knocked * H.routed, 0, 0, true); if (e.dead) return; }
  e.kx = e.ky = 0;
  b.hiveFrac = Math.max(0, e.hp / e.maxHp);
  const enraged = b.hiveFrac < H.enraged;
  if ((e.shootT -= dt) > 0) return;
  e.shootT = H.every * (enraged ? 0.6 : 1);
  const city = run.city, rand = run.rand, n = H.n + (enraged ? 1 : 0);
  const brood = run.enemies.filter((q) => q.fromHive && !q.dead).length + run.marks.filter((m) => m.fromHive).length;
  for (let i = 0, tries = 0; i < n && tries < 20 && brood + i < H.cap && run.enemies.length + run.marks.length < MAX_ENEMIES; tries++) {   // out of a random side
    const side = Math.floor(rand() * 4), f = rand();
    const x = side < 2 ? (b.x + f * b.w) * TILE : side === 2 ? b.x * TILE - 7 : (b.x + b.w) * TILE + 7;
    const y = side === 0 ? b.y * TILE - 7 : side === 1 ? (b.y + b.h) * TILE + 7 : (b.y + f * b.h) * TILE;
    if (solidAt(city, x, y) || !reachable(run.field, x, y)) continue;
    run.marks.push({ x, y, t: 0.5, max: 0.5, type: pick(rand, H.pool), noElite: true, fromHive: true });
    i++;
  }
  run.events.push({ type: "hive" });
}

function spawnPoint(run, minDist) {
  const p = run.player, city = run.city;
  let best = null;
  for (let i = 0; i < 60; i++) {
    const tx = 1 + Math.floor(run.rand() * (TCOLS - 2)), ty = 1 + Math.floor(run.rand() * (TROWS - 2));
    const x = (tx + 0.5) * TILE, y = (ty + 0.5) * TILE;
    if (city.tile[ty * TCOLS + tx] !== T.GROUND && city.tile[ty * TCOLS + tx] !== T.RUBBLE || !reachable(run.field, x, y)) continue;
    const d = Math.hypot(x - p.x, y - p.y);
    if (d >= minDist && d < minDist * 2.6) return { x, y };
    if (d >= minDist && !best) best = { x, y };
  }
  return best || { x: city.spawn.x + minDist, y: city.spawn.y };
}

/** Nearest enemy in range with a clear line of fire; if none, the nearest anyway (shots chew the cover). */
function sightedEnemy(run, range) {
  const p = run.player, r2 = range * range, cands = [];
  for (const e of run.enemies) {
    if (e.dead) continue;
    const d2 = reachOf(e, p) ** 2;
    if (d2 < r2) cands.push([d2, e]);
  }
  if (!cands.length) return null;
  cands.sort((a, b) => a[0] - b[0]);
  for (let i = 0; i < Math.min(8, cands.length); i++) {   // flyers are above the cover; a hive is hit through its walls
    const e = cands[i][1];
    if (e.d.flying || (e.d.hive && cands[i][0] < 30 * 30) || clearLine(run.city, p.x, p.y, e.x, e.y)) return e;
  }
  return cands[0][1];
}

/** Damage each building with a tile inside a swing arc (once per building) */
function buildingsInArc(run, a, arc, reach, dmg) {
  const p = run.player, city = run.city, seen = new Set();
  const tx0 = Math.floor((p.x - reach) / TILE), tx1 = Math.floor((p.x + reach) / TILE);
  const ty0 = Math.floor((p.y - reach) / TILE), ty1 = Math.floor((p.y + reach) / TILE);
  for (let ty = ty0; ty <= ty1; ty++) for (let tx = tx0; tx <= tx1; tx++) {
    if (tx < 0 || ty < 0 || tx >= TCOLS || ty >= TROWS) continue;
    const id = city.bid[ty * TCOLS + tx];
    if (id < 0 || seen.has(id) || city.buildings[id].dead) continue;
    const nx = Math.max(tx * TILE, Math.min(p.x, (tx + 1) * TILE)), ny = Math.max(ty * TILE, Math.min(p.y, (ty + 1) * TILE));
    const d = Math.hypot(nx - p.x, ny - p.y);
    if (d > reach || (d > 2 && angDiff(Math.atan2(ny - p.y, nx - p.x), a) > arc / 2 + 0.3)) continue;
    seen.add(id);
    damageBuilding(city, city.buildings[id], dmg);
  }
}

/** A beat of hit-stop, rate-limited so fast weapons don't make the game stutter */
function hitStop(run, secs) {
  if (run.time - (run.lastStop ?? -9) < 0.2) return;
  run.lastStop = run.time;
  run.freeze = Math.max(run.freeze, secs);
}

/** Lob an artillery shell from (x0,y0) to land at (tx,ty) */
function lob(run, x0, y0, tx, ty, shell, mul, src) {
  if (solidAt(run.city, tx, ty)) { tx = run.player.x; ty = run.player.y; }
  run.shells.push({ x0, y0, tx, ty, t: 0, dur: shell.flight, r: shell.radius, dmg: shell.dmg, building: shell.building, mul, src, pool: shell.pool });
  run.events.push({ type: "lob", dur: shell.flight });
}

/** An explosion on the ground: hurts the mech if it's inside, chews buildings, flattens props */
function blastAt(run, x, y, r, { player = 0, building = 0, enemies = 0, src = "blast" } = {}) {
  const p = run.player;
  if (player && Math.hypot(p.x - x, p.y - y) < r + run.chassis.radius) hurtPlayer(run, player, src);
  if (enemies) near(x, y, r + 16, (e) => { if (!e.dead && Math.hypot(e.x - x, e.y - y) < r + e.d.r) hitEnemy(run, e, enemies, (e.x - x) * 4, (e.y - y) * 4); });
  if (building) buildingsAround(run, x, y, r, building);
  breakProps(run, x, y, r * 0.6);
  run.fx.push({ type: "boom", x, y, r: r * 0.5, t: 0.45, max: 0.45 });
  run.shake = Math.max(run.shake, 3 + r / 8);
  run.events.push({ type: "boom", r: r / 2 });
}

/** Sapper detonation (fuse ran out, or it was shot) */
function explode(run, e) {
  if (e.blown) return;
  e.blown = true; e.dead = true;
  const b = e.d.blast, was = [blame, credit];
  blame = "invaders"; credit = "friendly fire";
  blastAt(run, e.x, e.y, b.radius, { player: b.dmg * waveDmgMul(run.wave) * e.dmgMul, building: b.building, enemies: b.enemyDmg * waveHpMul(run.wave), src: "sapper blast" });
  [blame, credit] = was;
}

/** Damage each building with a tile within r of a point (once per building) */
function buildingsAround(run, x, y, r, dmg) {
  const city = run.city, seen = new Set();
  for (let ty = Math.floor((y - r) / TILE); ty <= Math.floor((y + r) / TILE); ty++) for (let tx = Math.floor((x - r) / TILE); tx <= Math.floor((x + r) / TILE); tx++) {
    if (tx < 0 || ty < 0 || tx >= TCOLS || ty >= TROWS) continue;
    const id = city.bid[ty * TCOLS + tx];
    if (id < 0 || seen.has(id) || city.buildings[id].dead) continue;
    const nx = Math.max(tx * TILE, Math.min(x, (tx + 1) * TILE)), ny = Math.max(ty * TILE, Math.min(y, (ty + 1) * TILE));
    if (Math.hypot(nx - x, ny - y) > r) continue;
    seen.add(id);
    damageBuilding(city, city.buildings[id], dmg);
  }
}

/** Set buildings in a cone alight */
function igniteInArc(run, a, arc, reach, secs) {
  const p = run.player, city = run.city;
  for (let ty = Math.floor((p.y - reach) / TILE); ty <= Math.floor((p.y + reach) / TILE); ty++) for (let tx = Math.floor((p.x - reach) / TILE); tx <= Math.floor((p.x + reach) / TILE); tx++) {
    if (tx < 0 || ty < 0 || tx >= TCOLS || ty >= TROWS) continue;
    const id = city.bid[ty * TCOLS + tx];
    if (id < 0 || city.buildings[id].dead) continue;
    const nx = Math.max(tx * TILE, Math.min(p.x, (tx + 1) * TILE)), ny = Math.max(ty * TILE, Math.min(p.y, (ty + 1) * TILE));
    const d = Math.hypot(nx - p.x, ny - p.y);
    if (d > reach || (d > 2 && angDiff(Math.atan2(ny - p.y, nx - p.x), a) > arc / 2 + 0.3)) continue;
    if (!(city.buildings[id].burn > 0)) { run.m.fires++; city.buildings[id].burnBy = "you"; }
    city.buildings[id].burn = Math.max(city.buildings[id].burn || 0, secs);
  }
}

/** Cars, trees and lamps near a point get flattened */
function breakProps(run, x, y, r) {
  for (const pr of run.city.props) {
    if (pr.broken || Math.abs(pr.x - x) > r + 7 || Math.abs(pr.y - y) > r + 7) continue;
    pr.broken = true;
    if (blame === "you" && run.m.props[pr.type] != null) run.m.props[pr.type]++;
    run.events.push({ type: "crunch" });
    for (let i = 0; i < 5; i++) {
      const a = run.rand() * Math.PI * 2, v = 20 + run.rand() * 40;
      run.parts.push({ x: pr.x, y: pr.y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, t: 0.35, max: 0.35, color: pr.type === "tree" ? "#3f6b3a" : "#8a8f99", size: 1 });
    }
  }
}

/** Buildings that fell this tick: dust, debris, shake, a little salvage */
function processCollapses(run) {
  const city = run.city;
  while (city.collapsed.length) {
    const b = city.buildings[city.collapsed.shift()];
    run.tally.buildings++; run.m.leveled[b.lastBlame || "you"]++;
    const cx = (b.x + b.w / 2) * TILE, cy = (b.y + b.h / 2) * TILE;
    run.fx.push({ type: "collapse", bid: b.id, x: cx, y: cy, t: 0.7, max: 0.7 });
    run.shake = Math.max(run.shake, 3 + b.height * 2);
    run.events.push({ type: "collapse", size: b.w * b.h });
    for (let i = 0; i < 16 + b.w * b.h * 4; i++) {   // dust billows out of the footprint
      const x = (b.x + run.rand() * b.w) * TILE, y = (b.y + run.rand() * b.h) * TILE, a = run.rand() * Math.PI * 2, v = 15 + run.rand() * 55;
      run.parts.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 12, t: 0.9 + run.rand() * 1.0, max: 1.9, color: run.rand() < 0.5 ? "#8c867c" : "#6f6a62", size: 3 + (run.rand() * 3 | 0), steam: true });
    }
    for (let i = 0; i < 8 + b.w * b.h; i++) {   // chunks thrown clear
      const a = run.rand() * Math.PI * 2, v = 60 + run.rand() * 90;
      run.parts.push({ x: cx, y: cy, vx: Math.cos(a) * v, vy: Math.sin(a) * v, t: 0.5 + run.rand() * 0.3, max: 0.8, color: run.rand() < 0.5 ? "#5a564f" : "#2a2724", size: 2 });
    }
    breakProps(run, cx, cy, Math.max(b.w, b.h) * TILE * 0.6);
    if (run.stats.wrecking) {   // Wrecking Crew: whatever stands beside it goes under
      const W = KEYSTONE.wrecking, was = credit, dmg = (W.base + W.perTile * b.w * b.h) * waveHpMul(run.wave) * (1 + run.stats.dmgAll);
      const x0 = b.x * TILE - W.margin, x1 = (b.x + b.w) * TILE + W.margin, y0 = b.y * TILE - W.margin, y1 = (b.y + b.h) * TILE + W.margin;
      credit = "wrecking crew";
      for (const e of run.enemies) if (!e.dead && !e.d.hive && !(e.d.flying && altOf(e) > 12) && e.x > x0 && e.x < x1 && e.y > y0 && e.y < y1) hitEnemy(run, e, dmg, (e.x - cx) * 2, (e.y - cy) * 2);
      credit = was;
      run.fx.push({ type: "ring", x: cx, y: cy, r: Math.max(b.w, b.h) * TILE * 0.5 + W.margin, t: 0.4, max: 0.4, color: "#d8c9a8" });
    }
    for (let n = Math.max(1, Math.round((b.w * b.h) / 3)); n > 0; n--) {
      run.pickups.push({ x: (b.x + 0.2 + run.rand() * (b.w - 0.4)) * TILE, y: (b.y + 0.2 + run.rand() * (b.h - 0.4)) * TILE, n: 1, v: 0, pull: false });
    }
  }
}

// how far away an enemy is for targeting: a hive counts from its building's walls, not its centre
const reachOf = (e, p) => Math.max(0, Math.hypot(e.x - p.x, e.y - p.y) - (e.d.hive ? e.d.r : 0));
/** The Crusher's furnace beam down its locked lane: the mech, its own swarm, and every building across it */
export const beamOrigin = (e) => ({ x: e.x + Math.cos(e.beamAim) * e.d.r * 0.6, y: e.y + Math.sin(e.beamAim) * e.d.r * 0.6 });
function furnaceBeam(run, e) {
  const B = e.d.beam, a = e.beamAim, ca = Math.cos(a), sa = Math.sin(a), { x: ox, y: oy } = beamOrigin(e), p = run.player;
  const inLane = (x, y, r) => { const dx = x - ox, dy = y - oy, along = dx * ca + dy * sa; return along > -r && along < B.len + r && Math.abs(dx * sa - dy * ca) < B.width / 2 + r; };
  if (inLane(p.x, p.y, run.chassis.radius)) hurtPlayer(run, B.dmg * waveDmgMul(run.wave) * e.dmgMul, "crusher beam");
  for (const q of run.enemies) if (q !== e && !q.dead && !q.d.boss && !(q.d.flying && altOf(q) > 12) && inLane(q.x, q.y, q.d.r)) hitEnemy(run, q, B.enemy * waveHpMul(run.wave), ca * 80, sa * 80);
  const cut = new Set();
  for (let s = 0; s <= B.len; s += 6) for (const off of [-B.width / 2 + 2, 0, B.width / 2 - 2]) {
    const tx = Math.floor((ox + ca * s - sa * off) / TILE), ty = Math.floor((oy + sa * s + ca * off) / TILE);
    if (tx >= 0 && ty >= 0 && tx < TCOLS && ty < TROWS) { const id = run.city.bid[ty * TCOLS + tx]; if (id >= 0) cut.add(id); }
  }
  for (const id of cut) damageBuilding(run.city, run.city.buildings[id], B.building);
  for (let i = 0; i < 30; i++) {   // embers shed along the lane
    const s = run.rand() * B.len, off = (run.rand() - 0.5) * B.width, v = 20 + run.rand() * 40, pa = a + Math.PI / 2 * (run.rand() < 0.5 ? 1 : -1);
    run.parts.push({ x: ox + ca * s - sa * off, y: oy + sa * s + ca * off, vx: Math.cos(pa) * v, vy: Math.sin(pa) * v - 10, t: 0.5, max: 0.5, color: run.rand() < 0.5 ? "#ffd36b" : "#ff6a3c", size: 1 + (run.rand() < 0.3 ? 1 : 0), fire: true });
  }
  run.fx.push({ type: "furnaceBeam", x: ox, y: oy, a, len: B.len, w: B.width, t: 0.5, max: 0.5 });
  run.shake = Math.max(run.shake, 7); run.flashT = Math.max(run.flashT || 0, 0.15);
  run.events.push({ type: "beamFire" });
}

/** The ground enemy in range with the most company within r (napalm's target) */
function densest(run, range, r) {
  const p = run.player, cands = run.enemies.filter((e) => !e.dead && !e.d.flying && !e.d.hive && reachOf(e, p) < range).slice(0, 40);
  let best = null, bn = -1;
  for (const e of cands) { let n = 0; for (const q of cands) if (Math.hypot(q.x - e.x, q.y - e.y) < r) n += isHeavy(q) ? 3 : 1; if (n > bn) { bn = n; best = e; } }
  return best || nearestEnemy(run, range);
}

function nearestEnemy(run, range) {
  const p = run.player;
  let best = null, bd = range;
  for (const e of run.enemies) {
    if (e.dead) continue;
    const d = reachOf(e, p);
    if (d < bd) { bd = d; best = e; }
  }
  return best;
}

const isHeavy = (e) => (e.d.mass || 1) >= 3;
const threat = (list) => list.reduce((t, e) => t + (isHeavy(e) ? 3 : 1), 0);

/** Should this energy weapon fire now, and where? Follows run.targeting. */
function plan(run, w) {
  const def = WEAPONS[w.key], p = run.player, mode = run.targeting;
  const range = def.range * (1 + run.stats.rangeMul);
  const need = run.cap.hold >= HOLD_GIVEUP ? 1 : CROWD_NEED;
  if (def.kind === "nova") {
    const hits = run.enemies.filter((e) => !e.dead && Math.hypot(e.x - p.x, e.y - p.y) < range + e.d.r);
    const t = threat(hits);
    return { ready: mode === "nearest" ? t > 0 : t >= need || (mode === "heavies" && hits.some(isHeavy)) };
  }
  if (def.kind === "arc") {   // the best place to start a chain: try the 8 nearest in range
    const starts = run.enemies.filter((e) => !e.dead && Math.hypot(e.x - p.x, e.y - p.y) < range + e.d.r)
      .sort((a, b) => Math.hypot(a.x - p.x, a.y - p.y) - Math.hypot(b.x - p.x, b.y - p.y)).slice(0, 8);
    if (!starts.length) return { ready: false, aim: p.aim };
    if (mode === "nearest") return { ready: true, aim: Math.atan2(starts[0].y - p.y, starts[0].x - p.x), start: starts[0] };
    let best = null;
    for (const e of starts) { const t = threat(arcChain(run, e, def).hit); if (!best || t > best.t) best = { e, t }; }
    const heavy = mode === "heavies" && starts.some(isHeavy);
    return { ready: heavy || best.t >= need, aim: Math.atan2(best.e.y - p.y, best.e.x - p.x), start: heavy ? starts.find(isHeavy) : best.e };
  }
  // beam candidates: up to 40 nearest enemies in range; each defines a line through it
  const cands = run.enemies
    .filter((e) => !e.dead)
    .map((e) => [e, Math.hypot(e.x - p.x, e.y - p.y)])
    .filter(([, d]) => d < range)
    .sort((a, b) => a[1] - b[1])
    .slice(0, 40)
    .map(([e]) => e);
  if (!cands.length) return { ready: false, aim: p.aim };
  const lineTo = (e) => Math.atan2(e.y - p.y, e.x - p.x);
  if (mode === "nearest") return { ready: true, aim: lineTo(cands[0]) };
  const heavy = mode === "heavies" ? cands.filter(isHeavy).sort((a, b) => b.hp - a.hp)[0] : null;
  let best = null;
  for (const c of cands) {
    const a = lineTo(c), hits = beamHits(run, a, range, def.width);
    if (heavy && !hits.includes(heavy)) continue;
    const t = threat(hits);
    if (!best || t > best.t) best = { a, t };
  }
  return { ready: !!heavy || best.t >= need, aim: best.a };
}

/** Lightning's path from a first enemy: nearest un-struck enemy within reach each jump; when none is in
 *  reach, an unbroken lamp post carries it on (a jump with no hit). */
function arcChain(run, start, def) {
  const hit = [start], pts = [[start.x, start.y - (start.d.flying ? altOf(start) : 4)]], seen = new Set(hit), lamps = new Set();
  let cx = start.x, cy = start.y;
  for (let j = 1; j < def.chains; j++) {
    let best = null, bd = def.jump;
    for (const e of run.enemies) { if (e.dead || seen.has(e)) continue; const d = Math.hypot(e.x - cx, e.y - cy); if (d < bd) { bd = d; best = e; } }
    if (best) { seen.add(best); hit.push(best); cx = best.x; cy = best.y; pts.push([cx, cy - (best.d.flying ? altOf(best) : 4)]); continue; }
    let lamp = null, ld = def.jump;
    for (const pr of run.city.props) { if (pr.type !== "lamp" || pr.broken || lamps.has(pr)) continue; const d = Math.hypot(pr.x - cx, pr.y - cy); if (d < ld) { ld = d; lamp = pr; } }
    if (!lamp) break;
    lamps.add(lamp); cx = lamp.x; cy = lamp.y; pts.push([cx, cy - 12]);
  }
  return { hit, pts };
}

function discharge(run, w, aim, pl) {
  credit = w.key;
  const def = WEAPONS[w.key], p = run.player, s = run.stats, dmg = weaponDmg(run, w);
  const range = def.range * (1 + s.rangeMul);
  if (def.kind === "arc") {
    const start = pl?.start && !pl.start.dead ? pl.start : nearestEnemy(run, range);
    if (!start) return;
    const { hit, pts } = arcChain(run, start, def), m = mountPoint(run, run.weapons.indexOf(w));
    hit.forEach((e, i) => { hitEnemy(run, e, dmg * def.falloff ** i, 0, 0); proc(run, e, dmg * def.falloff ** i, "energy"); e.stunT = Math.max(e.stunT || 0, def.stun); });
    for (const [x, y] of pts) for (let k = 0; k < 4; k++) {
      const a = run.rand() * Math.PI * 2, v = 30 + run.rand() * 50;
      run.parts.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, t: 0.25, max: 0.25, color: run.rand() < 0.5 ? "#e8fbff" : "#6fd6ff", size: 1, spark: true, energy: true });
    }
    run.fx.push({ type: "arc", pts: [[m.x + Math.cos(aim ?? p.aim) * def.barrel, m.y + Math.sin(aim ?? p.aim) * def.barrel], ...pts], t: 0.3, max: 0.3 });
    p.aim = Math.atan2(start.y - p.y, start.x - p.x);
    run.shake = Math.max(run.shake, 3);
    run.events.push({ type: "arc" });
    return;
  }
  if (def.kind === "nova") {
    near(p.x, p.y, range + 20, (e) => {
      const dx = e.x - p.x, dy = e.y - p.y, d = Math.hypot(dx, dy) || 1;
      if (d < range + e.d.r) { hitEnemy(run, e, dmg, (dx / d) * def.knock, (dy / d) * def.knock); proc(run, e, dmg, "energy"); }
    });
    run.fx.push({ type: "ring", x: p.x, y: p.y, r: range, t: 0.4, max: 0.4, color: "#8fe3ff", thick: true });
    run.fx.push({ type: "ring", x: p.x, y: p.y, r: range * 0.6, t: 0.3, max: 0.3, color: "#dff8ff" });
    run.fx.push({ type: "dust", x: p.x, y: p.y, r: range * 0.8, t: 0.6, max: 0.6 });
    buildingsInArc(run, 0, Math.PI * 2, range, dmg * BUILDING_DMG.energy);
    run.events.push({ type: "nova" });
    return;
  }
  const bestA = aim ?? p.aim, ex = p.x + Math.cos(bestA) * range, ey = p.y + Math.sin(bestA) * range;
  hitDir = bestA;   // a beam comes from the mech: a Shield Drone facing it turns most of it
  for (const e of beamHits(run, bestA, range, def.width)) { hitEnemy(run, e, dmg, Math.cos(bestA) * 60, Math.sin(bestA) * 60); proc(run, e, dmg, "energy"); }
  hitDir = null;
  // beams pierce cover, cutting into every building on the line
  const cut = new Set();
  traverse(p.x, p.y, ex, ey, (tx, ty) => { const id = tx >= 0 && ty >= 0 && tx < TCOLS && ty < TROWS ? run.city.bid[ty * TCOLS + tx] : -1; if (id >= 0) cut.add(id); return false; });
  const rail = def.kind === "rail";
  for (const id of cut) damageBuilding(run.city, run.city.buildings[id], dmg * BUILDING_DMG.energy * (rail ? 0.7 : 1));
  const m = mountPoint(run, run.weapons.indexOf(w));
  run.fx.push({ type: rail ? "rail" : "beam", x1: m.x + Math.cos(bestA) * def.barrel, y1: m.y + Math.sin(bestA) * def.barrel, x2: ex, y2: ey - (p.y - m.y), w: def.width, t: rail ? 0.4 : 0.3, max: rail ? 0.4 : 0.3 });
  if (rail) {
    run.shake = Math.max(run.shake, 8);
    run.freeze = Math.max(run.freeze, 0.09);
    run.fx.push({ type: "flare", x: m.x + Math.cos(bestA) * def.barrel, y: m.y + Math.sin(bestA) * def.barrel, t: 0.25, max: 0.25, color: "#e6d4ff" });
    const rand = run.rand;
    for (let i = 0; i < 24; i++) {   // sparks shed along the slug's path
      const f = rand(), a = bestA + Math.PI / 2 * (rand() < 0.5 ? 1 : -1) + (rand() - 0.5), v = 20 + rand() * 50;
      run.parts.push({ x: p.x + (ex - p.x) * f, y: p.y + (ey - p.y) * f, vx: Math.cos(a) * v, vy: Math.sin(a) * v, t: 0.4, max: 0.4, color: rand() < 0.5 ? "#e6d4ff" : "#a67cff", size: 1, spark: true, energy: true });
    }
  }
  p.aim = bestA;
  run.events.push({ type: rail ? "rail" : "beam" });
}

function beamHits(run, a, range, width) {
  const p = run.player, cx = Math.cos(a), cy = Math.sin(a), out = [];
  for (const e of run.enemies) {
    if (e.dead) continue;
    const dx = e.x - p.x, dy = e.y - p.y, along = dx * cx + dy * cy;
    if (along < 0 || along > range + e.d.r) continue;
    if (Math.abs(dx * cy - dy * cx) <= width / 2 + e.d.r) out.push(e);
  }
  return out;
}

/** Family procs from modules: energy hits may set the target on fire or arc to a neighbour (half damage, no further
 *  procs); ballistic hits may set it on fire. Called after a weapon's own hit. */
function proc(run, e, dmg, fam) {
  const s = run.stats, rand = run.rand;
  const ig = fam === "energy" ? s.energyIgnite : fam === "ballistic" ? s.ballisticIgnite : 0;
  if (ig && !e.dead && rand() < ig) { e.burn = Math.max(e.burn || 0, 2.5); e.burnDps = Math.max(e.burnDps || 0, Math.max(3, dmg * 0.25)); e.burnSrc = fam === "energy" ? "plasma" : "incend"; }
  if (fam === "energy" && s.energyArc && rand() < s.energyArc) {
    let best = null, bd = 48;
    for (const q of run.enemies) { if (q === e || q.dead) continue; const d = Math.hypot(q.x - e.x, q.y - e.y); if (d < bd) { bd = d; best = q; } }
    if (best) {
      const was = credit; credit = "coils"; hitEnemy(run, best, dmg * 0.5, 0, 0, true); credit = was;
      run.fx.push({ type: "arc", pts: [[e.x, e.y - 4], [best.x, best.y - 4]], t: 0.16, max: 0.16 });
    }
  }
}

// The direction a hit is travelling (rounds, beams), or null for blast, fire, melee and ramming: only directed
// hits can be stopped by a Shield Drone's plate.
let hitDir = null;
/** Static Field: a melee hit jumps to the nearest other enemy */
function staticArc(run, e, dmg) {
  const S = KEYSTONE.static;
  let best = null, bd = S.jump;
  near(e.x, e.y, S.jump, (q) => { if (q === e || q.dead) return; const d = Math.hypot(q.x - e.x, q.y - e.y); if (d < bd) { bd = d; best = q; } });
  if (!best) return;
  const was = credit; credit = "static field"; hitEnemy(run, best, dmg * S.frac, 0, 0, true); credit = was;
  run.fx.push({ type: "arc", pts: [[e.x, e.y - 4], [best.x, best.y - 4]], t: 0.14, max: 0.14 });
}
const wrapAngle = (a) => Math.atan2(Math.sin(a), Math.cos(a));
function hitEnemy(run, e, dmg, kx, ky, quiet = false) {
  if (e.dead) return;
  if (e.d.shield && hitDir != null && e.face != null && Math.abs(wrapAngle(hitDir + Math.PI - e.face)) < e.d.shield.arc) {   // on the plate
    dmg *= 1 - e.d.shield.block; kx = 0; ky = 0; e.blockT = 0.12;
    run.events.push({ type: "tink" });
    const a = e.face + (run.rand() - 0.5) * 1.6;
    run.parts.push({ x: e.x + Math.cos(e.face) * 6, y: e.y + Math.sin(e.face) * 6 - 3, vx: Math.cos(a) * 50, vy: Math.sin(a) * 50, t: 0.2, max: 0.2, color: "#dff3ff", size: 1, spark: true });
  }
  const applied = Math.min(dmg, Math.max(0, e.hp));
  run.m.dealt += applied; run.m.dmgBy[credit] = (run.m.dmgBy[credit] || 0) + applied;
  e.hp -= dmg; e.flash = quiet ? Math.max(e.flash, 0.03) : 0.08;
  const m = e.d.mass || 1;
  e.kx += kx / m; e.ky += ky / m;
  if (!quiet) run.texts.push({ x: e.x + (run.rand() - 0.5) * 6, y: e.y - e.d.r, n: Math.round(dmg), t: 0.6, max: 0.6 });
  if (e.hp > 0) { if (!quiet) run.events.push({ type: "hit" }); return; }
  run.events.push({ type: "boom", r: e.d.r });
  e.dead = true; run.kills++;
  run.tally.kills++; if (e.elite) run.tally.elites++; if (e.d.boss) { run.tally.bosses++; run.m.bossKillT = run.time; }
  run.fx.push({ type: "boom", x: e.x, y: e.y, r: e.d.r, t: 0.4 + e.d.r * 0.02, max: 0.4 + e.d.r * 0.02 });
  for (let i = 0; i < 7 + e.d.r; i++) {
    const a = run.rand() * Math.PI * 2, sp = 30 + run.rand() * 70;
    run.parts.push({ x: e.x, y: e.y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, t: 0.4 + run.rand() * 0.3, max: 0.7, color: e.d.color, size: 1 + (run.rand() * 2 | 0), shrapnel: true });
  }
  gainXp(run, e.d.salvage * (e.elite ? ELITE.salvage : 1));
  let n = e.d.salvage * (e.elite ? ELITE.salvage : 1);
  if (run.stats.bonusSalvage && run.rand() < run.stats.bonusSalvage) n += 1;   // Kestrel: the scavenger's cut
  if (run.volley && run.stats.volleyBounty) { if (run.volley.first) run.volley.first = false; else if (run.rand() < run.stats.volleyBounty) n += 1; }   // Tempest: volley bounty (a chance per extra kill)
  while (n > 0) {
    const v = n >= 5 ? 5 : 1; n -= v;
    run.pickups.push({ x: e.x + (run.rand() - 0.5) * 10, y: e.y + (run.rand() - 0.5) * 10, n: v, v: 0, pull: false });
  }
  if (e.d.boss) { run.shake = Math.max(run.shake, 10); run.freeze = 0.18; }
  if (e.d.hive) {   // the nest dies and the block comes down with it
    const b = run.city.buildings[e.bid];
    if (b && !b.dead) { b.hiveBank = b.hiveFrac = undefined; b.hp = 1; damageBuilding(run.city, b, 10); }
  }
  if (e.d.r >= 9) breakProps(run, e.x, e.y, e.d.r + 6);
  if (run.stats.chainReaction && e.burn > 0 && !e.d.blast) {   // Chain Reaction: it goes up a beat later, so a crowd ripples
    const C = KEYSTONE.chain;
    (run.chains ||= []).push({ x: e.x, y: e.y, t: C.delay, dmg: Math.min(e.maxHp, 60 * waveHpMul(run.wave)) * C.hpFrac });
  }
  if (e.d.blast) explode(run, e);   // shot sappers still go off: chain reactions
}

function gainXp(run, n) {
  run.xp += n;
  while (run.xp >= XP.next(run.level)) {
    run.xp -= XP.next(run.level); run.level++; run.pending++;
    run.texts.push({ x: run.player.x, y: run.player.y - 16, n: "LEVEL UP", t: 1.1, max: 1.1, big: true });
    run.events.push({ type: "levelup" });
  }
}

function hurtPlayer(run, dmg, src = "other") {
  const p = run.player;
  if (p.iframes > 0) return;
  run.m.hits++; run.m.takenRaw += dmg;
  if (run.stats.dodge && run.rand() < run.stats.dodge) {   // glanced off
    run.m.glanced++;
    p.iframes = PLAYER_IFRAMES * 0.5;
    run.texts.push({ x: p.x, y: p.y - 12, n: "glance", t: 0.5, max: 0.5 });
    return;
  }
  p.hp -= dmg * armorMul(run.stats.armor);
  run.m.taken += dmg * armorMul(run.stats.armor);
  run.m.bySrc[src] = (run.m.bySrc[src] || 0) + dmg * armorMul(run.stats.armor);
  p.iframes = PLAYER_IFRAMES; p.hurt = 0.3;
  run.events.push({ type: "hurt" });
  run.shake = Math.max(run.shake, 3);
}

function steam(run) {
  const p = run.player, a = -Math.PI / 2 + (run.rand() - 0.5) * 1.6;
  run.parts.push({ x: p.x + (run.rand() - 0.5) * 10, y: p.y - 4, vx: Math.cos(a) * 18, vy: Math.sin(a) * 26 - 6, t: 0.7, max: 0.7, color: "#d9e2ea", size: 2, steam: true });
}

function tickFx(run, dt) {
  for (const f of run.fx) f.t -= dt;
  run.fx = run.fx.filter((f) => f.t > 0);
  for (const q of run.parts) { q.x += q.vx * dt; q.y += q.vy * dt; q.vx *= 0.92; q.vy *= 0.92; q.t -= dt; }
  run.parts = run.parts.filter((q) => q.t > 0);
  for (const t of run.texts) { t.y -= 18 * dt; t.t -= dt; }
  run.texts = run.texts.filter((t) => t.t > 0);
  run.shake = Math.max(0, run.shake - dt * 20);
  if (run.flashT > 0) run.flashT = Math.max(0, run.flashT - dt);
}

function tickPickups(run, dt) {
  const p = run.player;
  for (const k of run.pickups) {
    const dx = p.x - k.x, dy = p.y - k.y, d = Math.hypot(dx, dy) || 1;
    if (d < run.stats.pickup || run.clearing > 0) k.pull = true;
    if (k.pull) { k.v = Math.min(400, k.v + 900 * dt); k.x += (dx / d) * k.v * dt; k.y += (dy / d) * k.v * dt; }
    if (d < run.chassis.radius + 3) { run.salvage += k.n; run.m.earned += k.n; k.got = true; run.events.push({ type: "pickup" }); }
  }
  run.pickups = run.pickups.filter((k) => !k.got);
}

export const CLEAR_TIME = 1.4;
function clearWave(run) {
  run.clearing = CLEAR_TIME;
  // the survivors power down where they stand and pop in a ripple outward from the mech,
  // at most MAX_POPS explosions (a crowded last wave would otherwise detonate all at once)
  const p = run.player, order = run.enemies.slice().sort((a, b) => Math.hypot(a.x - p.x, a.y - p.y) - Math.hypot(b.x - p.x, b.y - p.y));
  const MAX_POPS = 45;
  order.forEach((e, i) => { e.doomAt = (i / Math.max(1, order.length)) * (CLEAR_TIME - 0.45); e.bigPop = i % Math.max(1, Math.ceil(order.length / MAX_POPS)) === 0; });
  if (run.enemies.length) run.events.push({ type: "boom", r: 10 });
  for (const k of ["bolts", "shots", "marks", "shells", "missiles", "lobs"]) run[k].length = 0;
  run.shake = Math.max(run.shake, 4);
  run.events.push({ type: "waveClear" });
}

function endWave(run) {
  for (const b of run.city.buildings) if (b.hiveBank) {   // a hive that outlived the timer: the block survives, as damaged as the hive was
    b.hp = Math.max(1, b.maxHp * (b.hiveFrac ?? 1));
    b.hiveBank = b.hiveFrac = b.hiveNodes = undefined;
  }
  const leftover = run.pickups.reduce((t, k) => t + k.n, 0) + SHOP.waveBonus(run.wave);
  run.salvage += leftover; run.m.earned += leftover;
  for (const k of ["enemies", "bolts", "shots", "pickups", "marks"]) run[k].length = 0;
  run.clearing = 0;
  if (run.endless) run.curfew = pastCurfew(run.wave);   // waves held past curfew
  if (run.wave === WAVES.length - 1 && !run.endless) { run.phase = "won"; return; }
  run.shop.rerolls = 0;
  rollOffers(run);
  if (run.pending > 0) { run.phase = "levelup"; run.perkRerolls = 0; rollPerks(run); }
  else run.phase = "hangar";
}

/** After the wave-5 boss: stay out past curfew instead of extracting. The run carries on (endless). */
export function stayOut(run) {
  if (run.phase !== "won" || run.endless) return;
  run.endless = true; run.curfew = 0;
  run.shop.rerolls = 0;
  rollOffers(run);
  if (run.pending > 0) { run.phase = "levelup"; run.perkRerolls = 0; rollPerks(run); }
  else run.phase = "hangar";
}

export function nextWave(run) {
  if (run.phase !== "hangar" || (run.wave >= WAVES.length - 1 && !run.endless)) return;   // a second deploy (double tap, bot timer) is a no-op
  run.wave++;
  if (opensDistrict(run.wave)) enterDistrict(run);
  startWave(run);
}

/** The next district: a fresh city (the old one stays as you left it, on the bill). The build carries over. */
export function enterDistrict(run) {
  const d = districtOf(run.wave);
  run.city = generateCity((run.seed + 7919 * d) >>> 0, DISTRICTS[d].layout);
  run.field = makeField(false); run.heavyField = makeField(true);
  run.m.cityHp += run.city.buildings.reduce((t, b) => t + b.maxHp, 0);
  attachLedger(run);
  run.arriving = true;   // the page may play the drop again (main.js); sims ignore it
}

// ---------------------------------------------------------------- pilot level-ups
export function rollPerks(run) {
  const keys = Object.keys(PERKS).filter((k) => !PERK_NEEDS[k] || canMount(run.chassis, PERK_NEEDS[k])), out = [];
  while (out.length < 4) {
    const k = keys[Math.floor(run.rand() * keys.length)];
    if (out.some((o) => o.key === k)) continue;
    const rare = run.rand() < XP.rareChance(run.level);
    out.push({ key: k, rare, fx: PERKS[k][rare ? 3 : 2] });
  }
  run.perkOffers = out;
}
export const perkRerollCost = (run) => XP.rerollBase + run.perkRerolls + Math.floor(run.level / 3);
export function rerollPerks(run) {
  const c = perkRerollCost(run);
  if (run.salvage < c) return false;
  run.salvage -= c; run.m.spent += c; run.perkRerolls++;
  rollPerks(run);
  return true;
}
export function choosePerk(run, i) {
  const o = run.perkOffers[i];
  if (!o || run.phase !== "levelup") return false;
  run.perks.push({ key: o.key, rare: o.rare, fx: o.fx });
  recompute(run);
  run.pending--;
  if (run.pending > 0) rollPerks(run);
  else run.phase = "hangar";
  return true;
}

// ---------------------------------------------------------------- hangar / shop
export const weaponPrice = (key, tier, wave) => Math.round(WEAPONS[key].price * TIER_PRICE[tier] * SHOP.priceWaveMul(wave));
export const modulePrice = (key, wave) => Math.round(MODULES[key].price * SHOP.priceWaveMul(wave));
export const rerollCost = (run) => (run.stats.freeReroll && run.shop.rerolls === 0 ? 0 : SHOP.rerollBase + SHOP.rerollStep * run.shop.rerolls + run.wave);   // Warden: first reroll free

const KEYSTONE_KEYS = Object.keys(MODULES).filter((k) => MODULES[k].keystone), PLAIN_MODULES = Object.keys(MODULES).filter((k) => !MODULES[k].keystone);
/** Is this module any use to the frame? (not one for another frame, not one for a weapon family it can't mount) */
const moduleSuits = (run, k) => (!MODULES[k].chassis || MODULES[k].chassis === run.chassisKey) && (!MODULES[k].needs || canMount(run.chassis, MODULES[k].needs));
/** The run's keystone (a module key), if one has been bought: there is only ever one. */
export const keystoneOf = (run) => run.modules.find((m) => MODULES[m].keystone) || null;

export function rollOffers(run) {
  const kept = run.shop.offers.filter((o) => o.locked);
  const out = [...kept];
  const w = run.wave + 1;   // the wave about to be fought (0-based)
  let guard = 0;
  // a keystone: from the wave-3 hangar, while none is owned, at most one on offer
  if (run.wave >= SHOP.keystoneFrom && !keystoneOf(run) && !out.some((o) => MODULES[o.key]?.keystone && o.kind === "module") && out.length < SHOP.offers && run.rand() < SHOP.keystoneChance) {
    const key = pick(run.rand, KEYSTONE_KEYS.filter((k) => moduleSuits(run, k)).map((k) => [k, 1]));
    out.push({ kind: "module", key, tier: 0, price: Math.round(modulePrice(key, run.wave) * (1 - run.stats.discount)), locked: false, sold: false });
  }
  while (out.length < SHOP.offers && guard++ < 100) {
    let o;
    const own = run.chassis.lone ? run.weapons[0] : null;
    if (run.rand() < 0.5) {
      // a one-gun frame: its own gun (an upgrade, until it is tier IV) weighted up, the rest are swaps; all at the tier it owns
      const pool = (run.allowed || Object.keys(WEAPONS)).filter((k) => canMount(run.chassis, WEAPONS[k].family))
        .map((k) => [k, own && k === own.key ? (own.tier < 3 ? LONE.ownWeight : 0) : 1]).filter(([, wt]) => wt > 0);
      if (!pool.length) continue;
      const key = pick(run.rand, pool);
      const r = run.rand();
      const tier = own ? own.tier : r < Math.min(0.3, 0.07 * Math.max(0, w - 2)) ? 2 : r < Math.min(0.7, 0.14 * w) ? 1 : 0;   // capped: tier I stays on offer late, for merging
      o = { kind: "weapon", key, tier, price: Math.round(weaponPrice(key, tier, run.wave) * (1 - run.stats.discount)) };   // Warden: 10% off
    } else {
      const key = pick(run.rand, PLAIN_MODULES.filter((k) => moduleSuits(run, k)).map((k) => [k, 1]));
      if (MODULES[key].unique && run.modules.includes(key)) continue;
      if (moduleSpent(run, key)) continue;   // maxed out: another copy would do nothing
      o = { kind: "module", key, tier: 0, price: Math.round(modulePrice(key, run.wave) * (1 - run.stats.discount)) };
    }
    if (out.some((x) => x.kind === o.kind && x.key === o.key && x.tier === o.tier)) continue;
    out.push({ ...o, locked: false, sold: false });
  }
  run.shop.offers = out;
}

/** Would buying this weapon offer upgrade an owned copy (no new hardpoint, no added tonnage)
 *  instead of mounting? Only when mounting is impossible: hardpoints full or over tonnage. */
export function buyMerges(run, o) {
  if (o.kind !== "weapon") return false;
  const d = WEAPONS[o.key];
  if (fits(run, d.family) && run.load + d.weight <= capacityOf(run)) return false;
  return run.weapons.some((w) => w.key === o.key && w.tier === o.tier && w.tier < 3);
}

/** One-gun frames: would buying this weapon offer replace the gun it carries (which is traded in at its sell value)? */
export const buySwaps = (run, o) => o.kind === "weapon" && !!run.chassis.lone && run.weapons.length === 1 && run.weapons[0].key !== o.key;
/** What a buy costs in hand: the price, less the trade-in on a swap */
export const netPrice = (run, o) => o.price - (buySwaps(run, o) ? sellValue(run, 0) : 0);

/** Why an offer can't be bought, or null */
export function blocked(run, o) {
  if (o.sold) return "Sold";
  if (run.salvage < netPrice(run, o)) return "Can't afford";
  if (o.kind === "module") {
    if (MODULES[o.key].unique && run.modules.includes(o.key)) return "Installed";
    if (MODULES[o.key].keystone && keystoneOf(run)) return "Keystone set";
    if (moduleSpent(run, o.key)) return "Maxed out";
    if (run.load + MODULES[o.key].weight > capacityOf(run)) return "Over tonnage";
    return null;
  }
  if (buyMerges(run, o)) return null;
  if (buySwaps(run, o)) return run.load - WEAPONS[run.weapons[0].key].weight + WEAPONS[o.key].weight > capacityOf(run) ? "Over tonnage" : null;
  if (!fits(run, WEAPONS[o.key].family)) {
    return canMount(run.chassis, WEAPONS[o.key].family) ? "Hardpoints full" : `No ${WEAPONS[o.key].family} hardpoint`;
  }
  if (run.load + WEAPONS[o.key].weight > capacityOf(run)) return "Over tonnage";
  return null;
}

export function buy(run, i) {
  const o = run.shop.offers[i];
  if (!o || blocked(run, o)) return false;
  const net = netPrice(run, o);
  run.salvage -= net; run.m.spent += net;
  if (o.kind === "module") run.modules.push(o.key);
  else if (buySwaps(run, o)) { run.weapons.length = 0; addWeapon(run, o.key, o.tier); }
  else if (!buyMerges(run, o)) addWeapon(run, o.key, o.tier);
  else run.weapons.find((w) => w.key === o.key && w.tier === o.tier).tier++;
  o.sold = true; o.locked = false;
  recompute(run);
  return true;
}

export function reroll(run) {
  const c = rerollCost(run);
  if (run.salvage < c) return false;
  run.salvage -= c; run.m.spent += c; run.shop.rerolls++;
  run.shop.offers = run.shop.offers.filter((o) => o.locked && !o.sold);
  rollOffers(run);
  return true;
}

export const combinable = (run, i) => {
  const w = run.weapons[i];
  return w.tier < 3 && run.weapons.some((o, j) => j !== i && o.key === w.key && o.tier === w.tier);
};

export function combine(run, i) {
  if (!combinable(run, i)) return false;
  const w = run.weapons[i];
  const j = run.weapons.findIndex((o, j) => j !== i && o.key === w.key && o.tier === w.tier);
  w.tier++;
  run.weapons.splice(j, 1);
  recompute(run);
  return true;
}

export const sellValue = (run, i) => Math.floor(weaponPrice(run.weapons[i].key, run.weapons[i].tier, run.wave) * SHOP.sellFrac);

export function sell(run, i) {
  if (run.weapons.length <= 1) return false;
  run.salvage += sellValue(run, i);
  run.weapons.splice(i, 1);
  recompute(run);
  return true;
}
