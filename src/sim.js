// 호스트에서만 돌아가는 게임 시뮬레이션 (권위 서버 역할)
export const TILE = 64;
export const T_FLOOR = 0, T_WALL = 1, T_CRATE = 2;

// # 벽(시야/총알/이동 차단)  c 상자(이동 차단, 다리 담당이 넘을 수 있음)  S 몬스터 스폰  P 시작 위치
const MAP_SRC = [
  '####################################',
  '#S...............#..#.............S#',
  '#..................................#',
  '#...cc.....####........####...cc...#',
  '#...c......#..............#.....c..#',
  '#..........#....c....c....#........#',
  '#..........#..............#........#',
  '#....##....####......######...##...#',
  '#....##............................#',
  '#.........c.....cc.......c.........#',
  '#.......c..........................#',
  'S...........ccc..P...ccc...........S',
  '#..................................#',
  '#.........c...............c........#',
  '#....##.......c.........c.....##...#',
  '#....##....####......######...##...#',
  '#..........#..............#........#',
  '#..........#....c....c....#........#',
  '#...c......#..............#.....c..#',
  '#...cc.....####........####...cc...#',
  '#..................................#',
  '#S...............#..#.............S#',
  '####################################',
];

export function parseMap() {
  const h = MAP_SRC.length;
  const w = Math.max(...MAP_SRC.map((r) => r.length));
  const tiles = new Uint8Array(w * h);
  const spawns = [];
  let start = { x: w * TILE / 2, y: h * TILE / 2 };
  for (let y = 0; y < h; y++) {
    const row = MAP_SRC[y].padEnd(w, '#');
    for (let x = 0; x < w; x++) {
      const ch = row[x];
      let t = T_FLOOR;
      if (ch === '#') t = T_WALL;
      else if (ch === 'c') t = T_CRATE;
      else if (ch === 'S') spawns.push({ x: (x + 0.5) * TILE, y: (y + 0.5) * TILE });
      else if (ch === 'P') start = { x: (x + 0.5) * TILE, y: (y + 0.5) * TILE };
      tiles[y * w + x] = t;
    }
  }
  return { w, h, tiles, spawns, start };
}

export function tileAt(map, tx, ty) {
  if (tx < 0 || ty < 0 || tx >= map.w || ty >= map.h) return T_WALL;
  return map.tiles[ty * map.w + tx];
}
export function tileAtPx(map, x, y) {
  return tileAt(map, Math.floor(x / TILE), Math.floor(y / TILE));
}

const PLAYER_R = 18;
const MONSTER_TYPES = {
  // 0: 좀비, 1: 러너, 2: 브루트
  0: { r: 18, speed: 75, hp: 3, dmg: 10, score: 10 },
  1: { r: 15, speed: 150, hp: 1, dmg: 6, score: 15 },
  2: { r: 26, speed: 52, hp: 14, dmg: 25, score: 50 },
};

