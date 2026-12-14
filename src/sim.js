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
  // 스폰 지점이 벽 가장자리에 있으면 바닥으로 취급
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
const MAG = 12;
const MONSTER_TYPES = {
  // 0: 좀비, 1: 러너, 2: 브루트
  0: { r: 18, speed: 75, hp: 3, dmg: 10, score: 10 },
  1: { r: 15, speed: 150, hp: 1, dmg: 6, score: 15 },
  2: { r: 26, speed: 52, hp: 14, dmg: 25, score: 50 },
};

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
  if (dx && !circleHitsSolid(map, e.x + dx, e.y, r, solidBody)) e.x += dx;
  if (dy && !circleHitsSolid(map, e.x, e.y + dy, r, solidBody)) e.y += dy;
}

const angDiff = (a, b) => Math.atan2(Math.sin(a - b), Math.cos(a - b));

export class Sim {
  constructor() {
    this.map = parseMap();
    this.reset();
  }

  reset() {
    const s = this.map.start;
    this.player = {
      x: s.x, y: s.y, hp: 100, head: 0, aim: 0, ammo: MAG, reloadT: 0, fireCD: 0,
      dashT: 0, dashCD: 0, dashDir: null, vault: null, inv: 0, moving: 0,
    };
    this.monsters = [];
    this.bullets = [];
    this.pickups = [];
    this.wave = 0;
    this.waveT = 3; // 다음 웨이브까지 대기 시간
    this.spawnQueue = [];
    this.spawnT = 0;
    this.score = 0;
    this.kills = 0;
    this.over = false;
    this.t = 0;
    this.fx = [];
    this.fxId = this.fxId || 0; // 재시작해도 이펙트 id는 계속 증가
    this.nextId = 1;
    this.flow = null;
    this.flowT = 0;
    this.seen = { dash: 0, vault: 0, reload: 0 };
    this.seenInit = false;
  }

  emit(type, x, y, a = 0) {
    this.fx.push([++this.fxId, type, Math.round(x), Math.round(y), Math.round(a * 100)]);
    if (this.fx.length > 40) this.fx.shift();
  }

