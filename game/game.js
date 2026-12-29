// Granite Glaze — a complete top-down curling match against the CPU.
//
// The sheet remembers. Every sweep polishes a persistent glaze lane into
// the pebbled ice: later stones crossing that lane keep their speed and
// hold a straighter line, while stones on fresh pebble bite, slow and
// curl hard. Sweeping is therefore not only a rescue for the stone in
// flight — it is road-building for the stones still to come, and the CPU
// will happily ride the glossy road you built (it plans draws along the
// glossiest line it can find). Glaze fades between ends but never fully
// vanishes, so the lanes of end one still whisper in end four. Ice
// temperature drifts a little each end, making the sheet keener or
// heavier; the readout in the panel tells you which.
//
// Match: 4 ends, 6 stones per team per end, alternating deliveries.
// The team without the hammer throws first; the scoring team gives the
// hammer up, a blank end keeps it where it is. Stones stopping short of
// the far hog line untouched are removed, and guards in the free-guard
// zone cannot be taken out by the first four stones of an end.
//
// Controls: mouse (or touch) aims, A/D or Left/Right set the curl,
// Up/Down nudge the line, hold Space or press-and-hold to charge weight
// and release to deliver. While your stone slides, hold the pointer (or
// S) to sweep ahead of it and polish glaze. Q/E cycle the called shot
// (draw / guard / takeout), 1/2/3 difficulty, P pause, M mute, H help,
// R restart. Everything is drawn and sounded in code: no assets, no
// network, static files only.

const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');
const statusEl = document.getElementById('status');
const W = 1280, H = 480;

// ---- sheet geometry (canvas pixels, top-down, hack left, house right)
const SHEET = { x: 262, y: 58, w: 992, h: 364 };
const HACK = { x: 334, y: 240 };
const HOUSE = { x: 1086, y: 240, rings: [112, 78, 44, 15] };
const HOG_X = 884;               // far hog line
const BACK_X = HOUSE.x + 132;    // back line
const STONE_R = 15;
const ENDS = 4, STONES_PER_END = 6;
const DIFFICULTY_NAMES = ['Club', 'Provincial', 'National'];

const TEAMS = [
  { id: 0, name: 'EMBER', who: 'You', handle: '#c93a2e', dark: '#7e1f16', light: '#f08a6d' },
  { id: 1, name: 'SLATE', who: 'CPU', handle: '#2e5fa3', dark: '#173a68', light: '#7fb0e8' },
];

// ---- match state
let stones = [];          // {x,y,vx,vy,team,spin,moving,trail:[]}
let glaze = new Map();    // "cx,cy" -> 0..1 polished strength, persists
let brushTrail = [];      // recent brush head positions {x,y,a}
let particles = [];
let phase = 'aim';        // aim | charge | slide | endScore | matchOver | help
let phaseBeforeHelp = 'aim';
let endNumber = 1;
let score = [0, 0];
let endScores = [];       // per finished end [ember, slate]
let hammer = 1;           // CPU holds hammer in end 1, so you throw first
let thrown = [0, 0];      // stones delivered this end per team
let turnTeam = 0;
let aimAngle = 0, spin = 1, power = 0, chargeDir = 1;
let calledShot = 'draw';  // draw | guard | takeout
let difficulty = 2;
let iceTemp = -4.6;       // drifts each end; colder = keener/faster
let banner = '', bannerSub = '', bannerUntil = 0;
let commentary = 'End 1. Slate holds the hammer — you throw first.';
let cpuTimer = 0, settleTimer = 0, sweepHeat = 0;
let paused = false, muted = false, frozen = false;
let pointer = { x: HOUSE.x, y: HOUSE.y, down: false };
let keys = new Set();
let time = 0, lastTs = 0;
let deliveryAnim = 0;     // stone sliding out of the hack before release
let guardSnapshot = null; // free-guard-zone protection bookkeeping

function announce(text) { statusEl.textContent = text; }
function say(text) { commentary = text; announce(text); }
function showBanner(text, sub = '', seconds = 2.6) {
  banner = text; bannerSub = sub; bannerUntil = time + seconds;
}
function baseDecel() { return 58 + (iceTemp + 4.6) * 2.4; } // keen vs heavy ice

// Deterministic pebble speckle so the ice texture never flickers.
const pebbles = [];
{
  let seed = 1229;
  const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  for (let i = 0; i < 2400; i++) {
    pebbles.push({ x: SHEET.x + rnd() * SHEET.w, y: SHEET.y + rnd() * SHEET.h, r: 0.6 + rnd() * 1.4, a: 0.04 + rnd() * 0.1 });
  }
}

// ---- glaze: the persistent polished lanes
const GLAZE_CELL = 14;
function glazeKey(x, y) { return Math.floor(x / GLAZE_CELL) + ',' + Math.floor(y / GLAZE_CELL); }
function glazeAt(x, y) { return glaze.get(glazeKey(x, y)) || 0; }
function polishGlaze(x, y, amount) {
  for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
    const k = Math.floor(x / GLAZE_CELL) + dx + ',' + (Math.floor(y / GLAZE_CELL) + dy);
    const fall = (dx === 0 && dy === 0) ? 1 : 0.32;
    glaze.set(k, Math.min(1, (glaze.get(k) || 0) + amount * fall));
  }
}
function setGlaze(x, y, strength) {
  for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
    const k = Math.floor(x / GLAZE_CELL) + dx + ',' + (Math.floor(y / GLAZE_CELL) + dy);
    const fall = (dx === 0 && dy === 0) ? 1 : 0.55;
    glaze.set(k, Math.max(glaze.get(k) || 0, strength * fall));
  }
}
function fadeGlazeBetweenEnds() {
  for (const [k, v] of glaze) {
    const nv = v * 0.42;
    if (nv < 0.05) glaze.delete(k); else glaze.set(k, nv);
  }
}
function glazeCoverage() {
  // Share of the playing corridor that carries meaningful polish.
  let strong = 0;
  for (const v of glaze.values()) if (v > 0.35) strong++;
  const corridorCells = (SHEET.w / GLAZE_CELL) * (150 / GLAZE_CELL);
  return Math.min(99, Math.round(100 * strong / corridorCells));
}

