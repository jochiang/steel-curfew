// All tuning lives here. Units: world pixels, seconds, hit points.

import { TILE, COLS, ROWS } from "./city.js";
export const ARENA = { w: COLS * TILE, h: ROWS * TILE };   // the city grid

// How much each weapon family hurts buildings, relative to its damage to enemies
export const BUILDING_DMG = { ballistic: 1, energy: 1.3, melee: 1.6, burst: 1 };

// Hardpoint types: E energy, B ballistic, M melee, U universal (takes anything).
export const HARDPOINT = { E: "energy", B: "ballistic", M: "melee", U: "universal" };

// mounts: where each hardpoint's weapon sits, [dx, dy] from the mech's centre, in hardpoint order
// (hands first, then shoulders, then back).
export const CHASSIS = {
  kestrel: {
    name: "Kestrel", cls: "Light", blurb: "Fast and fragile. Lives by staying out of reach.",
    hp: 55, armor: 0, speed: 100, capacity: 50, radius: 7,   // 2026-09-29 balance: was 45 HP, 4 hardpoints, 40 t, 25% glance (weakest frame in every test)
    hardpoints: ["E", "E", "B", "U", "U"], stomp: 0.3, fx: { dodge: 0.3, pickup: 18, bonusSalvage: 0.2 }, quirk: "30% of hits glance off. Scavenger: wide pickup, kills may drop extra salvage",
    mounts: [[-5, -1], [5, -1], [-6, -7], [6, -7], [0, -10]],   // hands, then shoulder pods, then the back
  },
  warden: {
    name: "Warden", cls: "Medium", blurb: "The all-rounder. Balanced armour, speed and loadout.",
    hp: 70, armor: 1, speed: 80, capacity: 60, radius: 8,   // 2026-09-29 balance: was 60 HP, 0 armor (all the guns, none of the toughness)
    hardpoints: ["B", "B", "E", "M", "U", "U"], stomp: 0.5, fx: { discount: 0.1, freeReroll: 1 }, quirk: "Quartermaster: 10% off in the shop, first reroll free",
    mounts: [[-8, -2], [8, -2], [-7, -11], [7, -11], [-3, -14], [3, -14]],   // hands, shoulders, back
  },
  bulwark: {
    name: "Bulwark", cls: "Heavy", blurb: "Slow, armoured, and it doesn't walk around buildings.",
    hp: 90, armor: 3, speed: 62, capacity: 85, radius: 10,
    hardpoints: ["M", "M", "B", "B", "U"], stomp: 1, fx: { ram: 1 }, quirk: "Walks through buildings and rams enemies",
    mounts: [[-9, -1], [9, -1], [-8, -10], [8, -10], [0, -13]],
  },
  tempest: {
    name: "Tempest", cls: "Assault", blurb: "An energy platform built around its capacitor.",
    hp: 70, armor: 1, speed: 72, capacity: 75, radius: 9,
    hardpoints: ["E", "E", "E", "B", "U"], stomp: 0.5, fx: { fillMul: -0.3, ventMul: -0.3, volleyBounty: 0.25 }, quirk: "Capacitor charges and vents 30% faster. Volley bounty: multi-kills may drop extra salvage",
    mounts: [[-8, -2], [8, -2], [-7, -9], [7, -9], [0, -14]],
  },
  // One gun (user 2026-12-24: "a mech that only has one ballistic slot, but its power up is increased attack
  // speed and reduced reload times"). lone: the shop only rolls ballistic guns (its own, at the tier it owns,
  // weighted LONE.ownWeight), and buying a different gun swaps it in with the old one traded in.
  vulcan: {
    name: "Vulcan", cls: "Gunner", blurb: "One gun, and the whole frame is built to feed it.",
    hp: 75, armor: 1, speed: 84, capacity: 60, radius: 8, lone: true,
    hardpoints: ["B"], stomp: 0.5, fx: { fireMul: -0.5, reloadMul: -0.5 }, quirk: "One ballistic hardpoint. Fires twice as fast and reloads in half the time",
    mounts: [[8, -3]],
  },
};
export const LONE = { ownWeight: 3 };   // shop weight of the gun it carries, against 1 for each other ballistic gun
export const KEYSTONE = {
  ricochet: { dmg: 1.5, seek: 90, life: 0.3 },
  chain: { radius: 24, hpFrac: 0.35, delay: 0.1, burn: 2, burnFrac: 0.2 },
  static: { frac: 0.6, jump: 50 },
  twin: { gap: 0.3, wait: 1.5, vent: 2 },
  afterburn: { every: 9, radius: 11, dur: 2.5, dps: 5 },
  wrecking: { building: 3, base: 25, perTile: 6, margin: 14 },
};
export const RAM = { building: 90, enemy: 10, knock: 140, every: 0.45 };   // Bulwark: dps to buildings; hit per enemy contact
// Every frame hurts what it walks into (user: "shouldn't a giant mech presumably be doing some amount of damage
// via ramming?"): RAM.enemy x the chassis's stomp (Bulwark 1 = the full ram), half when standing still.