// ── 장비 정의 ──
// 손: 무기
export const WEAPONS = {
  pistol: { name: '권총', icon: '🔫', mag: 12, cd: 0.16, spread: 0.05, pellets: 1, speed: 950, life: 0.8, reload: 1.2 },
  rifle: { name: '연사 소총', icon: '🔫', mag: 30, cd: 0.085, spread: 0.07, pellets: 1, speed: 1150, life: 1.0, reload: 1.6 },
  shotgun: { name: '샷건', icon: '💢', mag: 6, cd: 0.55, spread: 0.6, pellets: 7, speed: 820, life: 0.28, reload: 1.5 },
};
// 머리: 쿨타임 공격 스킬 (상반신 조준 방향으로 발동)
export const HEAD_SKILLS = {
  explode: { name: '폭발', icon: '💣', cd: 7 },
  laser: { name: '레이저', icon: '⚡', cd: 5 },
};
// 다리: 쿨타임 이동기
export const LEG_SKILLS = {
  // 대시: 긴 거리 직선 이동, 무적 아님
  dash: { name: '대시', icon: '💨', cd: 2.5, dur: 0.25, speed: 1100 },
  // 회전 공격: 잠시 멈춰 서서 회전, 약한 피해 + 주변 적 넉백
  spin: { name: '회전 공격', icon: '🌀', cd: 4, dur: 0.45, radius: 110, dmg: 1, knock: 140 },
  // 구르기: 짧은 거리 이동, 구르는 동안 무적
  roll: { name: '구르기', icon: '🤸', cd: 1.2, dur: 0.32, speed: 380 },
};
// 필드 아이템 (머리만 볼 수 있음)
export const ITEMS = [
  { role: 'head', id: 'explode' }, { role: 'head', id: 'laser' },
  { role: 'hand', id: 'rifle' }, { role: 'hand', id: 'shotgun' },
  { role: 'legs', id: 'dash' }, { role: 'legs', id: 'spin' }, { role: 'legs', id: 'roll' },
];
export function itemInfo(i) {
  const it = ITEMS[i];
  const def = it.role === 'head' ? HEAD_SKILLS[it.id] : it.role === 'hand' ? WEAPONS[it.id] : LEG_SKILLS[it.id];
  return { ...it, ...def };
}
const ITEM_KIND_OFFSET = 1; // pickups 배열의 kind: 0 = 회복, 1.. = 아이템
const MAX_FIELD_ITEMS = 4;

function circleHitsSolid(map, x, y, r, solidFn) {
  const x0 = Math.floor((x - r) / TILE), x1 = Math.floor((x + r) / TILE);
  const y0 = Math.floor((y - r) / TILE), y1 = Math.floor((y + r) / TILE);
  for (let ty = y0; ty <= y1; ty++) {
    for (let tx = x0; tx <= x1; tx++) {
      if (!solidFn(tileAt(map, tx, ty))) continue;
      const cx = Math.max(tx * TILE, Math.min(x, (tx + 1) * TILE));
      const cy = Math.max(ty * TILE, Math.min(y, (ty + 1) * TILE));
      const dx = x - cx, dy = y - cy;
      if (dx * dx + dy * dy < r * r) return true;
    }
  }
  return false;
}
const solidBody = (t) => t === T_WALL || t === T_CRATE;
const solidBullet = (t) => t === T_WALL;

function moveCircle(map, e, dx, dy, r) {
  // 큰 이동은 나눠서 (벽 관통 방지)
  const n = Math.max(1, Math.ceil(Math.max(Math.abs(dx), Math.abs(dy)) / 14));
  for (let i = 0; i < n; i++) {
    if (dx && !circleHitsSolid(map, e.x + dx / n, e.y, r, solidBody)) e.x += dx / n;
    if (dy && !circleHitsSolid(map, e.x, e.y + dy / n, r, solidBody)) e.y += dy / n;
  }
}

const angDiff = (a, b) => Math.atan2(Math.sin(a - b), Math.cos(a - b));

// 점과 선분 사이 거리
function distToSegment(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1, dy = y2 - y1;
  const l2 = dx * dx + dy * dy || 1;
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / l2));
  return Math.hypot(px - (x1 + dx * t), py - (y1 + dy * t));
}

export class Sim {
  constructor() {
    this.map = parseMap();
    this.reset();
  }