// ---- sound: small WebAudio synth, no assets
let audio = null, rumbleGain = null;
function ensureAudio() {
  if (!audio && !muted) {
    try {
      audio = new (window.AudioContext || window.webkitAudioContext)();
      const len = audio.sampleRate * 2;
      const buf = audio.createBuffer(1, len, audio.sampleRate), d = buf.getChannelData(0);
      let last = 0;
      for (let i = 0; i < len; i++) { const white = Math.random() * 2 - 1; last = (last + 0.04 * white) / 1.04; d[i] = last * 3.2; }
      const src = audio.createBufferSource(); src.buffer = buf; src.loop = true;
      const f = audio.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 320;
      rumbleGain = audio.createGain(); rumbleGain.gain.value = 0;
      src.connect(f).connect(rumbleGain).connect(audio.destination); src.start();
    } catch { audio = null; }
  }
  if (audio && audio.state === 'suspended') audio.resume();
}
function tone(freq, dur, gain, type = 'sine', slideTo = null, delay = 0) {
  if (!audio || muted) return;
  const t = audio.currentTime + delay, o = audio.createOscillator(), g = audio.createGain();
  o.type = type; o.frequency.setValueAtTime(freq, t);
  if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, t + dur);
  g.gain.setValueAtTime(gain, t);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(audio.destination); o.start(t); o.stop(t + dur);
}
function noiseBurst(dur, gain, freq) {
  if (!audio || muted) return;
  const t = audio.currentTime, len = Math.floor(audio.sampleRate * dur);
  const buf = audio.createBuffer(1, len, audio.sampleRate), d = buf.getChannelData(0);
  for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len);
  const src = audio.createBufferSource(); src.buffer = buf;
  const f = audio.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = freq; f.Q.value = 0.8;
  const g = audio.createGain(); g.gain.value = gain;
  src.connect(f).connect(g).connect(audio.destination); src.start(t);
}
const sfx = {
  deliver() { noiseBurst(0.3, 0.1, 520); tone(92, 0.28, 0.045, 'triangle', 56); },
  click(strength) { noiseBurst(0.07, Math.min(0.3, strength), 2400); tone(1350 + strength * 900, 0.06, Math.min(0.12, strength * 0.5), 'triangle'); },
  sweep() { noiseBurst(0.15, 0.04, 3400); },
  score() { tone(523, 0.16, 0.08); tone(659, 0.16, 0.08, 'sine', null, 0.11); tone(784, 0.32, 0.09, 'sine', null, 0.22); },
  blank() { tone(330, 0.25, 0.07, 'triangle', 262); },
  foul() { tone(196, 0.3, 0.08, 'square', 147); },
};

// ---- throwing
function speedForDistance(dist, onGlaze = 0) {
  const decel = baseDecel() * (1 - 0.4 * onGlaze);
  return Math.sqrt(2 * decel * Math.max(40, dist));
}
function inFreeGuardZone(s) {
  return s.x >= HOG_X && s.x < HOUSE.x - HOUSE.rings[0] && Math.abs(s.y - HOUSE.y) < HOUSE.rings[0];
}
function deliverStone(team, angle, speed, stoneSpin) {
  // Snapshot protected guards before the first four stones of the end.
  const totalThrown = thrown[0] + thrown[1];
  guardSnapshot = totalThrown < 4
    ? stones.filter(s => s.team !== team && inFreeGuardZone(s)).map(s => ({ stone: s, x: s.x, y: s.y }))
    : null;
  const stone = {
    x: HACK.x, y: HACK.y,
    vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed,
    team, spin: stoneSpin, moving: true, touched: false, trail: [],
  };
  stones.push(stone);
  thrown[team]++;
  phase = 'slide';
  sweepHeat = 0; deliveryAnim = 1;
  sfx.deliver();
  return stone;
}
function playerDeliver() {
  const speed = 235 + power * 330; // 235..565 px/s
  const stone = deliverStone(0, aimAngle, speed, spin);
  stone.justThrown = true;
  say(`Ember ${calledShot} away — ${power < 0.35 ? 'soft weight' : power < 0.7 ? 'draw weight' : 'firm weight'}. Sweep to polish the lane!`);
  power = 0;
}

// CPU shot choice: take out a counting Ember stone, guard a counting
// Slate stone, otherwise draw — preferring lines that ride the glaze.
function cpuPlan() {
  const err = [0.05, 0.028, 0.014][difficulty - 1];
  const jitter = (amt) => (Math.random() * 2 - 1) * amt;
  let target, kind;
  const inHouse = (team) => stones.filter(s => s.team === team && distToHouse(s) < HOUSE.rings[0] + STONE_R)
    .sort((a, b) => distToHouse(a) - distToHouse(b))[0];
  const emberBest = inHouse(0), slateBest = inHouse(1);
  const totalThrown = thrown[0] + thrown[1];
  const protectedTarget = emberBest && totalThrown < 4 && inFreeGuardZone(emberBest);
  if (emberBest && !protectedTarget && (!slateBest || distToHouse(emberBest) < distToHouse(slateBest)) && Math.random() < 0.75) {
    target = { x: emberBest.x, y: emberBest.y }; kind = 'takeout';
  } else if (slateBest && thrown[1] < STONES_PER_END - 1 && Math.random() < 0.45) {
    target = { x: slateBest.x - 150, y: slateBest.y + jitter(26) }; kind = 'guard';
  } else {
    let best = null, bestGlaze = -1;
    for (let i = 0; i < 9; i++) {
      const cand = { x: HOUSE.x + jitter(58), y: HOUSE.y + jitter(58) };
      const g = glazeAt(cand.x - 130, cand.y) + glazeAt(cand.x - 280, cand.y) + glazeAt(cand.x - 430, cand.y);
      if (g > bestGlaze) { bestGlaze = g; best = cand; }
    }
    target = best; kind = 'draw';
  }
  const dx = target.x - HACK.x, dy = target.y - HACK.y;
  const dist = Math.hypot(dx, dy);
  const laneGlaze = (glazeAt(HACK.x + dx * 0.4, HACK.y + dy * 0.4) + glazeAt(HACK.x + dx * 0.75, HACK.y + dy * 0.75)) / 2;
  let speed = speedForDistance(dist + (kind === 'takeout' ? 270 : 0), laneGlaze);
  speed *= 1 + jitter(err * 1.6);
  const angle = Math.atan2(dy, dx) + jitter(err * 0.55);
  return { angle, speed, spin: Math.random() < 0.5 ? -1 : 1, kind, ridesGlaze: laneGlaze > 0.35 };
}
function cpuDeliver() {
  const plan = cpuPlan();
  const stone = deliverStone(1, plan.angle, plan.speed, plan.spin);
  stone.justThrown = true;
  stone.cpuSweep = plan.kind !== 'takeout';
  say(plan.ridesGlaze
    ? `Slate calls the ${plan.kind} — straight down your glaze lane.`
    : `Slate calls the ${plan.kind}.`);
}

// ---- physics
function distToHouse(s) { return Math.hypot(s.x - HOUSE.x, s.y - HOUSE.y); }