// speed multiplier from load: empty frame 1.15x, at capacity 0.75x
export const loadSpeed = (load, cap) => 1.15 - 0.4 * Math.min(1, load / cap);

// Damage taken after armor (Brotato-style diminishing returns)
export const armorMul = (armor) => (armor >= 0 ? 1 / (1 + armor / 15) : 1 - armor / 15);

export const TIER_DMG = [1, 1.6, 2.4, 3.5];
export const TIER_PRICE = [1, 2, 3.5, 6];
export const TIER_NAMES = ["I", "II", "III", "IV"];

// Energy (heat) weapons share one mech-wide capacitor. When it's full they all discharge
// together (an alpha strike), then the mech vents.
export const HEAT = {
  baseFill: 3.0,       // seconds to charge with one energy weapon
  perExtraFill: 0.6,   // + seconds per additional energy weapon
  baseVent: 0.5,       // vent seconds = baseVent + ventPerHeat * total heat
  ventPerHeat: 0.015,
};

// How the capacitor picks its moment and its target. Heavies (mass >= 3) count as 3 enemies.
export const TARGETING = {
  crowd:   { name: "Crowd",   desc: "Holds the charge until a shot hits 3+ enemies (a heavy counts as 3)" },
  heavies: { name: "Heavies", desc: "Saves the shot for the toughest enemy in range; otherwise acts like Crowd" },
  nearest: { name: "Nearest", desc: "Fires at the closest enemy the moment the charge is full" },
};
export const CROWD_NEED = 3;     // threat needed before a Crowd/Heavies shot fires
export const HOLD_GIVEUP = 2.5;  // seconds at full charge before it settles for any target