  reset() {
    const s = this.map.start;
    this.player = {
      x: s.x, y: s.y, hp: 100, head: 0, aim: 0, reloadT: 0, fireCD: 0,
      moveT: 0, moveDir: null, moveKind: null, spinT: 0, vault: null, inv: 0, moving: 0,
      weapon: 'pistol', ammo: WEAPONS.pistol.mag,
      headSkill: 'explode', headCD: 0,
      legSkill: 'dash', legCD: 0,
    };
    this.monsters = [];
    this.bullets = [];
    this.pickups = [];
    this.wave = 0;
    this.waveT = 3; // 다음 웨이브까지 대기 시간
    this.spawnQueue = [];
    this.spawnT = 0;
    this.itemT = 4; // 첫 아이템 등장까지
    this.score = 0;
    this.kills = 0;
    this.over = false;
    this.t = 0;
    this.fx = [];
    this.fxId = this.fxId || 0; // 재시작해도 이펙트 id는 계속 증가
    this.nextId = 1;
    this.flow = null;
    this.flowT = 0;
    this.seen = null;
  }

  emit(type, x, y, a = 0, extra = 0) {
    this.fx.push([++this.fxId, type, Math.round(x), Math.round(y), Math.round(a * 100), Math.round(extra)]);
    if (this.fx.length > 40) this.fx.shift();
  }

  // inputs: { head:{a,s}, hand:{a,f,r}, legs:{x,y,d,v} }
  step(dt, inputs) {
    if (this.over) return;
    this.t += dt;
    const p = this.player;
    const head = inputs.head || {}, hand = inputs.hand || {}, legs = inputs.legs || {};

    // 원샷 액션은 시퀀스 번호로 감지 (네트워크로 눌림 이벤트가 유실되지 않게)
    const cur = { legSkill: legs.d || 0, vault: legs.v || 0, reload: hand.r || 0, headSkill: head.s || 0 };
    if (!this.seen) this.seen = { ...cur };
    const want = {};
    for (const k of Object.keys(cur)) want[k] = cur[k] !== this.seen[k];
    this.seen = cur;

    // ── 머리 ──
    if (typeof head.a === 'number') p.head = head.a;
    // ── 손 (조준) ──
    if (typeof hand.a === 'number') p.aim = hand.a;

    p.headCD = Math.max(0, p.headCD - dt);
    p.legCD = Math.max(0, p.legCD - dt);
    p.inv = Math.max(0, p.inv - dt);
    p.spinT = Math.max(0, p.spinT - dt);

    // ── 다리 ──
    let mx = legs.x || 0, my = legs.y || 0;
    const ml = Math.hypot(mx, my);
    if (ml > 1) { mx /= ml; my /= ml; }
    p.moving = ml > 0.1 ? 1 : 0;

    if (p.vault) {
      const v = p.vault;
      v.t += dt;
      const k = Math.min(1, v.t / v.dur);
      p.x = v.sx + (v.tx - v.sx) * k;
      p.y = v.sy + (v.ty - v.sy) * k;
      if (k >= 1) p.vault = null;
    } else {
      if (want.vault && ml > 0.1) this.tryVault(mx, my);
      if (!p.vault) {
        if (want.legSkill && p.legCD <= 0) this.useLegSkill(mx, my, ml);
        let vx = 0, vy = 0;
        if (p.moveT > 0) {
          const sp = LEG_SKILLS[p.moveKind].speed;
          vx = p.moveDir.x * sp; vy = p.moveDir.y * sp;
          p.moveT -= dt;
          if (p.moveT <= 0) { p.moveT = 0; p.moveKind = null; } // 이동기 종료 시 상태 초기화
        } else if (p.spinT > 0) {
          // 회전 공격 중에는 제자리에 멈춤
        } else {
          vx = mx * 210; vy = my * 210;
        }
        moveCircle(this.map, p, vx * dt, vy * dt, PLAYER_R);
      }
    }

    // ── 머리 스킬 (상반신 = 조준 방향 기준) ──
    if (want.headSkill && p.headCD <= 0 && !p.vault) this.useHeadSkill();

    // ── 손 (사격) ──
    const W = WEAPONS[p.weapon];
    p.fireCD = Math.max(0, p.fireCD - dt);
    if (p.reloadT > 0) {
      p.reloadT -= dt;
      if (p.reloadT <= 0) { p.ammo = W.mag; this.emit('reloaded', p.x, p.y); }
    } else if (want.reload && p.ammo < W.mag) {
      p.reloadT = W.reload; this.emit('reload', p.x, p.y);
    }
    if (hand.f && p.fireCD <= 0 && p.reloadT <= 0 && !p.vault) {
      if (p.ammo > 0) {
        p.ammo--;
        p.fireCD = W.cd;
        const ca = Math.cos(p.aim), sa = Math.sin(p.aim);
        // 스프라이트의 총구 위치 (오른쪽을 바라보는 스프라이트 기준)
        const bx = p.x + ca * 30 - sa * 10, by = p.y + sa * 30 + ca * 10;
        for (let i = 0; i < W.pellets; i++) {
          const a = p.aim + (W.pellets > 1 ? (i / (W.pellets - 1) - 0.5) * W.spread + (Math.random() - 0.5) * 0.08 : (Math.random() - 0.5) * W.spread);
          const sp = W.speed * (W.pellets > 1 ? 0.85 + Math.random() * 0.3 : 1);
          this.bullets.push({ id: this.nextId++, x: bx, y: by, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, life: W.life });
        }
        this.emit(p.weapon === 'shotgun' ? 'shotgun' : 'shot', bx, by, p.aim);
        if (p.ammo === 0) { p.reloadT = W.reload; this.emit('reload', p.x, p.y); }
      } else {
        p.fireCD = 0.3;
        this.emit('empty', p.x, p.y);
      }
    }

    this.updateBullets(dt);
    this.collectDead();
    this.updateFlow(dt);
    this.updateMonsters(dt);
    this.updatePickups(dt);
    this.updateWaves(dt);

    if (p.hp <= 0) {
      p.hp = 0;
      this.over = true;
      this.emit('dead', p.x, p.y);
    }
  }