function stepPhysics(dt) {
  const sweeping = isSweeping();
  for (const s of stones) {
    if (!s.moving) continue;
    const speed = Math.hypot(s.vx, s.vy);
    if (speed < 4) { s.vx = 0; s.vy = 0; s.moving = false; continue; }
    const g = glazeAt(s.x, s.y);
    let decel = baseDecel() * (1 - 0.46 * g);   // glaze keeps speed
    let curl = 13.5 * (1 - 0.55 * g);           // glaze holds the line
    if (sweeping && s.justThrown) { decel *= 0.52; curl *= 0.35; }
    const ux = s.vx / speed, uy = s.vy / speed;
    const curlAmt = curl * s.spin * Math.min(1, 130 / (speed + 40));
    s.vx += (-uy * curlAmt - ux * decel) * dt;
    s.vy += (ux * curlAmt - uy * decel) * dt;
    s.x += s.vx * dt; s.y += s.vy * dt;
    s.trail.push({ x: s.x, y: s.y });
    if (s.trail.length > 80) s.trail.shift();
    if (s.y < SHEET.y + STONE_R || s.y > SHEET.y + SHEET.h - STONE_R || s.x > BACK_X + 26) {
      s.out = true; s.moving = false;
    }
  }
  for (let i = 0; i < stones.length; i++) for (let j = i + 1; j < stones.length; j++) {
    const a = stones[i], b = stones[j];
    if (a.out || b.out) continue;
    const dx = b.x - a.x, dy = b.y - a.y, d = Math.hypot(dx, dy);
    if (d === 0 || d >= STONE_R * 2) continue;
    const nx = dx / d, ny = dy / d, overlap = STONE_R * 2 - d;
    a.x -= nx * overlap / 2; a.y -= ny * overlap / 2;
    b.x += nx * overlap / 2; b.y += ny * overlap / 2;
    const rel = (a.vx - b.vx) * nx + (a.vy - b.vy) * ny;
    if (rel <= 0) continue;
    const impulse = rel * 0.94;
    a.vx -= impulse * nx; a.vy -= impulse * ny;
    b.vx += impulse * nx; b.vy += impulse * ny;
    a.moving = b.moving = true; a.touched = b.touched = true;
    sfx.click(Math.min(0.3, rel / 700));
    spawnChips((a.x + b.x) / 2, (a.y + b.y) / 2, Math.min(14, rel / 22));
  }
  stones = stones.filter(s => !s.out);
}

function spawnChips(x, y, n) {
  for (let i = 0; i < n; i++) {
    const a = Math.random() * Math.PI * 2, v = 18 + Math.random() * 70;
    particles.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life: 0.5 + Math.random() * 0.5 });
  }
}

function isSweeping() {
  const s = stones.find(st => st.justThrown && st.moving);
  if (!s || phase !== 'slide') return false;
  if (s.team === 0) return pointer.down || keys.has('s') || keys.has(' ');
  return !!s.cpuSweep && Math.hypot(s.vx, s.vy) < 300;
}

function updateSweep(dt) {
  const s = stones.find(st => st.justThrown && st.moving);
  if (s && isSweeping()) {
    sweepHeat = Math.min(1, sweepHeat + dt * 2.2);
    const speed = Math.hypot(s.vx, s.vy) || 1;
    const bx = s.x + (s.vx / speed) * 36, by = s.y + (s.vy / speed) * 36;
    const wig = Math.sin(time * 26) * 12;
    const px = bx + (-s.vy / speed) * wig, py = by + (s.vx / speed) * wig;
    brushTrail.push({ x: px, y: py, a: 1 });
    polishGlaze(px, py, dt * 1.1);
    if (Math.random() < dt * 7) sfx.sweep();
  } else {
    sweepHeat = Math.max(0, sweepHeat - dt * 1.6);
  }
  for (const t of brushTrail) t.a -= dt * 0.2;
  brushTrail = brushTrail.filter(t => t.a > 0);
}

// ---- scoring and turn flow
function countingStones() {
  const inHouse = stones.filter(s => distToHouse(s) <= HOUSE.rings[0] + STONE_R)
    .sort((a, b) => distToHouse(a) - distToHouse(b));
  if (!inHouse.length) return { team: -1, count: 0, stones: [] };
  const team = inHouse[0].team;
  const counting = [];
  for (const s of inHouse) {
    if (s.team !== team) break;
    counting.push(s);
  }
  return { team, count: counting.length, stones: counting };
}

function afterStoneStops() {
  const thrownStone = stones.find(s => s.justThrown);
  if (thrownStone) thrownStone.justThrown = false;
  // Free-guard-zone foul: a protected guard was removed from play.
  if (guardSnapshot && thrownStone) {
    const removed = guardSnapshot.filter(g => !stones.includes(g.stone));
    if (removed.length) {
      for (const g of removed) { g.stone.x = g.x; g.stone.y = g.y; g.stone.vx = g.stone.vy = 0; g.stone.out = false; stones.push(g.stone); }
      stones = stones.filter(s => s !== thrownStone);
      say('Free-guard foul — the guard is restored and the shooter comes off.');
      sfx.foul();
      guardSnapshot = null;
      advanceTurn();
      return;
    }
  }
  guardSnapshot = null;
  if (thrownStone && !thrownStone.touched && thrownStone.x < HOG_X) {
    stones = stones.filter(s => s !== thrownStone);
    say(`${TEAMS[thrownStone.team].name} stone stops short of the hog line — removed.`);
  }
  advanceTurn();
}

function advanceTurn() {
  if (thrown[0] + thrown[1] >= STONES_PER_END * 2) { finishEnd(); return; }
  turnTeam = 1 - turnTeam;
  phase = 'aim';
  cpuTimer = 1.15;
  const c = countingStones();
  if (turnTeam === 0) {
    say(c.team === 0 ? `Ember counting ${c.count}. Protect it or add another.`
      : c.team === 1 ? `Slate counting ${c.count}. Draw in or take it out.`
      : 'House is empty. Your stone.');
  }
}

function finishEnd() {
  const c = countingStones();
  endScores.push(c.team === -1 ? [0, 0] : (c.team === 0 ? [c.count, 0] : [0, c.count]));
  if (c.team === -1) {
    showBanner('BLANK END', `${TEAMS[hammer].name} keeps the hammer`, 3);
    say('Blank end. The hammer stays put.');
    sfx.blank();
  } else {
    score[c.team] += c.count;
    showBanner(`${TEAMS[c.team].name} SCORES ${c.count}`,
      c.count >= 3 ? 'A big end — the glaze lanes paid off.' : 'Hammer passes across.', 3);
    say(`${TEAMS[c.team].name} takes ${c.count} in end ${endNumber}.`);
    hammer = 1 - c.team;
    sfx.score();
  }
  phase = 'endScore';
}

function nextEnd() {
  if (endNumber >= ENDS) {
    phase = 'matchOver';
    const winner = score[0] === score[1] ? -1 : (score[0] > score[1] ? 0 : 1);
    showBanner(winner === -1 ? 'MATCH DRAWN' : `${TEAMS[winner].name} WINS THE MATCH`,
      `Final ${score[0]} — ${score[1]}. Press R for a rematch.`, 999);
    say(winner === -1 ? 'The match is drawn.' : `${TEAMS[winner].name} wins ${score[0]} to ${score[1]}.`);
    return;
  }
  endNumber++;
  stones = []; thrown = [0, 0]; brushTrail = [];
  fadeGlazeBetweenEnds();
  iceTemp = Math.max(-6.2, Math.min(-3.2, iceTemp + (Math.random() * 2 - 1) * 0.7));
  turnTeam = 1 - hammer;
  phase = 'aim'; cpuTimer = 1.2;
  showBanner(`END ${endNumber}`,
    `${TEAMS[hammer].name} holds the hammer · ice ${iceTemp.toFixed(1)}°C · old glaze still glistens`, 2.4);
  say(`End ${endNumber}. ${TEAMS[hammer].name} has the hammer. Ice ${iceTemp.toFixed(1)} degrees.`);
}