export const WEAPONS = {
  autocannon: {
    name: "Autocannon", barrel: 8, family: "ballistic", weight: 6, price: 18,
    desc: "Steady stream of shells. Reloads every 10 rounds.",
    dmg: 5, range: 130, interval: 0.14, mag: 10, reload: 1.6, speed: 320, spread: 0.06, pellets: 1,
  },
  flak: {
    name: "Flak Cannon", barrel: 6, family: "ballistic", weight: 8, price: 22,
    desc: "Short-range spread of 5 pellets. 4-shell magazine.",
    dmg: 4, range: 85, interval: 0.5, mag: 4, reload: 1.8, speed: 280, spread: 0.35, pellets: 5,
  },
  rotary: {
    name: "Rotary Cannon", barrel: 10, family: "ballistic", weight: 9, price: 26,
    desc: "Spins up the longer it fires, from a slow thump to a buzzsaw. Hold full tilt too long and it overheats.",
    dmg: 2.5, range: 125, interval: 0.3, speed: 340, spread: 0.09, pellets: 1,
    rotary: { fast: 0.045, spinUp: 1.8, spinDown: 1.2, heatTime: 4.5, coolTime: 2.5, overheat: 2.4 },
  },
  napalm: {
    name: "Napalm Launcher", barrel: 7, family: "ballistic", weight: 7, price: 24,
    desc: "Lobs canisters into the thickest crowd. Each bursts into a pool of fire that burns whatever stands in it.",
    dmg: 5, range: 150, interval: 0.9, mag: 2, reload: 2.6,
    napalm: { flight: 0.75, radius: 22, dur: 3.5, burn: 0.9, buildingBurn: 3 },   // pool burn dps = weapon dmg x burn
  },
  lance: {
    name: "Particle Lance", barrel: 10, family: "energy", weight: 8, price: 28, heat: 50,
    desc: "Discharges a piercing beam through the densest line of enemies.",
    dmg: 55, range: 180, width: 7, kind: "beam",
  },
  nova: {
    name: "Pulse Emitter", barrel: 5, family: "energy", weight: 5, price: 22, heat: 35,
    desc: "Discharges a shockwave around the mech that hurls enemies back.",
    dmg: 30, range: 58, kind: "nova", knock: 160,
  },
  missiles: {
    name: "Missile Pod", barrel: 5, family: "ballistic", weight: 7, price: 26,
    desc: "Salvos of 3 homing missiles that arc over cover and burst on impact.",
    dmg: 9, range: 170, interval: 0.16, mag: 3, reload: 2.2, missile: { speed: 150, aoe: 16 },
  },
  arc: {
    name: "Arc Caster", barrel: 7, family: "energy", weight: 7, price: 26, heat: 45,
    desc: "Discharges lightning that leaps enemy to enemy, and through lamp posts when nothing is in reach. Stuns.",
    dmg: 26, range: 120, kind: "arc", chains: 6, jump: 55, falloff: 0.85, stun: 0.5,
  },
  rail: {
    name: "Railgun", barrel: 11, family: "energy", weight: 9, price: 32, heat: 70,
    desc: "Discharges a hypersonic slug that punches through everything, buildings included, across the map.",
    dmg: 110, range: 340, width: 3, kind: "rail",
  },
  fist: {
    name: "Hydraulic Fist", barrel: 6, family: "melee", weight: 7, price: 16,
    desc: "Slow, heavy punches with big knockback.",
    dmg: 18, reach: 20, arc: 1.1, cooldown: 0.55, knock: 110,
  },
  chainblade: {
    name: "Chainblade", barrel: 12, family: "melee", weight: 5, price: 20,
    desc: "Fast sweeping cuts that hit everything in the arc.",
    dmg: 6, reach: 22, arc: 1.9, cooldown: 0.2, knock: 25,
  },
  pyre: {
    name: "Pyre Projector", barrel: 7, family: "melee", weight: 6, price: 22,
    desc: "Sprays fire in a cone. Enemies burn; buildings catch fire and burn down.",
    dmg: 2.5, reach: 34, arc: 0.8, cooldown: 0.1, knock: 4, burn: { dps: 5, dur: 2.5 }, buildingBurn: 5,
  },
};