  // inputs: { head:{a}, hand:{a,f,r}, legs:{x,y,d,v} }
  step(dt, inputs) {
    if (this.over) return;
    this.t += dt;
    const p = this.player;
    const head = inputs.head || {}, hand = inputs.hand || {}, legs = inputs.legs || {};

    // 원샷 액션은 시퀀스 번호로 감지 (네트워크로 눌림 이벤트가 유실되지 않게)
    if (!this.seenInit) {
      this.seen = { dash: legs.d || 0, vault: legs.v || 0, reload: hand.r || 0 };
      this.seenInit = true;
    }
    const wantDash = (legs.d || 0) !== this.seen.dash;
    const wantVault = (legs.v || 0) !== this.seen.vault;
    const wantReload = (hand.r || 0) !== this.seen.reload;
    this.seen = { dash: legs.d || 0, vault: legs.v || 0, reload: hand.r || 0 };

    // ── 머리 ──
    if (typeof head.a === 'number') p.head = head.a;
    // ── 손 (조준) ──
    if (typeof hand.a === 'number') p.aim = hand.a;

    // ── 다리 ──
    let mx = legs.x || 0, my = legs.y || 0;
    const ml = Math.hypot(mx, my);
    if (ml > 1) { mx /= ml; my /= ml; }
    p.moving = ml > 0.1 ? 1 : 0;
    p.dashCD = Math.max(0, p.dashCD - dt);
    p.inv = Math.max(0, p.inv - dt);

    if (p.vault) {
      const v = p.vault;
      v.t += dt;
      const k = Math.min(1, v.t / v.dur);
      p.x = v.sx + (v.tx - v.sx) * k;
      p.y = v.sy + (v.ty - v.sy) * k;
      if (k >= 1) p.vault = null;
    } else {
      if (wantVault && ml > 0.1) this.tryVault(mx, my);
      if (!p.vault) {
        if (wantDash && p.dashCD <= 0 && ml > 0.1) {
          p.dashT = 0.16; p.dashCD = 1.6; p.dashDir = { x: mx, y: my }; p.inv = 0.25;
          this.emit('dash', p.x, p.y);
        }
        let vx, vy;
        if (p.dashT > 0) {
          p.dashT -= dt;
          vx = p.dashDir.x * 620; vy = p.dashDir.y * 620;
        } else {
          vx = mx * 210; vy = my * 210;
        }
        moveCircle(this.map, p, vx * dt, vy * dt, PLAYER_R);
      }
    }

    // ── 손 (사격) ──
    p.fireCD = Math.max(0, p.fireCD - dt);
    if (p.reloadT > 0) {
      p.reloadT -= dt;
      if (p.reloadT <= 0) { p.ammo = MAG; this.emit('reloaded', p.x, p.y); }
    } else if (wantReload && p.ammo < MAG) {
      p.reloadT = 1.3; this.emit('reload', p.x, p.y);
    }
    if (hand.f && p.fireCD <= 0 && p.reloadT <= 0 && !p.vault) {
      if (p.ammo > 0) {
        p.ammo--;
        p.fireCD = 0.13;
        const a = p.aim + (Math.random() - 0.5) * 0.06;
        const ca = Math.cos(p.aim), sa = Math.sin(p.aim);
        // 스프라이트의 총구 위치 (오른쪽을 바라보는 스프라이트 기준)
        const bx = p.x + ca * 30 - sa * 10, by = p.y + sa * 30 + ca * 10;
        this.bullets.push({ id: this.nextId++, x: bx, y: by, vx: Math.cos(a) * 950, vy: Math.sin(a) * 950, life: 0.9 });
        this.emit('shot', bx, by, p.aim);
        if (p.ammo === 0) { p.reloadT = 1.3; this.emit('reload', p.x, p.y); }
      } else {
        p.fireCD = 0.3;
        this.emit('empty', p.x, p.y);
      }
    }

    this.updateBullets(dt);
    this.updateFlow(dt);
    this.updateMonsters(dt);
    this.updatePickups();
    this.updateWaves(dt);

    if (p.hp <= 0) {
      p.hp = 0;
      this.over = true;
      this.emit('dead', p.x, p.y);
    }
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
          const r = MONSTER_TYPES[m.type].r + 4;
          if ((m.x - b.x) ** 2 + (m.y - b.y) ** 2 < r * r) {
            m.hp -= 1;
            m.flash = 0.1;
            const bl = Math.hypot(b.vx, b.vy);
            const kb = m.type === 2 ? 4 : 12;
            moveCircle(this.map, m, (b.vx / bl) * kb, (b.vy / bl) * kb, MONSTER_TYPES[m.type].r);
            this.emit('hit', b.x, b.y);
            alive = false;
            break;
          }
        }
      }
      if (alive) out.push(b);
    }
    this.bullets = out;

    const alive = [];
    for (const m of this.monsters) {
      if (m.hp <= 0) {
        const T = MONSTER_TYPES[m.type];
        this.score += T.score;
        this.kills++;
        this.emit('kill', m.x, m.y, m.type);
        const dropChance = m.type === 2 ? 0.6 : 0.07;
        if (Math.random() < dropChance) this.pickups.push({ id: this.nextId++, x: m.x, y: m.y, kind: 0 });
      } else alive.push(m);
    }
    this.monsters = alive;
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

  updatePickups() {
    const p = this.player;
    this.pickups = this.pickups.filter((k) => {
      if ((k.x - p.x) ** 2 + (k.y - p.y) ** 2 < 34 * 34 && p.hp < 100) {
        p.hp = Math.min(100, p.hp + 25);
        this.emit('heal', k.x, k.y);
        return false;
      }
      return true;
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
        const sp = (options.length ? options : this.map.spawns)[Math.floor(Math.random() * (options.length || this.map.spawns.length))];
        const T = MONSTER_TYPES[type];
        this.monsters.push({
          id: this.nextId++, type, x: sp.x + (Math.random() - 0.5) * 10, y: sp.y + (Math.random() - 0.5) * 10,
          hp: T.hp + Math.floor(this.wave / 4) * (type === 2 ? 4 : 1), maxHp: 0, ang: 0, atkCD: 0, flash: 0,
        });
        const m = this.monsters[this.monsters.length - 1];
        m.maxHp = m.hp;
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
        p.dashT > 0 ? 1 : 0, p.inv > 0 ? 1 : 0, p.moving],
      m: this.monsters.map((m) => [m.id, m.type, r(m.x), r(m.y), r(m.ang * 100), r((m.hp / m.maxHp) * 100), m.flash > 0 ? 1 : 0]),
      b: this.bullets.map((b) => [b.id, r(b.x), r(b.y), r(b.vx), r(b.vy)]),
      k: this.pickups.map((k) => [k.id, r(k.x), r(k.y)]),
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
    },
    monsters: (s.m || []).map((m) => ({ id: m[0], type: m[1], x: m[2], y: m[3], ang: m[4] / 100, hp: m[5] / 100, flash: m[6] })),
    bullets: (s.b || []).map((b) => ({ id: b[0], x: b[1], y: b[2], vx: b[3], vy: b[4] })),
    pickups: (s.k || []).map((k) => ({ id: k[0], x: k[1], y: k[2] })),
    wave: s.w, waveT: (s.wt || 0) / 10, left: s.ml || 0, score: s.s, kills: s.kc || 0, over: !!s.o,
    fx: s.fx || [],
  };
}

export const MAG_SIZE = MAG;
export const PLAYER_RADIUS = PLAYER_R;
export { MONSTER_TYPES };