function newMatch() {
  stones = []; glaze.clear(); brushTrail = []; particles = [];
  endNumber = 1; score = [0, 0]; endScores = []; hammer = 1;
  thrown = [0, 0]; turnTeam = 0; phase = 'aim'; power = 0; iceTemp = -4.6;
  showBanner('GRANITE GLAZE', 'Sweeping builds roads. Roads remember.', 2.8);
  say('End 1. Slate holds the hammer — you throw first.');
}

// ---- input (pointer covers mouse and touch)
function canvasPos(evt) {
  const r = canvas.getBoundingClientRect();
  return { x: (evt.clientX - r.left) * W / r.width, y: (evt.clientY - r.top) * H / r.height };
}
canvas.addEventListener('pointermove', (e) => {
  pointer = { ...pointer, ...canvasPos(e) };
  if (phase === 'aim' && turnTeam === 0) {
    aimAngle = Math.atan2(pointer.y - HACK.y, Math.max(60, pointer.x - HACK.x));
    aimAngle = Math.max(-0.32, Math.min(0.32, aimAngle));
  }
});
canvas.addEventListener('pointerdown', (e) => {
  ensureAudio(); canvas.focus();
  pointer.down = true;
  if (phase === 'aim' && turnTeam === 0) { phase = 'charge'; power = 0; chargeDir = 1; }
  else if (phase === 'endScore') nextEnd();
  else if (phase === 'matchOver') newMatch();
});
window.addEventListener('pointerup', () => {
  if (phase === 'charge' && turnTeam === 0) playerDeliver();
  pointer.down = false;
});
window.addEventListener('keydown', (e) => {
  const k = e.key.toLowerCase();
  keys.add(k);
  ensureAudio();
  if (k === ' ' || k.startsWith('arrow')) e.preventDefault();
  if (k === 'a' || k === 'arrowleft') spin = -1;
  if (k === 'd' || k === 'arrowright') spin = 1;
  if (k === 'arrowup') aimAngle = Math.max(-0.32, aimAngle - 0.006);
  if (k === 'arrowdown') aimAngle = Math.min(0.32, aimAngle + 0.006);
  if (k === 'q' || k === 'e') {
    const shots = ['draw', 'guard', 'takeout'];
    let i = shots.indexOf(calledShot);
    i = (i + (k === 'e' ? 1 : shots.length - 1)) % shots.length;
    calledShot = shots[i];
    say(`Called shot: ${calledShot}.`);
  }
  if (k === '1' || k === '2' || k === '3') {
    difficulty = Number(k);
    say(`CPU difficulty: ${DIFFICULTY_NAMES[difficulty - 1]}.`);
  }
  if (k === 'p') paused = !paused;
  if (k === 'm') { muted = !muted; say(muted ? 'Sound off.' : 'Sound on.'); }
  if (k === 'h') {
    if (phase === 'help') phase = phaseBeforeHelp;
    else { phaseBeforeHelp = phase; phase = 'help'; }
  }
  if (k === 'r') newMatch();
  if (k === ' ' && phase === 'aim' && turnTeam === 0 && !e.repeat) { phase = 'charge'; power = 0; chargeDir = 1; }
  if (k === 'enter' && phase === 'endScore') nextEnd();
  if (k === 'enter' && phase === 'matchOver') newMatch();
});
window.addEventListener('keyup', (e) => {
  const k = e.key.toLowerCase();
  keys.delete(k);
  if (k === ' ' && phase === 'charge' && turnTeam === 0) playerDeliver();
});

// ---- drawing
function roundRect(x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}
function text(str, x, y, size, color, align = 'left', weight = 600) {
  ctx.fillStyle = color;
  ctx.font = `${weight} ${size}px "Segoe UI", system-ui, sans-serif`;
  ctx.textAlign = align; ctx.textBaseline = 'middle';
  ctx.fillText(str, x, y);
}

function drawSheet() {
  const floor = ctx.createLinearGradient(0, 0, 0, H);
  floor.addColorStop(0, '#16222d'); floor.addColorStop(1, '#0b1219');
  ctx.fillStyle = floor; ctx.fillRect(0, 0, W, H);
  // Rink boards with fictional club sponsors along the top.
  const boards = ['KETTLE & SONS GRANITE', 'MILLPOND ICE WORKS', 'BRUSHHEAD BREWING', 'THE LONG SHEET INN'];
  boards.forEach((name, i) => {
    const x = SHEET.x + i * (SHEET.w / 4);
    ctx.fillStyle = i % 2 ? '#22364a' : '#1b2c3e';
    ctx.fillRect(x + 2, 10, SHEET.w / 4 - 4, 34);
    text(name, x + SHEET.w / 8, 27, 13, i % 2 ? '#cfe0ec' : '#e8b64c', 'center', 700);
  });
  const ice = ctx.createLinearGradient(SHEET.x, SHEET.y, SHEET.x + SHEET.w, SHEET.y + SHEET.h);
  ice.addColorStop(0, '#dfeaf1'); ice.addColorStop(0.55, '#d2e3ed'); ice.addColorStop(1, '#e8f1f5');
  roundRect(SHEET.x, SHEET.y, SHEET.w, SHEET.h, 18);
  ctx.fillStyle = ice; ctx.fill();
  ctx.save(); roundRect(SHEET.x, SHEET.y, SHEET.w, SHEET.h, 18); ctx.clip();
  // Sheen bands from the hall lights.
  for (let i = 0; i < 5; i++) {
    const x = SHEET.x + 90 + i * 200;
    const band = ctx.createLinearGradient(x, 0, x + 110, 0);
    band.addColorStop(0, 'rgba(255,255,255,0)');
    band.addColorStop(0.5, 'rgba(255,255,255,.16)');
    band.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = band; ctx.fillRect(x, SHEET.y, 110, SHEET.h);
  }
  for (const p of pebbles) {
    ctx.fillStyle = `rgba(255,255,255,${p.a})`;
    ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2); ctx.fill();
  }
  drawGlazeLanes();
  ctx.strokeStyle = 'rgba(46,95,163,.5)'; ctx.lineWidth = 3;
  ctx.setLineDash([14, 10]);
  ctx.beginPath(); ctx.moveTo(SHEET.x + 8, HACK.y); ctx.lineTo(SHEET.x + SHEET.w - 8, HACK.y); ctx.stroke();
  ctx.setLineDash([]);
  ctx.strokeStyle = 'rgba(201,58,46,.75)'; ctx.lineWidth = 5;
  for (const lx of [HOG_X, HACK.x + 92]) {
    ctx.beginPath(); ctx.moveTo(lx, SHEET.y + 6); ctx.lineTo(lx, SHEET.y + SHEET.h - 6); ctx.stroke();
  }
  ctx.strokeStyle = 'rgba(23,58,104,.55)'; ctx.lineWidth = 3;
  ctx.beginPath(); ctx.moveTo(HOUSE.x, SHEET.y + 6); ctx.lineTo(HOUSE.x, SHEET.y + SHEET.h - 6); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(BACK_X, SHEET.y + 6); ctx.lineTo(BACK_X, SHEET.y + SHEET.h - 6); ctx.stroke();
  drawHouse();
  ctx.fillStyle = '#39536b';
  roundRect(HACK.x - 28, HACK.y - 23, 32, 10, 4); ctx.fill();
  roundRect(HACK.x - 28, HACK.y + 13, 32, 10, 4); ctx.fill();
  ctx.restore();
  roundRect(SHEET.x, SHEET.y, SHEET.w, SHEET.h, 18);
  ctx.strokeStyle = 'rgba(255,255,255,.35)'; ctx.lineWidth = 2; ctx.stroke();
  text('HOG', HOG_X, SHEET.y + 15, 11, 'rgba(126,31,22,.85)', 'center', 700);
  text('BACK', BACK_X, SHEET.y + 15, 11, 'rgba(23,58,104,.8)', 'center', 700);
  text('FREE-GUARD ZONE', (HOG_X + HOUSE.x - HOUSE.rings[0]) / 2 + 38, SHEET.y + SHEET.h - 14, 10.5, 'rgba(23,58,104,.55)', 'center', 700);
}