// Stat keys: maxHp, armor, regen, speedMul, dmgBallistic, dmgEnergy, dmgMelee, rangeMul,
// reloadSpd, fillSpd, ventSpd (speed bonuses: time = base / (1 + bonus), so every copy is worth the same and
// nothing needs a cap; reloadMul/fillMul/ventMul are direct time cuts, used by frames and old saves), pickup, ventSpeed, ventBurst, isolatedLoops, dodge, ram
// needs: a module that does nothing without a weapon of that family is never offered to a frame that can't mount one.
// chassis: only that frame is offered it.
export const MODULES = {
  plating:  { name: "Armor Plating",      weight: 8, price: 20, fx: { armor: 3, maxHp: 5 },       desc: "+3 armor, +5 max HP" },
  frame:    { name: "Reinforced Frame",   weight: 6, price: 18, fx: { maxHp: 20 },                desc: "+20 max HP" },
  actuator: { name: "Actuator Upgrade",   weight: 2, price: 16, fx: { speedMul: 0.1 },            desc: "+10% speed" },
  nanites:  { name: "Repair Nanites",     weight: 1, price: 22, fx: { regen: 0.6 },               desc: "+0.6 HP/s regeneration" },
  sinks:    { name: "Heat Sinks",         weight: 4, price: 18, needs: "energy", fx: { ventSpd: 0.3 },             desc: "Vents 30% faster" },
  reactor:  { name: "Reactor Core",       weight: 5, price: 24, needs: "energy", fx: { fillSpd: 0.25 },            desc: "Capacitor charges 25% faster" },
  feed:     { name: "Ammo Feed",          weight: 3, price: 16, fx: { reloadSpd: 0.2 },           desc: "Reloads 20% faster" },
  servos:   { name: "Servo Motors",       weight: 3, price: 18, needs: "melee", fx: { dmgMelee: 0.2 },            desc: "+20% melee damage" },
  lens:     { name: "Capacitor Lens",     weight: 2, price: 18, needs: "energy", fx: { dmgEnergy: 0.2 },           desc: "+20% energy damage" },
  barrels:  { name: "Calibrated Barrels", weight: 2, price: 18, fx: { dmgBallistic: 0.2 },        desc: "+20% ballistic damage" },
  magnet:   { name: "Salvage Magnet",     weight: 1, price: 10, fx: { pickup: 25 },               desc: "+25 salvage pickup range" },
  targeting:{ name: "Targeting Computer", weight: 2, price: 20, fx: { rangeMul: 0.15 },           desc: "+15% weapon range" },
  // fire rate, for every frame since 2026-12-25 (user: "Add it to everyone"); no cap, but a gun fires at most 4 rounds a step
  cyclic:   { name: "Cyclic Booster",     weight: 2, price: 20, needs: "ballistic", fx: { fireSpd: 0.05 }, desc: "Ballistic weapons fire 5% faster" },   // was 15% (user 2026-12-25: "needs a nerf - maybe 5%")
  // vent twists
  overdrive:{ name: "Overdrive Actuators",weight: 3, price: 22, needs: "energy", fx: { ventSpeed: 0.4 },           desc: "+40% speed while venting" },
  heatdump: { name: "Heat Dump",          weight: 4, price: 26, needs: "energy", fx: { ventBurst: 25 },            desc: "Venting scalds everything nearby (25 dmg)" },
  loops:    { name: "Isolated Coolant Loops", weight: 10, price: 35, needs: "energy", fx: { isolatedLoops: 1 },   desc: "Ballistic and melee weapons stay online while venting", unique: true },
  // family procs (user: "an item that causes a chance for energy damaged enemies to catch fire or spontaneously arc ...
  // incendiary ballistic ammo or armor piercing"): they keep a build clearing between volleys; duplicates stack to a cap
  plasma:   { name: "Plasma Bleed",       weight: 3, price: 22, needs: "energy", fx: { energyIgnite: 0.25 },     desc: "Energy hits: 25% chance to set the target on fire" },
  coils:    { name: "Arc Coils",          weight: 3, price: 24, needs: "energy", fx: { energyArc: 0.2 },         desc: "Energy hits: 20% chance to arc to a nearby enemy for half damage" },
  incend:   { name: "Incendiary Rounds",  weight: 2, price: 20, fx: { ballisticIgnite: 0.15 }, desc: "Ballistic hits: 15% chance to set the target on fire" },
  apRounds: { name: "AP Rounds",          weight: 2, price: 20, fx: { pierce: 0.25 },           desc: "Rounds: 25% chance to punch through a target and keep going" },
  // Keystones (user 2026-11-13: "it's a store item, it gets highlighted, and you might see all of them but as soon as you
  // buy one you're locked in"): one per run, no tonnage, each changes how a build plays instead of adding a percentage.
  ricochet: { name: "Ricochet",        keystone: true, weight: 0, price: 55, fx: { ricochet: 1 },      desc: "Rounds bounce off buildings toward a nearby enemy and hit 50% harder" },
  chain:    { name: "Chain Reaction",  keystone: true, weight: 0, price: 55, fx: { chainReaction: 1 }, desc: "Enemies that die while burning explode and set fire to everything around them" },
  static:   { name: "Static Field",    keystone: true, needs: "melee", weight: 0, price: 55, fx: { staticField: 1 },   desc: "Every melee hit arcs to a nearby enemy for 60% damage" },
  twin:     { name: "Twin Capacitor",  keystone: true, needs: "energy", weight: 0, price: 55, fx: { twinCap: 1 },       desc: "The capacitor fires two volleys back to back, then vents for twice as long" },
  afterburn:{ name: "Afterburn",       keystone: true, needs: "energy", weight: 0, price: 55, fx: { afterburn: 1 },     desc: "While venting, the mech leaves a trail of fire" },
  wrecking: { name: "Wrecking Crew",   keystone: true, weight: 0, price: 55, fx: { wrecking: 1 },      desc: "Triple damage to buildings, and a collapsing building crushes the enemies around it" },
  glass:    { name: "Glass Reactor",   keystone: true, weight: 0, price: 55, fx: { dmgAll: 0.6, hpMul: -0.5 }, desc: "+60% damage from everything. Max HP halved" },
};

