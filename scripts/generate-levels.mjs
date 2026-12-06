/**
 * 스테이지 생성기. 무작위 지형을 만들고, 탐색기로 깨는 길을 찾은 뒤, 적을 넣고 같은 길로
 * 다시 깨지는지 확인한 맵만 내보낸다.
 *
 *   node scripts/generate-levels.mjs <씨앗> <개수> <종류> > 후보.jsonl
 *
 * 종류
 * - normal  일반 스테이지. 룬이 있고 제한 시간 120초, 적 3~7
 * - secret  비밀 스테이지. 룬이 없고 제한 시간 140초, 적 6~8
 * - hard    어려운 판. 제한 시간을 깨는 데 걸린 최소 시간의 2배 + 20초로 줄이고 적 8부터
 * - insane  아주 어려운 판. 최소 시간의 1.5배 + 10초, 적 10부터
 *
 * 한 줄에 맵 하나를 JSON 으로 쓴다. map·time 은 levels.ts 에, route 는 routes.json 에 옮긴다.
 * 씨앗을 바꿔 여러 개를 병렬로 돌리면 빠르다. 탐색이 오래 걸리면 NODE_LIMIT 를 줄인다.
 *
 * 경로가 긴 맵은 드물다. hard·insane 은 normal 보다 몇 배 오래 걸린다.
 */
import { solve, MACROS, isSolved, settle } from './solve-levels.mjs';
import { World } from '../src/game/world.ts';
import { LEVEL_COLS as W, LEVEL_ROWS as H } from '../src/game/levels.ts';

const MODES = {
  normal: { minLen: 34, enemies: [3, 7], needsRune: true },
  secret: { minLen: 30, enemies: [6, 8], needsRune: false },
  hard: { minLen: 40, enemies: [8, 8], needsRune: true, tighten: (t) => Math.min(120, Math.ceil((t * 2 + 20) / 10) * 10) },
  insane: { minLen: 48, enemies: [10, 10], needsRune: true, tighten: (t) => Math.min(120, Math.ceil((t * 1.5 + 10) / 5) * 5) },
};

let seed = Number(process.argv[2]);
const count = Number(process.argv[3]);
const mode = MODES[process.argv[4]];
if (!Number.isInteger(seed) || !(count > 0) || !mode) {
  console.error('사용법: node scripts/generate-levels.mjs <씨앗> <개수> <normal|secret|hard|insane>');
  process.exit(1);
}

// 곱셈은 Math.imul 로 한다. 실수로 곱하면 정밀도를 잃어 씨앗이 달라도 같은 수열로 모인다.
const rand = () => ((seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff), seed / 0x7fffffff);
const ri = (a, b) => a + Math.floor(rand() * (b - a + 1));
const pick = (a) => a[Math.floor(rand() * a.length)];
const isSolid = (c) => '#ok12345'.includes(c);

function cellsOf(g, test) {
  const out = [];
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (test(g[y][x], x, y)) out.push([x, y]);
  return out;
}

/** 발판·기둥·문·열쇠·룬·보물을 놓은 지형. 못 만들면 null */
function terrain() {
  const g = Array.from({ length: H }, () => Array(W).fill('.'));
  const below = (x, y) => (y + 1 >= H ? '#' : g[y + 1][x]);
  const px = rand() < 0.5 ? W - 1 : 0;
  // 가로 발판 (돌, 벽, 섞임, 한 칸 건너 블록)
  for (let n = ri(3, 6); n > 0; n--) {
    const y = ri(2, 9);
    const len = ri(3, 9);
    const x0 = ri(0, W - len);
    const mat = pick(['#', 'o', 'mix', 'dots']);
    for (let x = x0; x < x0 + len; x++) {
      if (y === 10 && Math.abs(x - px) < 2) continue;
      g[y][x] = mat === 'mix' ? pick(['#', 'o']) : mat === 'dots' ? ((x - x0) % 2 ? '.' : 'o') : mat;
    }
  }
  // 바닥에서 솟은 기둥
  for (let n = ri(0, 2); n > 0; n--) {
    const x = ri(2, W - 3);
    if (Math.abs(x - px) < 3) continue;
    const m = pick(['#', 'o']);
    for (let y = H - 1; y > H - 1 - ri(1, 3); y--) g[y][x] = m;
  }
  g[H - 1][px] = 'P';
  const tops = () => cellsOf(g, (c, x, y) => c === '.' && y < H - 1 && isSolid(below(x, y)) && below(x, y) !== 'k');
  const blocks = () => cellsOf(g, (c) => c === 'o');

  // 문은 위쪽 절반의 발판 위
  const doorSpots = tops().filter(([, y]) => y <= 5);
  if (!doorSpots.length) return null;
  const [dx, dy] = pick(doorSpots);
  g[dy][dx] = 'D';

  // 열쇠: 금고(블록으로 둘러쌈), 블록 속, 높은 발판 위
  const keyKind = pick(['vault', 'block', 'high']);
  if (keyKind === 'vault') {
    const x = ri(1, W - 2);
    const y = ri(1, 8);
    if (g[y][x] === 'D' || g[y][x] === 'P') return null;
    for (let yy = y - 1; yy <= y + 1; yy++) for (let xx = x - 1; xx <= x + 1; xx++) if (g[yy][xx] === '.') g[yy][xx] = 'o';
    g[y][x] = 'K';
  } else if (keyKind === 'block') {
    const b = blocks();
    if (!b.length) return null;
    const [x, y] = pick(b);
    g[y][x] = 'k';
  } else {
    const t = tops().filter(([, y]) => y <= 6);
    if (!t.length) return null;
    const [x, y] = pick(t);
    g[y][x] = 'K';
  }

  // 룬: 블록 속이나 빈칸
  if (mode.needsRune) {
    const spots = rand() < 0.5 ? blocks() : cellsOf(g, (c) => c === '.');
    if (!spots.length) return null;
    const [x, y] = pick(spots);
    g[y][x] = g[y][x] === 'o' ? '5' : 'r';
  }

  // 보물: 발판 위에 보이게, 또는 블록 속에
  for (let n = ri(1, 3); n > 0; n--) {
    const isHidden = rand() < 0.5;
    const spots = isHidden ? blocks() : tops();
    if (!spots.length) continue;
    const [x, y] = pick(spots);
    g[y][x] = pick(isHidden ? ['1', '2', '3'] : ['$', 'j', 'h']);
  }
  return { g, px, keyKind };
}