function drawGlazeLanes() {
  // Polished cells: narrow golden streaks, brighter where most swept.
  for (const [k, v] of glaze) {
    const [cx, cy] = k.split(',').map(Number);
    const x = cx * GLAZE_CELL + GLAZE_CELL / 2, y = cy * GLAZE_CELL + GLAZE_CELL / 2;
    const grad = ctx.createRadialGradient(x, y, 1, x, y, 11);
    grad.addColorStop(0, `rgba(255,190,70,${0.42 * v})`);
    grad.addColorStop(0.7, `rgba(255,205,110,${0.2 * v})`);
    grad.addColorStop(1, 'rgba(255,205,110,0)');
    ctx.fillStyle = grad;
    ctx.fillRect(x - 11, y - 11, 22, 22);
  }
}

function drawHouse() {
  const ringColors = ['#2e5fa3', '#f4f7f8', '#c93a2e', '#f4f7f8'];
  HOUSE.rings.forEach((r, i) => {
    ctx.beginPath(); ctx.arc(HOUSE.x, HOUSE.y, r, 0, Math.PI * 2);
    ctx.fillStyle = ringColors[i]; ctx.globalAlpha = i % 2 ? 0.92 : 0.84; ctx.fill();
    ctx.globalAlpha = 1;
    ctx.strokeStyle = 'rgba(20,40,60,.35)'; ctx.lineWidth = 1.5; ctx.stroke();
  });
  ctx.beginPath(); ctx.arc(HOUSE.x, HOUSE.y, 4, 0, Math.PI * 2);
  ctx.fillStyle = '#173a68'; ctx.fill();
}

function drawStone(s) {
  if (s.trail && s.trail.length > 2) {
    ctx.beginPath();
    s.trail.forEach((p, i) => i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y));
    ctx.strokeStyle = 'rgba(90,120,145,.25)'; ctx.lineWidth = 5; ctx.lineCap = 'round'; ctx.stroke();
  }
  const team = TEAMS[s.team];
  ctx.beginPath(); ctx.ellipse(s.x + 3, s.y + 5, STONE_R, STONE_R * 0.82, 0, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(30,50,70,.28)'; ctx.fill();
  const body = ctx.createRadialGradient(s.x - 5, s.y - 6, 2, s.x, s.y, STONE_R + 2);
  body.addColorStop(0, '#a7bac5'); body.addColorStop(0.6, '#62798a'); body.addColorStop(1, '#3d5265');
  ctx.beginPath(); ctx.arc(s.x, s.y, STONE_R, 0, Math.PI * 2);
  ctx.fillStyle = body; ctx.fill();
  ctx.strokeStyle = 'rgba(15,30,45,.6)'; ctx.lineWidth = 1.5; ctx.stroke();
  ctx.fillStyle = 'rgba(255,255,255,.35)';
  for (let i = 0; i < 7; i++) {
    const a = i * 2.4 + s.team, r = 4.5 + (i % 3) * 3.6;
    ctx.beginPath(); ctx.arc(s.x + Math.cos(a) * r, s.y + Math.sin(a) * r, 1.1, 0, Math.PI * 2); ctx.fill();
  }
  const rot = s.moving ? time * 2.2 * s.spin : s.spin * 0.6;
  ctx.beginPath(); ctx.arc(s.x, s.y, 9, 0, Math.PI * 2);
  ctx.fillStyle = team.handle; ctx.fill();
  ctx.strokeStyle = team.dark; ctx.lineWidth = 1.4; ctx.stroke();
  ctx.save(); ctx.translate(s.x, s.y); ctx.rotate(rot);
  roundRect(-8.5, -2.8, 17, 5.6, 2.8); ctx.fillStyle = team.light; ctx.fill();
  ctx.restore();
  ctx.beginPath(); ctx.arc(s.x - 3, s.y - 3.6, 2.3, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(255,255,255,.75)'; ctx.fill();
  // Riding the glaze: a small gold tag so the mechanic reads live.
  if (s.moving && glazeAt(s.x, s.y) > 0.4) {
    text('ON GLAZE', s.x, s.y - STONE_R - 11, 10.5, '#8a5a00', 'center', 800);
  }
}

function drawBrush() {
  if (brushTrail.length > 1) {
    for (let i = 1; i < brushTrail.length; i++) {
      const a = brushTrail[i - 1], b = brushTrail[i];
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y);
      ctx.strokeStyle = `rgba(255,205,95,${0.72 * b.a})`;
      ctx.lineWidth = 13; ctx.lineCap = 'round'; ctx.stroke();
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y);
      ctx.strokeStyle = `rgba(255,255,255,${0.45 * b.a})`;
      ctx.lineWidth = 4.5; ctx.stroke();
    }
  }
  const s = stones.find(st => st.justThrown && st.moving);
  if (s && isSweeping()) {
    const head = brushTrail[brushTrail.length - 1];
    if (head) {
      const ang = Math.atan2(s.vy, s.vx);
      // Brush handle trailing back toward the sweeper.
      ctx.beginPath();
      ctx.moveTo(head.x, head.y);
      ctx.lineTo(head.x - Math.cos(ang) * 54 - Math.sin(ang) * 20,
                 head.y - Math.sin(ang) * 54 + Math.cos(ang) * 20);
      ctx.strokeStyle = '#8a6a42'; ctx.lineWidth = 4.5; ctx.lineCap = 'round'; ctx.stroke();
      ctx.save(); ctx.translate(head.x, head.y); ctx.rotate(ang);
      roundRect(-4, -18, 9, 36, 4);
      ctx.fillStyle = TEAMS[s.team].handle; ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,.85)'; ctx.lineWidth = 1.4; ctx.stroke();
      ctx.fillStyle = 'rgba(255,240,200,.95)';
      for (let i = -15; i <= 15; i += 4) ctx.fillRect(5, i, 5, 2);
      ctx.restore();
      text('SWEEP!', head.x, head.y - 32, 13, '#8a5a00', 'center', 800);
    }
  }
}