  damageMonster(m, dmg, kx = 0, ky = 0) {
    m.hp -= dmg;
    m.flash = 0.1;
    const kb = m.type === 2 ? 0.35 : 1;
    if (kx || ky) moveCircle(this.map, m, kx * kb, ky * kb, MONSTER_TYPES[m.type].r);
  }

  useLegSkill(mx, my, ml) {
    const p = this.player;
    const kind = p.legSkill;
    const S = LEG_SKILLS[kind];
    if (kind === 'spin') {
      // 잠시 멈춰 서서 회전: 약한 피해 + 주변 적 밀어내기 (무적 아님)
      p.legCD = S.cd;
      p.spinT = S.dur;
      p.moveT = 0; p.moveKind = null;
      for (const m of this.monsters) {
        const dx = m.x - p.x, dy = m.y - p.y, d = Math.hypot(dx, dy) || 1;
        if (d < S.radius + MONSTER_TYPES[m.type].r) {
          this.damageMonster(m, S.dmg, (dx / d) * S.knock, (dy / d) * S.knock);
          m.atkCD = Math.max(m.atkCD || 0, 0.6); // 밀려난 적은 잠깐 공격 못 함
        }
      }
      this.emit('spin', p.x, p.y);
      return;
    }
    if (ml < 0.1) return; // 대시/구르기는 이동 방향이 필요
    p.legCD = S.cd;
    p.moveDir = { x: mx, y: my };
    p.moveKind = kind;
    p.moveT = S.dur;
    if (kind === 'roll') p.inv = Math.max(p.inv, S.dur); // 구르는 동안만 무적
    this.emit(kind, p.x, p.y, Math.atan2(my, mx));
  }