/** 적 n 마리를 시작 위치에서 떨어뜨려 놓는다. 다 못 놓으면 null */
function addEnemies(g, px, n) {
  const out = g.map((r) => r.slice());
  const names = [];
  const far = (x, y) => Math.abs(x - px) + Math.abs(y - (H - 1)) >= 5;
  for (let tries = 0; names.length < n && tries < 300; tries++) {
    const kind = pick(['g', 'g', 'O', 'w', 's', 'turret', 'M', 'm']);
    const x = kind === 'turret' ? pick([0, W - 1]) : ri(0, W - 1);
    const y = kind === 'turret' ? ri(0, 8) : ri(0, H - 1);
    if (out[y][x] !== '.' || !far(x, y)) continue;
    const under = y === H - 1 ? '#' : out[y + 1][x];
    // 고블린·오우거·스파크는 디딜 곳이 있어야 하고, 거울은 위쪽에만 둔다
    if ('gOs'.includes(kind) && !isSolid(under)) continue;
    if ((kind === 'M' || kind === 'm') && y > 5) continue;
    out[y][x] = kind === 'turret' ? (x === 0 ? '>' : '<') : kind;
    names.push(kind === 'turret' ? 't' : kind);
  }
  return names.length === n ? { map: out.map((r) => r.join('')), names: names.join('') } : null;
}

const table = Object.fromEntries(MACROS);
function replay(level, route) {
  const w = new World(level, { score: 0, lives: 3, fire: 0 });
  settle(w);
  for (const name of route) {
    if (w.state !== 'play') break;
    table[name](w);
  }
  return isSolved(w, { needsRune: mode.needsRune });
}

/** 적 없이 깨지는 가장 짧은 제한 시간(5초 단위). 모래시계가 시간을 더하므로 남은 시간으로 셈하지 않는다 */
function minTime(map, route) {
  let t = 5;
  while (t < 120 && !replay({ time: t, map }, route)) t += 5;
  return t;
}

let made = 0;
for (let attempt = 0; made < count && attempt < 5000; attempt++) {
  const t = terrain();
  if (!t) continue;
  const bare = t.g.map((r) => r.join(''));
  const baseTime = mode.needsRune ? 120 : 140;
  const r = solve({ id: 'gen', level: { time: baseTime, map: bare }, needsRune: mode.needsRune });
  if (!r.path || r.path.length < mode.minLen || r.timeLeft < 25) continue;
  const time = mode.tighten ? mode.tighten(minTime(bare, r.path)) : baseTime;
  // 길이 화면 전체를 지나는 맵은 적이 많으면 막히므로, 100번 실패할 때마다 적을 하나씩 줄인다
  const [few, most] = mode.enemies;
  let found = null;
  for (let k = 0; k < 400 && !found; k++) {
    const n = mode.tighten ? Math.max(5, most - Math.floor(k / 100)) : ri(few, most);
    const e = addEnemies(t.g, t.px, n);
    if (e && replay({ time, map: e.map }, r.path)) found = e;
  }
  if (!found) continue;
  const line = { time, map: found.map, route: r.path.join(' '), len: r.path.length, key: t.keyKind, enemies: found.names };
  console.log(JSON.stringify(line));
  made++;
}