function drawAimGuide() {
  if (turnTeam !== 0 || (phase !== 'aim' && phase !== 'charge')) return;
  const guidePower = phase === 'charge' ? power : { draw: 0.34, guard: 0.2, takeout: 0.72 }[calledShot];
  let x = HACK.x, y = HACK.y;
  let vx = Math.cos(aimAngle) * (235 + guidePower * 330);
  let vy = Math.sin(aimAngle) * (235 + guidePower * 330);
  let hitStone = null;
  ctx.fillStyle = 'rgba(23,58,104,.75)';
  for (let step = 0; step < 300; step++) {
    const speed = Math.hypot(vx, vy);
    if (speed < 8) break;
    const g = glazeAt(x, y);
    const decel = baseDecel() * (1 - 0.46 * g);
    const curl = 13.5 * (1 - 0.55 * g) * spin * Math.min(1, 130 / (speed + 40));
    const ux = vx / speed, uy = vy / speed, dt = 0.045;
    vx += (-uy * curl - ux * decel) * dt;
    vy += (ux * curl - uy * decel) * dt;
    x += vx * dt; y += vy * dt;
    if (step % 4 === 0) {
      ctx.beginPath(); ctx.arc(x, y, 2.6, 0, Math.PI * 2);
      ctx.fillStyle = g > 0.4 ? 'rgba(190,130,20,.9)' : 'rgba(23,58,104,.75)';
      ctx.fill();
    }
    hitStone = stones.find(s => Math.hypot(s.x - x, s.y - y) < STONE_R * 2);
    if (hitStone || x > BACK_X + 20 || y < SHEET.y || y > SHEET.y + SHEET.h) break;
  }
  ctx.beginPath(); ctx.arc(x, y, STONE_R, 0, Math.PI * 2);
  ctx.strokeStyle = 'rgba(201,58,46,.9)'; ctx.lineWidth = 2;
  ctx.setLineDash([5, 4]); ctx.stroke(); ctx.setLineDash([]);
  if (hitStone) text('CONTACT', x - 34, y - STONE_R - 12, 10.5, '#7e1f16', 'center', 800);
  drawStone({ x: HACK.x, y: HACK.y, team: 0, spin, moving: false, trail: [] });
}

function drawHud() {
  const panel = ctx.createLinearGradient(0, 0, 0, H);
  panel.addColorStop(0, '#1b2a38'); panel.addColorStop(1, '#101a24');
  ctx.fillStyle = panel; ctx.fillRect(0, 0, 246, H);
  ctx.fillStyle = '#e8b64c'; ctx.fillRect(246, 0, 3, H);
  text('GRANITE', 22, 32, 27, '#f2f6f8', 'left', 800);
  text('GLAZE', 22, 60, 27, '#e8b64c', 'left', 800);
  text('the sheet remembers', 22, 84, 12.5, '#9fb6c6', 'left', 500);

  // Scoreboard: end, hammer and score always on screen.
  roundRect(16, 100, 214, 112, 12);
  ctx.fillStyle = 'rgba(255,255,255,.06)'; ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,.16)'; ctx.stroke();
  text(`END ${endNumber} / ${ENDS}`, 30, 120, 15, '#ffffff', 'left', 800);
  text(`HAMMER: ${TEAMS[hammer].name}`, 216, 120, 12.5, '#e8b64c', 'right', 800);
  TEAMS.forEach((team, i) => {
    const y = 148 + i * 33;
    ctx.beginPath(); ctx.arc(38, y, 9, 0, Math.PI * 2);
    ctx.fillStyle = team.handle; ctx.fill();
    if (turnTeam === i && (phase === 'aim' || phase === 'charge')) {
      ctx.beginPath(); ctx.arc(38, y, 12.5, 0, Math.PI * 2);
      ctx.strokeStyle = '#e8b64c'; ctx.lineWidth = 2; ctx.stroke();
    }
    text(team.name, 56, y, 16, '#f2f6f8', 'left', 800);
    text(team.who, 122, y, 12, '#9fb6c6', 'left', 500);
    text(String(score[i]), 216, y, 24, '#ffffff', 'right', 800);
    for (let p = 0; p < STONES_PER_END; p++) {
      ctx.beginPath(); ctx.arc(58 + p * 15, y + 14, 4.6, 0, Math.PI * 2);
      ctx.fillStyle = p < STONES_PER_END - thrown[i] ? team.light : 'rgba(255,255,255,.14)';
      ctx.fill();
    }
  });
  // End-by-end grid.
  const gx = 22, gy = 222, cw = 34;
  text('', gx, gy, 11, '#9fb6c6');
  for (let e = 0; e < ENDS; e++) {
    const x = gx + 44 + e * cw;
    ctx.fillStyle = e + 1 === endNumber ? 'rgba(232,182,76,.22)' : 'rgba(255,255,255,.05)';
    roundRect(x - 15, gy - 11, 30, 40, 6); ctx.fill();
    text(String(e + 1), x, gy - 2, 10.5, '#9fb6c6', 'center', 700);
    const s = endScores[e];
    text(s ? `${s[0]}–${s[1]}` : '·', x, gy + 15, 12.5, '#f2f6f8', 'center', 700);
  }
  text('ends', gx, gy + 6, 11.5, '#9fb6c6', 'left', 600);

  const c = countingStones();
  roundRect(16, 258, 214, 36, 10);
  ctx.fillStyle = c.team === -1 ? 'rgba(255,255,255,.05)' : TEAMS[c.team].dark + 'cc';
  ctx.fill();
  text(c.team === -1 ? 'HOUSE EMPTY' : `${TEAMS[c.team].name} COUNTING ${c.count}`,
    123, 276, 14.5, '#ffffff', 'center', 800);

  text(`SHOT  ${calledShot.toUpperCase()}   (Q/E)`, 22, 314, 13, '#f2f6f8', 'left', 700);
  text(`CURL  ${spin > 0 ? '↷ in-turn' : '↶ out-turn'}  (A/D)`, 22, 335, 13, '#f2f6f8', 'left', 700);
  text('WEIGHT', 22, 357, 11, '#9fb6c6', 'left', 700);
  if (phase === 'charge') text(`${Math.round(power * 100)}%`, 222, 357, 12, '#e8b64c', 'right', 800);
  roundRect(22, 366, 200, 13, 6);
  ctx.fillStyle = 'rgba(255,255,255,.12)'; ctx.fill();
  const shownPower = phase === 'charge' ? power : { draw: 0.34, guard: 0.2, takeout: 0.72 }[calledShot];
  const grad = ctx.createLinearGradient(22, 0, 222, 0);
  grad.addColorStop(0, '#7fb0e8'); grad.addColorStop(0.55, '#e8b64c'); grad.addColorStop(1, '#c93a2e');
  roundRect(22, 366, Math.max(10, 200 * shownPower), 13, 6);
  ctx.fillStyle = grad; ctx.fill();
  text('guard', 52, 390, 10.5, '#9fb6c6', 'center', 500);
  text('draw', 112, 390, 10.5, '#9fb6c6', 'center', 500);
  text('takeout', 178, 390, 10.5, '#9fb6c6', 'center', 500);

  // Glaze legend + coverage + ice temperature: the signature systems.
  roundRect(16, 402, 214, 64, 10);
  ctx.fillStyle = 'rgba(232,182,76,.12)'; ctx.fill();
  ctx.strokeStyle = 'rgba(232,182,76,.45)'; ctx.stroke();
  text('◆ GLAZE LANES', 28, 417, 12.5, '#e8b64c', 'left', 800);
  text(`${glazeCoverage()}% polished`, 218, 417, 11.5, '#f2f6f8', 'right', 700);
  text('sweeping builds roads later stones', 28, 434, 11.5, '#d8e4ec', 'left', 500);
  text(`ride · ice ${iceTemp.toFixed(1)}°C ${iceTemp < -5 ? 'keen' : iceTemp > -4 ? 'heavy' : 'true'} · CPU ${DIFFICULTY_NAMES[difficulty - 1].slice(0, 4)}.`, 28, 450, 11.5, '#d8e4ec', 'left', 500);
}