  useHeadSkill() {
    const p = this.player;
    const ca = Math.cos(p.aim), sa = Math.sin(p.aim);
    if (p.headSkill === 'laser') {
      p.headCD = HEAD_SKILLS.laser.cd;
      let len = 0;
      while (len < 900 && !solidBullet(tileAtPx(this.map, p.x + ca * len, p.y + sa * len))) len += 6;
      const x2 = p.x + ca * len, y2 = p.y + sa * len;
      for (const m of this.monsters) {
        if (distToSegment(m.x, m.y, p.x, p.y, x2, y2) < MONSTER_TYPES[m.type].r + 14) this.damageMonster(m, 6, ca * 30, sa * 30);
      }
      this.emit('laser', p.x, p.y, p.aim, len);
      return;
    }
    // 폭발: 조준 방향으로 날아가 첫 적/벽 또는 최대 사거리에서 터짐
    p.headCD = HEAD_SKILLS.explode.cd;
    const R = 125;
    let d = 40;
    outer: for (; d < 320; d += 8) {
      const x = p.x + ca * d, y = p.y + sa * d;
      if (solidBullet(tileAtPx(this.map, x, y))) { d -= 16; break; }
      for (const m of this.monsters) if ((m.x - x) ** 2 + (m.y - y) ** 2 < (MONSTER_TYPES[m.type].r + 6) ** 2) break outer;
    }
    const ex = p.x + ca * d, ey = p.y + sa * d;
    for (const m of this.monsters) {
      const dx = m.x - ex, dy = m.y - ey, dist = Math.hypot(dx, dy) || 1;
      if (dist < R + MONSTER_TYPES[m.type].r) {
        const k = 1 - Math.min(1, dist / R);
        this.damageMonster(m, Math.round(3 + 6 * k), (dx / dist) * (40 + 80 * k), (dy / dist) * (40 + 80 * k));
      }
    }
    this.emit('explode', ex, ey, 0, R);
  }

  tryVault(mx, my) {
    const p = this.player;
    // 이동 방향으로 가장 가까운 축 방향으로 넘기
    let dx = 0, dy = 0;
    if (Math.abs(mx) > Math.abs(my)) dx = Math.sign(mx); else dy = Math.sign(my);
    const ahead = tileAtPx(this.map, p.x + dx * (PLAYER_R + 20), p.y + dy * (PLAYER_R + 20));
    if (ahead !== T_CRATE) return;
    for (let d = 40; d <= 250; d += 6) {
      const tx = p.x + dx * d, ty = p.y + dy * d;
      if (tileAtPx(this.map, tx, ty) === T_CRATE) continue;
      if (!circleHitsSolid(this.map, tx, ty, PLAYER_R, solidBody)) {
        const dur = 0.25 + d / 700;
        p.vault = { sx: p.x, sy: p.y, tx, ty, t: 0, dur };
        p.inv = dur + 0.1;
        p.moveT = 0; p.moveKind = null;
        this.emit('vault', p.x, p.y);
        return;
      }
      if (tileAtPx(this.map, tx, ty) === T_WALL) return;
    }
  }

  updateBullets(dt) {
    const out = [];
    for (const b of this.bullets) {
      b.life -= dt;
      let alive = b.life > 0;
      const steps = 4;
      for (let i = 0; i < steps && alive; i++) {
        b.x += (b.vx * dt) / steps;
        b.y += (b.vy * dt) / steps;
        if (solidBullet(tileAtPx(this.map, b.x, b.y))) {
          this.emit('spark', b.x, b.y);
          alive = false;
          break;
        }
        for (const m of this.monsters) {
          if (m.hp <= 0) continue;
          const r = MONSTER_TYPES[m.type].r + 4;
          if ((m.x - b.x) ** 2 + (m.y - b.y) ** 2 < r * r) {
            const bl = Math.hypot(b.vx, b.vy);
            this.damageMonster(m, 1, (b.vx / bl) * 12, (b.vy / bl) * 12);
            this.emit('hit', b.x, b.y);
            alive = false;
            break;
          }
        }
      }
      if (alive) out.push(b);
    }
    this.bullets = out;
  }