export const ENEMIES = {
  drone:   { name: "Scrap Drone", hp: 10, speed: 40, dmg: 6,  r: 5,  salvage: 1, color: "#c8604a" },
  skitter: { name: "Skitter",     hp: 6,  speed: 72, dmg: 4,  r: 4,  salvage: 1, color: "#d9a441" },
  brute:   { name: "Brute",       hp: 60, speed: 28, dmg: 12, r: 9,  salvage: 5, color: "#8a4f7d", mass: 3, crush: 45 },
  spitter: { name: "Spitter",     hp: 16, speed: 34, dmg: 5,  r: 5,  salvage: 2, color: "#5aa36b",
             keepAway: 95, shootEvery: 2.2, boltSpeed: 90, boltDmg: 6 },
  mortar:  { name: "Mortar",      hp: 30, speed: 26, dmg: 6,  r: 6,  salvage: 3, color: "#a8927e", maxAlive: 3,
             keepAway: 150, lobEvery: 4.2, shell: { flight: 1.3, radius: 18, dmg: 10, building: 30 } },
  sapper:  { name: "Sapper",      hp: 12, speed: 58, dmg: 0,  r: 5,  salvage: 2, color: "#e8c547",
             blast: { radius: 22, dmg: 13, enemyDmg: 30, building: 120, fuse: 0.35 } },
  wasp:    { name: "Wasp",        hp: 8,  speed: 66, dmg: 5,  r: 4,  salvage: 1, color: "#6fbfb0", flying: true },
  // Later districts bring new threats rather than tougher copies (user, 2026-11-10: "tanky identical enemies feel bad ...
  // it typically will feel better if you're encountering new types or higher density or different attack patterns").
  // Midtown: Charger (paints a lane, dashes down it, then stalls: step aside and punish it) and Shield Drone (a plate
  // that turns slowly toward you and stops rounds and beams from the front: get around it, or use blast, fire, melee).
  charger: { name: "Charger",     hp: 30, speed: 32, dmg: 7,  r: 7,  salvage: 3, color: "#c4bea0", mass: 2,
             charge: { every: 4.2, first: 0.25, range: 140, warn: 0.7, speed: 250, len: 150, width: 14, dmg: 15, recover: 0.9 } },
  shield:  { name: "Shield Drone", hp: 24, speed: 34, dmg: 8, r: 5,  salvage: 3, color: "#7a8aa0",
             shield: { arc: 1.0, block: 0.85, turn: 1.3 } },
  // The Spire: Marksman (hangs back, an aiming line follows you and then locks: break the line or get behind a building)
  // and Firebomber (a flyer that can't turn tightly; it drops fire on its way over, taking ground away)
  sniper:  { name: "Marksman",    hp: 16, speed: 30, dmg: 4,  r: 5,  salvage: 3, color: "#6a7fbf", maxAlive: 3,
             keepAway: 160, snipe: { every: 4.5, warn: 1.1, lock: 0.4, track: 0.35, range: 280, width: 4, dmg: 15 } },
  bomber:  { name: "Firebomber",  hp: 14, speed: 62, dmg: 0,  r: 6,  salvage: 3, color: "#857d88", flying: true, alt: 16, maxAlive: 4,
             bomb: { every: 2.6, near: 70, turn: 2.0, lead: 30, shell: { flight: 0.55, radius: 13, dmg: 4, building: 0, pool: { radius: 15, dur: 4, dps: 7, enemyDps: 6 } } } },
  siege:   { name: "Siege Walker", hp: 590, speed: 22, dmg: 20, r: 14, salvage: 45, color: "#a8927e", mass: 20, crush: 200, boss: true,
             keepAway: 90, barrageEvery: 5, barrage: 5, deployEvery: 8, deploy: 3, shell: { flight: 1.5, radius: 24, dmg: 16, building: 60 } },
  gunship: { name: "Gunship",     hp: 440, speed: 82, dmg: 0, r: 14, salvage: 45, color: "#5a6878", mass: 20, boss: true, flying: true, alt: 20,
             gunship: { every: 6, runSpeed: 150, fireEvery: 0.1, boltSpeed: 120, boltDmg: 5, rearmEvery: 2, rearm: 3.2, lowAlt: 7 },
             barrageEvery: 6, barrage: 4, shell: { flight: 1.0, radius: 18, dmg: 12, building: 45 } },
  // Hive Block: a building becomes the nest. The boss is anchored inside it (its r is set from the building at
  // spawn); damage to the building is passed on at `routed`, direct hits count in full. Swarms pour from its edges.
  hive:    { name: "Hive Block",  hp: 560, speed: 0, dmg: 0, r: 10, salvage: 50, color: "#b04aa0", mass: 999, boss: true,
             hive: { every: 3, n: 3, cap: 22, enraged: 0.5, routed: 0.5, pool: [["drone", 3], ["skitter", 3], ["wasp", 2], ["spitter", 1]] } },
  crusher: { name: "Crusher",     hp: 460, speed: 30, dmg: 20, r: 16, salvage: 40, color: "#b23a3a", mass: 20, crush: 260,
             burstEvery: 4, burstCount: 10, boltSpeed: 80, boltDmg: 8, boss: true,
             beam: { every: 7.5, warn: 1.15, len: 240, width: 22, dmg: 30, building: 350, enemy: 40 } },   // furnace beam down a telegraphed lane
};