function drawBannerAndCommentary() {
  roundRect(SHEET.x, 434, SHEET.w, 36, 10);
  ctx.fillStyle = 'rgba(16,26,36,.94)'; ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,.14)'; ctx.stroke();
  text(commentary, SHEET.x + 18, 452, 14.5, '#e6eef4', 'left', 550);
  const hint = phase === 'aim' && turnTeam === 0 ? 'mouse aim · hold + release to deliver'
    : phase === 'charge' ? 'release to deliver'
    : phase === 'slide' ? 'hold pointer / S to sweep + polish glaze'
    : phase === 'endScore' ? 'click / Enter for next end'
    : phase === 'matchOver' ? 'R for a rematch'
    : 'H help · P pause · M mute';
  text(hint, SHEET.x + SHEET.w - 16, 452, 12.5, '#e8b64c', 'right', 650);

  if (banner && time < bannerUntil) {
    roundRect(SHEET.x + 120, 150, 560, 104, 16);
    ctx.fillStyle = 'rgba(10,18,26,.72)'; ctx.fill();
    ctx.strokeStyle = 'rgba(232,182,76,.5)'; ctx.lineWidth = 1.5; ctx.stroke();
    text(banner, SHEET.x + 400, 192, 36, '#ffffff', 'center', 800);
    if (bannerSub) text(bannerSub, SHEET.x + 400, 228, 15, '#e8b64c', 'center', 600);
  }
  if (paused) text('PAUSED — P to resume', W / 2, 30, 17, '#ffffff', 'center', 800);
}

function drawHelp() {
  ctx.fillStyle = 'rgba(8,14,20,.9)'; ctx.fillRect(0, 0, W, H);
  text('GRANITE GLAZE — HOW TO PLAY', W / 2, 58, 30, '#ffffff', 'center', 800);
  const lines = [
    '4 ends · 6 stones each per end · closest stones to the centre score.',
    'The team without the hammer throws first; scoring gives the hammer up,',
    'a blank end keeps it. Guards are protected for the first four stones.',
    '',
    'Mouse aims, Up/Down nudge the line, A/D choose the curl. Hold Space',
    'or press-and-hold to charge weight, release to deliver. Q/E call',
    'draw, guard or takeout — the dotted guide shows the predicted path,',
    'turning gold where it rides glaze.',
    '',
    'While a stone slides, hold the pointer (or S) to sweep: sweeping',
    'keeps speed, straightens curl — and polishes a lasting GLAZE LANE',
    'into the ice. Later stones crossing gold glaze keep their speed and',
    'hold their line. The CPU rides your roads too, so build lanes you',
    'can defend. Glaze fades between ends, never fully; ice temperature',
    'drifts, making the sheet keener or heavier.',
    '',
    'Stones stopping short of the hog line untouched are removed.',
    '1/2/3 difficulty · P pause · M mute · R restart · H close help',
  ];
  lines.forEach((line, i) => text(line, W / 2, 104 + i * 21, 16, (i >= 10 && i <= 12) ? '#e8b64c' : '#d8e4ec', 'center', 550));
}