  collectDead() {
    const alive = [];
    for (const m of this.monsters) {
      if (m.hp <= 0) {
        const T = MONSTER_TYPES[m.type];
        this.score += T.score;
        this.kills++;
        this.emit('kill', m.x, m.y, m.type);
        const r = Math.random();
        const healChance = m.type === 2 ? 0.5 : 0.06;
        if (r < healChance) this.pickups.push({ id: this.nextId++, x: m.x, y: m.y, kind: 0, life: 30 });
        else if (r < healChance + (m.type === 2 ? 0.4 : 0.04)) this.spawnItem(m.x, m.y);
      } else alive.push(m);
    }
    this.monsters = alive;
  }

  spawnItem(x, y) {
    const p = this.player;
    if (x == null) {
      // 플레이어와 적당히 떨어진 빈 바닥에 생성
      for (let tries = 0; tries < 40; tries++) {
        const tx = 1 + Math.floor(Math.random() * (this.map.w - 2));
        const ty = 1 + Math.floor(Math.random() * (this.map.h - 2));
        if (tileAt(this.map, tx, ty) !== T_FLOOR) continue;
        const cx = (tx + 0.5) * TILE, cy = (ty + 0.5) * TILE;
        const d = Math.hypot(cx - p.x, cy - p.y);
        if (d < TILE * 4 || d > TILE * 14) continue;
        x = cx; y = cy;
        break;
      }
      if (x == null) return;
    }
    // 이미 갖고 있는 장비는 덜 나오게
    let idx;
    for (let i = 0; i < 4; i++) {
      idx = Math.floor(Math.random() * ITEMS.length);
      const it = ITEMS[idx];
      const owned = (it.role === 'head' && p.headSkill === it.id) || (it.role === 'hand' && p.weapon === it.id) || (it.role === 'legs' && p.legSkill === it.id);
      if (!owned) break;
    }
    this.pickups.push({ id: this.nextId++, x, y, kind: idx + ITEM_KIND_OFFSET, life: 45 });
  }