// A run is three districts of five waves. Each district is a fresh city with its own day-to-night arc and a boss
// in the dark; the mech and its build carry over (user, 2026-11-10: "we need a longer game" -> three districts,
// about 15 minutes). District 1 is the original five waves, unchanged.
export const DISTRICT_WAVES = 5;
// Each district is its own kind of city (city.js LAYOUTS). User 2026-11-14: "Let's make midtown the first district".
export const DISTRICTS = [{ name: "Midtown", layout: "midtown" }, { name: "Harbor Row", layout: "harbor" }, { name: "The Spire", layout: "spire" }];
export const TERRAIN = { poolSpeed: 0.6 };   // wading through the reflecting pool: the mech and every ground enemy ("water being bad for everyone")
// Wave table. pool: [type, weight]
const BASE = [
  { duration: 20, interval: 1.5, group: 3, pool: [["drone", 1]] },
  { duration: 25, interval: 1.35, group: 4, pool: [["drone", 3], ["skitter", 1], ["wasp", 1]] },
  { duration: 30, interval: 1.7, group: 4, pool: [["drone", 6], ["skitter", 2], ["brute", 1], ["sapper", 1]] },
  { duration: 35, interval: 1.4, group: 4, pool: [["drone", 5], ["skitter", 2], ["brute", 1], ["spitter", 1], ["mortar", 1], ["wasp", 1]] },
  { duration: 45, interval: 1.5, group: 4, pool: [["drone", 4], ["skitter", 2], ["brute", 1], ["spitter", 1], ["mortar", 1], ["sapper", 1], ["wasp", 1]], boss: ["crusher", "siege", "gunship", "hive"] },
];
// Later districts: the full roster is out from the first wave (pools run two waves ahead), waves last a little
// longer and spawn faster (density), and each district brings its own new types (`adds`: [type, weight, from which
// wave of the district]). `ease` thins the first waves of a district: a breather after the boss. The last wave of
// the run has two bosses, each at `finaleHp` of a boss's health.
export const LATER = { duration: 5, spawns: 0.35, ease: [1.2, 0.92, 0.83, 0.83, 0.83], finaleHp: 1,
  adds: [[], [["charger", 1.5, 0], ["shield", 1.5, 1]], [["sniper", 1.2, 0], ["bomber", 1.2, 1], ["charger", 1, 0], ["shield", 1, 0]]] };