function draw() {
  drawSheet();
  drawAimGuide();
  const c = countingStones();
  for (const s of c.stones) {
    ctx.beginPath(); ctx.arc(s.x, s.y, STONE_R + 5 + Math.sin(time * 4) * 1.4, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(232,182,76,.9)'; ctx.lineWidth = 2.6; ctx.stroke();
  }
  for (const s of stones) drawStone(s);
  drawBrush();
  for (const p of particles) {
    ctx.fillStyle = `rgba(255,255,255,${Math.max(0, p.life)})`;
    ctx.beginPath(); ctx.arc(p.x, p.y, 2, 0, Math.PI * 2); ctx.fill();
  }
  drawHud();
  drawBannerAndCommentary();
  if (phase === 'help') drawHelp();
}

// ---- main loop
function update(dt) {
  if (paused || frozen) return;
  time += dt;
  deliveryAnim = Math.max(0, deliveryAnim - dt * 2.4);
  if (phase === 'charge') {
    power += chargeDir * dt * 0.85;
    if (power >= 1) { power = 1; chargeDir = -1; }
    if (power <= 0) { power = 0; chargeDir = 1; }
  }
  if (phase === 'aim' && turnTeam === 1) {
    cpuTimer -= dt;
    if (cpuTimer <= 0) cpuDeliver();
  }
  if (phase === 'slide') {
    const steps = 4;
    for (let i = 0; i < steps; i++) stepPhysics(dt / steps);
    updateSweep(dt);
    if (!stones.some(s => s.moving)) {
      settleTimer += dt;
      if (settleTimer > 0.45) { settleTimer = 0; afterStoneStops(); }
    } else settleTimer = 0;
  }
  // Stone rumble follows the fastest moving stone.
  if (rumbleGain && audio) {
    const fastest = stones.reduce((m, s) => Math.max(m, Math.hypot(s.vx, s.vy)), 0);
    const target = muted ? 0 : Math.min(0.16, fastest / 2600);
    rumbleGain.gain.setTargetAtTime(target, audio.currentTime, 0.08);
  }
  for (const p of particles) { p.x += p.vx * dt; p.y += p.vy * dt; p.life -= dt; }
  particles = particles.filter(p => p.life > 0);
  if (phase !== 'slide') {
    for (const t of brushTrail) t.a -= dt * 0.1;
    brushTrail = brushTrail.filter(t => t.a > 0);
  }
}
function frame(ts) {
  const dt = Math.min(0.05, (ts - lastTs) / 1000 || 0.016);
  lastTs = ts;
  update(dt);
  draw();
  requestAnimationFrame(frame);
}

// ---- staged scenes for screenshots: real game state via URL hash,
// e.g. index.html#stage=1&freeze=1 renders a live mid-end moment.
function layGlazeLane(points, strength = 0.9) {
  for (let i = 1; i < points.length; i++) {
    const [x1, y1] = points[i - 1], [x2, y2] = points[i];
    const n = Math.ceil(Math.hypot(x2 - x1, y2 - y1) / 6);
    for (let j = 0; j <= n; j++) {
      setGlaze(x1 + (x2 - x1) * j / n, y1 + (y2 - y1) * j / n, strength);
    }
  }
}
function stagedStone(x, y, team, opts = {}) {
  const s = { x, y, vx: opts.vx || 0, vy: opts.vy || 0, team, spin: opts.spin || 1,
    moving: !!opts.moving, touched: true, justThrown: !!opts.justThrown,
    cpuSweep: !!opts.cpuSweep, trail: opts.trail || [] };
  stones.push(s);
  return s;
}
function stageScene(n) {
  newMatch();
  banner = ''; bannerUntil = 0;
  if (n === 1) {
    // Cover: end 3, Ember sweeping a draw down a golden glaze lane.
    endNumber = 3; score = [3, 2]; endScores = [[2, 0], [1, 2]];
    hammer = 0; thrown = [4, 4]; turnTeam = 0; phase = 'slide'; iceTemp = -5.1;
    layGlazeLane([[360, 254], [560, 240], [760, 228], [940, 224], [1050, 228]], 0.95);
    layGlazeLane([[360, 212], [580, 196], [800, 190], [980, 202], [1062, 216]], 0.5);
    layGlazeLane([[430, 302], [660, 294], [880, 286], [1028, 274]], 0.38);
    stagedStone(1058, 228, 0); stagedStone(1110, 264, 1); stagedStone(1030, 278, 1);
    stagedStone(1128, 204, 0); stagedStone(950, 188, 1); stagedStone(962, 296, 0);
    const trail = [];
    for (let i = 0; i <= 26; i++) trail.push({ x: 560 + i * 10, y: 238 - i * 0.42 });
    stagedStone(822, 227, 0, { vx: 165, vy: -5, moving: true, justThrown: true, trail });
    for (let i = 0; i < 30; i++) {
      brushTrail.push({ x: 826 + i * 1.7, y: 226 + Math.sin(i * 0.85) * 12, a: 0.35 + i / 46 });
    }
    pointer.down = true;
    say('End 3 — Ember sweeping the draw down its own glaze lane.');
  } else if (n === 2) {
    // Aiming: called takeout, guide line riding the glaze, guards up.
    endNumber = 2; score = [2, 1]; endScores = [[2, 1]];
    hammer = 1; thrown = [3, 4]; turnTeam = 0; phase = 'aim'; iceTemp = -4.2;
    calledShot = 'takeout'; aimAngle = -0.012; spin = 1;
    layGlazeLane([[360, 246], [600, 242], [840, 238], [1040, 236]], 0.92);
    layGlazeLane([[390, 284], [640, 302], [900, 298], [1046, 280]], 0.45);
    stagedStone(1082, 234, 1); stagedStone(1116, 260, 1); stagedStone(1044, 264, 0);
    stagedStone(920, 208, 1); stagedStone(938, 286, 0); stagedStone(1152, 220, 0);
    say('Slate counting two behind a guard — Ember calls the takeout.');
  } else if (n === 3) {
    // Late end: crowded house, Slate sweeping, glaze lanes everywhere.
    endNumber = 4; score = [4, 4]; endScores = [[2, 0], [1, 2], [1, 2]];
    hammer = 0; thrown = [5, 5]; turnTeam = 1; phase = 'slide'; iceTemp = -5.4;
    layGlazeLane([[360, 254], [560, 240], [760, 228], [940, 224], [1050, 228]], 0.95);
    layGlazeLane([[360, 212], [580, 196], [800, 190], [980, 202], [1062, 216]], 0.68);
    layGlazeLane([[430, 302], [660, 294], [880, 286], [1028, 274]], 0.6);
    layGlazeLane([[390, 246], [620, 260], [860, 264], [1040, 256]], 0.45);
    stagedStone(1072, 232, 0); stagedStone(1100, 254, 1); stagedStone(1046, 260, 0);
    stagedStone(1124, 224, 1); stagedStone(1020, 212, 1); stagedStone(1138, 270, 0);
    stagedStone(948, 310, 0); stagedStone(962, 168, 1);
    const trail = [];
    for (let i = 0; i <= 24; i++) trail.push({ x: 580 + i * 9.5, y: 200 + i * 0.35 });
    stagedStone(812, 209, 1, { vx: 150, vy: 6, moving: true, justThrown: true, cpuSweep: true, trail });
    for (let i = 0; i < 30; i++) {
      brushTrail.push({ x: 816 + i * 1.7, y: 211 + Math.sin(i * 0.85) * 12, a: 0.35 + i / 46 });
    }
    say('Final end, tied 4–4 — Slate rides the top glaze lane in.');
  } else {
    // End scored: counting stones haloed, banner up, hammer passing.
    endNumber = 3; score = [5, 2]; endScores = [[2, 0], [1, 2], [2, 0]];
    hammer = 1; thrown = [6, 6]; turnTeam = 0; phase = 'endScore'; iceTemp = -4.8;
    layGlazeLane([[360, 254], [560, 240], [760, 228], [940, 224], [1050, 228]], 0.95);
    layGlazeLane([[430, 302], [660, 294], [880, 286], [1028, 274]], 0.5);
    layGlazeLane([[360, 212], [580, 196], [800, 190], [980, 202]], 0.42);
    stagedStone(1078, 234, 0); stagedStone(1104, 256, 0); stagedStone(1050, 264, 1);
    stagedStone(1130, 216, 1); stagedStone(1016, 220, 0); stagedStone(948, 294, 1);
    stagedStone(966, 182, 1); stagedStone(1146, 262, 0);
    for (let i = 0; i < 26; i++) {
      brushTrail.push({ x: 950 + i * 2.2, y: 230 + Math.sin(i * 0.85) * 11, a: 0.3 + i / 42 });
    }
    showBanner('EMBER SCORES 2', 'Hammer passes to Slate · glaze fades, never vanishes', 999);
    say('Ember takes two in end 3 and leads 5–2.');
  }
}

const params = new URLSearchParams(location.hash.replace(/^#/, ''));
if (params.has('stage')) {
  stageScene(Math.max(1, Math.min(4, Number(params.get('stage')) || 1)));
  if (params.has('freeze')) { frozen = true; time = 10; bannerUntil = Math.max(bannerUntil, 999); }
} else {
  newMatch();
}
canvas.focus();
requestAnimationFrame(frame);