  // 플레이어 위치로부터의 BFS 거리장 (몬스터 길찾기용)
  updateFlow(dt) {
    this.flowT -= dt;
    if (this.flow && this.flowT > 0) return;
    this.flowT = 0.25;
    const { w, h } = this.map;
    const dist = new Int16Array(w * h).fill(-1);
    const px = Math.floor(this.player.x / TILE), py = Math.floor(this.player.y / TILE);
    const q = [py * w + px];
    dist[q[0]] = 0;
    const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];
    for (let qi = 0; qi < q.length; qi++) {
      const i = q[qi];
      const x = i % w, y = (i / w) | 0;
      for (const [dx, dy] of dirs) {
        const nx = x + dx, ny = y + dy;
        if (solidBody(tileAt(this.map, nx, ny))) continue;
        if (dx && dy && (solidBody(tileAt(this.map, x + dx, y)) || solidBody(tileAt(this.map, x, y + dy)))) continue;
        const ni = ny * w + nx;
        if (dist[ni] !== -1) continue;
        dist[ni] = dist[i] + 1;
        q.push(ni);
      }
    }
    this.flow = dist;
  }

  updateMonsters(dt) {
    const p = this.player;
    const { w } = this.map;
    for (const m of this.monsters) {
      const T = MONSTER_TYPES[m.type];
      m.flash = Math.max(0, (m.flash || 0) - dt);
      m.atkCD = Math.max(0, (m.atkCD || 0) - dt);
      let tx = p.x, ty = p.y;
      const dPlayer = Math.hypot(p.x - m.x, p.y - m.y);
      if (dPlayer > TILE * 1.2 && this.flow) {
        const mx = Math.floor(m.x / TILE), my = Math.floor(m.y / TILE);
        const cur = this.flow[my * w + mx];
        let best = cur, bx = mx, by = my;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dy) continue;
          const nx = mx + dx, ny = my + dy;
          if (solidBody(tileAt(this.map, nx, ny))) continue;
          if (dx && dy && (solidBody(tileAt(this.map, mx + dx, my)) || solidBody(tileAt(this.map, mx, my + dy)))) continue;
          const d = this.flow[ny * w + nx];
          if (d >= 0 && (best < 0 || d < best)) { best = d; bx = nx; by = ny; }
        }
        if (bx !== mx || by !== my) { tx = (bx + 0.5) * TILE; ty = (by + 0.5) * TILE; }
      }
      let vx = tx - m.x, vy = ty - m.y;
      const l = Math.hypot(vx, vy) || 1;
      vx /= l; vy /= l;
      // 서로 겹치지 않도록 밀어내기
      for (const o of this.monsters) {
        if (o === m) continue;
        const dx = m.x - o.x, dy = m.y - o.y;
        const rr = T.r + MONSTER_TYPES[o.type].r;
        const d2 = dx * dx + dy * dy;
        if (d2 < rr * rr && d2 > 0.01) {
          const d = Math.sqrt(d2);
          vx += (dx / d) * 0.8; vy += (dy / d) * 0.8;
        }
      }
      const vl = Math.hypot(vx, vy) || 1;
      const speed = T.speed * (1 + this.wave * 0.03);
      if (dPlayer > T.r + PLAYER_R - 2 || p.vault) moveCircle(this.map, m, (vx / vl) * speed * dt, (vy / vl) * speed * dt, T.r);
      const targetAng = Math.atan2(p.y - m.y, p.x - m.x);
      m.ang += angDiff(targetAng, m.ang) * Math.min(1, dt * 8);

      if (dPlayer < T.r + PLAYER_R + 6 && m.atkCD <= 0 && p.inv <= 0 && !p.vault) {
        p.hp -= T.dmg;
        p.inv = 0.35;
        m.atkCD = 0.9;
        this.emit('hurt', p.x, p.y);
      }
    }
  }

  updatePickups(dt) {
    const p = this.player;
    // 주기적으로 필드에 아이템 생성
    this.itemT -= dt;
    if (this.itemT <= 0) {
      this.itemT = 10 + Math.random() * 6;
      if (this.pickups.filter((k) => k.kind >= ITEM_KIND_OFFSET).length < MAX_FIELD_ITEMS) this.spawnItem();
    }
    this.pickups = this.pickups.filter((k) => {
      k.life -= dt;
      if (k.life <= 0) return false;
      if ((k.x - p.x) ** 2 + (k.y - p.y) ** 2 > 34 * 34 || p.vault) return true;
      if (k.kind === 0) {
        if (p.hp >= 100) return true;
        p.hp = Math.min(100, p.hp + 25);
        this.emit('heal', k.x, k.y);
        return false;
      }
      const it = ITEMS[k.kind - ITEM_KIND_OFFSET];
      if (it.role === 'head') { p.headSkill = it.id; p.headCD = 0; }
      else if (it.role === 'legs') { p.legSkill = it.id; p.legCD = 0; }
      else { p.weapon = it.id; p.ammo = WEAPONS[it.id].mag; p.reloadT = 0; }
      this.emit('item', k.x, k.y, 0, k.kind - ITEM_KIND_OFFSET);
      return false;
    });
  }

  updateWaves(dt) {
    if (this.spawnQueue.length) {
      this.spawnT -= dt;
      if (this.spawnT <= 0) {
        this.spawnT = Math.max(0.25, 0.8 - this.wave * 0.04);
        const type = this.spawnQueue.shift();
        const p = this.player;
        const options = this.map.spawns.filter((s) => Math.hypot(s.x - p.x, s.y - p.y) > TILE * 5);
        const list = options.length ? options : this.map.spawns;
        const sp = list[Math.floor(Math.random() * list.length)];
        const T = MONSTER_TYPES[type];
        const hp = T.hp + Math.floor(this.wave / 4) * (type === 2 ? 4 : 1);
        this.monsters.push({
          id: this.nextId++, type, x: sp.x + (Math.random() - 0.5) * 10, y: sp.y + (Math.random() - 0.5) * 10,
          hp, maxHp: hp, ang: 0, atkCD: 0, flash: 0,
        });
      }
      return;
    }
    if (this.monsters.length) return;
    if (this.waveT > 0) { this.waveT -= dt; return; }
    this.wave++;
    this.waveT = 4;
    const n = 4 + this.wave * 3;
    const q = [];
    for (let i = 0; i < n; i++) {
      const r = Math.random();
      if (this.wave >= 3 && r < 0.1 + this.wave * 0.01) q.push(2);
      else if (this.wave >= 2 && r < 0.4) q.push(1);
      else q.push(0);
    }
    this.spawnQueue = q;
    this.spawnT = 0.5;
    this.emit('wave', this.player.x, this.player.y, this.wave);
  }

  // 네트워크 전송용 압축 스냅샷
  snapshot() {
    const p = this.player;
    const r = Math.round;
    return {
      t: r(this.t * 1000),
      p: [r(p.x), r(p.y), Math.max(0, r(p.hp)), r(p.head * 100), r(p.aim * 100), p.ammo,
        p.reloadT > 0 ? r(p.reloadT * 100) : 0,
        p.vault ? r(Math.min(1, p.vault.t / p.vault.dur) * 100) : 0,
        p.moveT > 0 ? (p.moveKind === 'roll' ? 2 : 1) : 0, p.inv > 0 ? 1 : 0, p.moving,
        p.weapon, p.headSkill, r(p.headCD * 10), p.legSkill, r(p.legCD * 10), p.spinT > 0 ? r((p.spinT / LEG_SKILLS.spin.dur) * 100) : 0],
      m: this.monsters.map((m) => [m.id, m.type, r(m.x), r(m.y), r(m.ang * 100), r((m.hp / m.maxHp) * 100), m.flash > 0 ? 1 : 0]),
      b: this.bullets.map((b) => [b.id, r(b.x), r(b.y), r(b.vx), r(b.vy)]),
      k: this.pickups.map((k) => [k.id, r(k.x), r(k.y), k.kind]),
      w: this.wave,
      wt: this.monsters.length || this.spawnQueue.length ? 0 : r(this.waveT * 10),
      ml: this.monsters.length + this.spawnQueue.length,
      s: this.score,
      kc: this.kills,
      o: this.over ? 1 : 0,
      fx: this.fx.slice(),
    };
  }
}