export const WAVES = DISTRICTS.flatMap((_, d) => BASE.map((b, i) => (d === 0 ? b : {
  ...b, duration: b.duration + LATER.duration * d,
  interval: +((b.interval * LATER.ease[i]) / (1 + LATER.spawns * d)).toFixed(2),
  pool: [...BASE[Math.min(BASE.length - 1, i + 2)].pool, ...LATER.adds[d].filter((a) => i >= a[2]).map(([k, w]) => [k, w])],
  ...(b.boss && d === DISTRICTS.length - 1 ? { bossCount: 2, bossHp: LATER.finaleHp } : {}),
})));
export const districtOf = (w) => Math.min(DISTRICTS.length - 1, Math.floor(w / DISTRICT_WAVES));   // w is 0-based
/** Does wave w open a new district (a fresh city)? Never past curfew: the last district is where you stay out. */
export const opensDistrict = (w) => w > 0 && w < WAVES.length && w % DISTRICT_WAVES === 0;
// Past curfew (endless, optional after the last boss): each wave past the table is the last one,
// with enemy HP x1.2 and spawns x1.1 compounding, and a boss every 3rd wave (both bosses from +9).
// The trash thins out as it goes (user 2026-12-25: "dialing up the hard creep types - there's still entirely too many
// trash mobs late"): each wave the `trash` types' weights drop by `trashFade`, and a spawn over its type's alive cap
// becomes one of `overflow` instead of a Scrap Drone (at these spawn rates the caps are always full).
export const CURFEW = { hp: 1.2, spawns: 1.1, bossEvery: 3, twoBossesFrom: 9, bossHp: 0.7,
  trash: ["drone", "skitter", "wasp"], trashFade: 0.93, overflow: ["brute", "charger", "shield"] };