// 스냅샷 → 렌더링용 뷰 객체
export function decodeSnapshot(s) {
  const p = s.p;
  return {
    t: s.t,
    player: {
      x: p[0], y: p[1], hp: p[2], head: p[3] / 100, aim: p[4] / 100, ammo: p[5], reload: p[6] / 100,
      vault: p[7] / 100, dash: p[8], inv: p[9], moving: p[10],
      weapon: p[11] || 'pistol', headSkill: p[12] || 'explode', headCD: (p[13] || 0) / 10,
      legSkill: p[14] || 'dash', legCD: (p[15] || 0) / 10, spin: (p[16] || 0) / 100,
    },
    monsters: (s.m || []).map((m) => ({ id: m[0], type: m[1], x: m[2], y: m[3], ang: m[4] / 100, hp: m[5] / 100, flash: m[6] })),
    bullets: (s.b || []).map((b) => ({ id: b[0], x: b[1], y: b[2], vx: b[3], vy: b[4] })),
    pickups: (s.k || []).map((k) => ({ id: k[0], x: k[1], y: k[2], kind: k[3] || 0 })),
    wave: s.w, waveT: (s.wt || 0) / 10, left: s.ml || 0, score: s.s, kills: s.kc || 0, over: !!s.o,
    fx: s.fx || [],
  };
}

export const PLAYER_RADIUS = PLAYER_R;
export { MONSTER_TYPES, ITEM_KIND_OFFSET };