export const pastCurfew = (w) => Math.max(0, w - WAVES.length + 1);   // 0 during the normal waves, then 1, 2, ...
export function waveDef(w) {
  const k = pastCurfew(w);
  if (!k) return WAVES[w];
  const last = WAVES[WAVES.length - 1], bossWave = k % CURFEW.bossEvery === 0;
  return {
    ...last, interval: last.interval / CURFEW.spawns ** k,
    pool: last.pool.map(([t, wt]) => [t, CURFEW.trash.includes(t) ? wt * CURFEW.trashFade ** k : wt]),
    boss: bossWave ? last.boss : null,   // a different one from the last boss (see the spawn in game.js)
    bossCount: bossWave && k >= CURFEW.twoBossesFrom ? 2 : 1, bossHp: CURFEW.bossHp,
  };
}
export const waveHpMul = (w) => (pastCurfew(w) ? (1 + 0.25 * (WAVES.length - 1)) * CURFEW.hp ** pastCurfew(w) : 1 + 0.25 * w);   // w is 0-based
// Elites: tougher, gold-outlined versions of ordinary enemies (not bosses), from wave 2
export const ELITE = { chance: (w) => (w >= 1 ? Math.min(0.25, 0.02 + 0.012 * w) : 0), hp: 3, dmg: 1.5, salvage: 4, speed: 0.9 };
// spawn groups grow through a wave: +1 enemy per GROUP_GROW seconds, at most GROUP_GROW_MAX
export const GROUP_GROW = 15, GROUP_GROW_MAX = 2;
// enemy damage climbs fast in district 1 (0.15 a wave), then slower: hull grows more slowly than guns do
export const waveDmgMul = (w) => 1 + 0.15 * Math.min(w, 4) + 0.1 * Math.max(0, w - 4);

export const SHOP = {
  offers: 4,
  keystoneFrom: 2,      // keystones can be offered from the hangar after wave 3 (0-based waves cleared - 1)
  keystoneChance: 0.3,  // per shop roll, while none is owned; at most one on offer

  rerollBase: 3,
  rerollStep: 2,
  priceWaveMul: (w) => 1 + 0.12 * w,          // w = waves cleared - 1
  sellFrac: 0.5,
  waveBonus: (w) => 10 + 5 * w,
};

// Pilot level-ups: kills give XP; each level is one pick of four at the end of the wave.
export const XP = { next: (level) => 10 + 6 * level, rareChance: (level) => Math.min(0.45, 0.12 + 0.03 * level), rerollBase: 2 };
// [name, desc, fx common, fx rare]
export const PERKS = {
  hull:     ["Reinforced Hull", "max HP",             { maxHp: 10 },         { maxHp: 22 }],
  plating:  ["Composite Plating", "armor",            { armor: 1 },          { armor: 2 }],
  servos:   ["Servo Tuning", "speed",                 { speedMul: 0.05 },    { speedMul: 0.1 }],
  repair:   ["Field Repairs", "HP/s repair",          { regen: 0.3 },        { regen: 0.7 }],
  gunnery:  ["Gunnery", "ballistic damage",           { dmgBallistic: 0.08 }, { dmgBallistic: 0.16 }],
  focusing: ["Focusing", "energy damage",             { dmgEnergy: 0.08 },   { dmgEnergy: 0.16 }],
  brawler:  ["Brawler", "melee damage",               { dmgMelee: 0.08 },    { dmgMelee: 0.16 }],
  optics:   ["Optics", "weapon range",                { rangeMul: 0.06 },    { rangeMul: 0.12 }],
  loader:   ["Autoloader", "reload speed",            { reloadSpd: 0.08 },   { reloadSpd: 0.16 }],
  charge:   ["Charge Discipline", "capacitor charge", { fillSpd: 0.08 },     { fillSpd: 0.16 }],
  coolant:  ["Coolant Routing", "vent speed",         { ventSpd: 0.1 },      { ventSpd: 0.2 }],
  magnet:   ["Scavenger", "salvage pickup range",     { pickup: 10 },        { pickup: 22 }],
  reflexes: ["Reflexes", "glance chance",             { dodge: 0.04 },       { dodge: 0.08 }],
  frame:    ["Frame Bracing", "tonnage capacity",     { capacity: 5 },       { capacity: 10 }],
};

// perks that do nothing without a weapon of that family (never offered to a frame that can't mount one)
export const PERK_NEEDS = { focusing: "energy", brawler: "melee", charge: "energy", coolant: "energy" };

export const PLAYER_IFRAMES = 0.4;
export const PICKUP_RADIUS = 30;
export const MAX_ENEMIES = 260;
// Flyers are drawn this far above their ground position, and rounds aimed at them climb to it
export const FLY_ALT = 9;
