import { TILE, T_WALL, T_CRATE, tileAt, itemInfo, ITEM_KIND_OFFSET } from './sim.js';

const ROLE_COLORS = { head: '#ffd84a', hand: '#ff6a5a', legs: '#5ad1ff' };

export const VIEW_FOV = (100 * Math.PI) / 180;
export const VIEW_RANGE = 560;
export const PERIPHERAL_R = 95;

const ASSET_LIST = { tiles: 'assets/tiles.png', player: 'assets/player.png', zombie: 'assets/zombie.png', runner: 'assets/runner.png', brute: 'assets/brute.png' };

export async function loadAssets() {
  const out = {};
  await Promise.all(Object.entries(ASSET_LIST).map(([k, src]) => new Promise((res, rej) => {
    const img = new Image();
    img.onload = () => { out[k] = img; res(); };
    img.onerror = () => rej(new Error('asset load failed: ' + src));
    img.src = src;
  })));
  return out;
}

function hash(x, y) {
  let h = x * 374761393 + y * 668265263;
  h = (h ^ (h >>> 13)) * 1274126177;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return c;
}

export class Renderer {
  constructor(canvas, map, assets) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.map = map;
    this.A = assets;
    this.particles = [];
    this.effects = [];
    this.shake = 0;
    this.hurtFlash = 0;
    this.muzzle = 0;
    this.worldCanvas = this.buildWorld();
    this.terrain = makeCanvas(1, 1);
    this.vis = makeCanvas(1, 1);
    this.mask = makeCanvas(1, 1);
    this.cam = { x: map.start.x, y: map.start.y };
    this.resize();
  }

  resize() {
    const w = window.innerWidth, h = window.innerHeight;
    for (const c of [this.canvas, this.terrain, this.vis, this.mask]) { c.width = w; c.height = h; }
    this.W = w; this.H = h;
  }

  // 맵 전체를 한 장의 캔버스로 미리 그려둠 (Kenney Topdown Shooter 타일시트)
  buildWorld() {
    const { w, h } = this.map;
    const c = makeCanvas(w * TILE, h * TILE);
    const g = c.getContext('2d');
    const ts = this.A.tiles;
    const tile = (col, row, x, y) => g.drawImage(ts, col * 64, row * 64, 64, 64, x * TILE, y * TILE, TILE, TILE);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const r = hash(x, y);
        // 바닥: 잔디 + 흙 패치
        const dirt = hash(Math.floor(x / 3), Math.floor(y / 3)) < 0.22;
        if (dirt) tile(4 + (r < 0.5 ? 0 : 1), 0, x, y);
        else tile(Math.floor(r * 4), 0, x, y);
      }
    }
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const t = tileAt(this.map, x, y);
        if (t === T_WALL) {
          tile(0, 10, x, y);
          // 바닥과 맞닿은 면에 그림자/테두리를 그려 높이감 표현
          g.fillStyle = 'rgba(0,0,0,0.35)';
          if (tileAt(this.map, x, y + 1) !== T_WALL) g.fillRect(x * TILE, (y + 1) * TILE, TILE, 12);
          if (tileAt(this.map, x + 1, y) !== T_WALL) g.fillRect((x + 1) * TILE, y * TILE + 6, 8, TILE);
          g.fillStyle = '#4e6168';
          if (tileAt(this.map, x, y + 1) !== T_WALL) g.fillRect(x * TILE, (y + 1) * TILE - 6, TILE, 6);
          if (tileAt(this.map, x, y - 1) !== T_WALL) g.fillRect(x * TILE, y * TILE, TILE, 3);
          if (tileAt(this.map, x - 1, y) !== T_WALL) g.fillRect(x * TILE, y * TILE, 3, TILE);
          if (tileAt(this.map, x + 1, y) !== T_WALL) g.fillRect((x + 1) * TILE - 3, y * TILE, 3, TILE);
        } else if (t === T_CRATE) {
          g.fillStyle = 'rgba(0,0,0,0.3)';
          g.fillRect(x * TILE + 8, y * TILE + 12, TILE - 8, TILE - 8);
          tile(20, 4, x, y);
        }
      }
    }
    // 스폰 지점 표시
    for (const s of this.map.spawns) {
      g.fillStyle = 'rgba(80,0,0,0.35)';
      g.beginPath(); g.arc(s.x, s.y, 26, 0, Math.PI * 2); g.fill();
    }
    return c;
  }

  addDecal(x, y, size) {
    const g = this.worldCanvas.getContext('2d');
    g.fillStyle = 'rgba(110,10,10,0.55)';
    for (let i = 0; i < 6; i++) {
      const a = Math.random() * Math.PI * 2, d = Math.random() * size;
      g.beginPath(); g.arc(x + Math.cos(a) * d, y + Math.sin(a) * d, 3 + Math.random() * size * 0.5, 0, Math.PI * 2); g.fill();
    }
  }

  onFx(f) {
    const [, type, x, y, a, extra] = f;
    const P = this.particles;
    const burst = (n, color, speed, life, size) => {
      for (let i = 0; i < n; i++) {
        const ang = Math.random() * Math.PI * 2, s = speed * (0.3 + Math.random());
        P.push({ x, y, vx: Math.cos(ang) * s, vy: Math.sin(ang) * s, life, max: life, color, size });
      }
    };
    switch (type) {
      case 'shot': this.muzzle = 0.06; this.shake = Math.max(this.shake, 2.5); break;
      case 'shotgun': this.muzzle = 0.1; this.shake = Math.max(this.shake, 7); break;
      case 'explode':
        this.effects.push({ type: 'explode', x, y, r: extra || 120, t: 0, max: 0.55 });
        burst(34, '#ffb347', 320, 0.6, 5);
        burst(14, '#555', 140, 0.9, 7);
        this.shake = Math.max(this.shake, 14);
        this.addScorch(x, y, (extra || 120) * 0.6);
        break;
      case 'laser':
        this.effects.push({ type: 'laser', x, y, a: a / 100, len: extra, t: 0, max: 0.4 });
        this.shake = Math.max(this.shake, 6);
        break;
      case 'spin':
        this.effects.push({ type: 'ring', x, y, r: 110, t: 0, max: 0.35, color: '90,209,255' });
        burst(18, 'rgba(180,230,255,0.9)', 260, 0.35, 4);
        this.shake = Math.max(this.shake, 6);
        break;
      case 'roll': burst(8, 'rgba(220,200,160,0.8)', 70, 0.35, 4); break;
      case 'item': {
        const info = itemInfo(extra);
        burst(20, ROLE_COLORS[info.role], 180, 0.6, 4);
        this.effects.push({ type: 'ring', x, y, r: 60, t: 0, max: 0.4, color: info.role === 'head' ? '255,216,74' : info.role === 'hand' ? '255,106,90' : '90,209,255' });
        break;
      }
      case 'spark': burst(5, '#ffd27a', 160, 0.2, 2); break;
      case 'hit': burst(7, '#b3121b', 140, 0.35, 3); break;
      case 'kill': burst(16, '#8a0d14', 200, 0.5, 4); this.addDecal(x, y, a === 200 ? 26 : 16); break;
      case 'hurt': this.hurtFlash = 0.35; this.shake = 9; break;
      case 'heal': burst(12, '#5dff8a', 90, 0.6, 3); break;
      case 'dash': case 'vault': burst(10, 'rgba(220,200,160,0.8)', 80, 0.4, 4); break;
      case 'dead': burst(30, '#8a0d14', 260, 1, 5); this.shake = 14; break;
      default: break;
    }
  }

  addScorch(x, y, r) {
    const g = this.worldCanvas.getContext('2d');
    const gr = g.createRadialGradient(x, y, 0, x, y, r);
    gr.addColorStop(0, 'rgba(20,15,10,0.55)');
    gr.addColorStop(1, 'rgba(20,15,10,0)');
    g.fillStyle = gr;
    g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill();
  }

  drawEffects(g, dt) {
    const out = [];
    for (const e of this.effects) {
      e.t += dt;
      if (e.t >= e.max) continue;
      const k = e.t / e.max;
      if (e.type === 'explode') {
        const r = e.r * (0.3 + 0.7 * Math.sqrt(k));
        const gr = g.createRadialGradient(e.x, e.y, 0, e.x, e.y, r);
        gr.addColorStop(0, `rgba(255,250,200,${0.9 * (1 - k)})`);
        gr.addColorStop(0.4, `rgba(255,160,40,${0.8 * (1 - k)})`);
        gr.addColorStop(1, 'rgba(200,40,0,0)');
        g.fillStyle = gr;
        g.beginPath(); g.arc(e.x, e.y, r, 0, Math.PI * 2); g.fill();
        g.strokeStyle = `rgba(255,220,150,${1 - k})`;
        g.lineWidth = 4 * (1 - k) + 1;
        g.beginPath(); g.arc(e.x, e.y, e.r * k * 1.1, 0, Math.PI * 2); g.stroke();
      } else if (e.type === 'laser') {
        const x2 = e.x + Math.cos(e.a) * e.len, y2 = e.y + Math.sin(e.a) * e.len;
        g.lineCap = 'round';
        g.strokeStyle = `rgba(120,220,255,${0.5 * (1 - k)})`;
        g.lineWidth = 26 * (1 - k * 0.6);
        g.beginPath(); g.moveTo(e.x, e.y); g.lineTo(x2, y2); g.stroke();
        g.strokeStyle = `rgba(240,255,255,${1 - k})`;
        g.lineWidth = 7 * (1 - k * 0.6);
        g.beginPath(); g.moveTo(e.x, e.y); g.lineTo(x2, y2); g.stroke();
      } else if (e.type === 'ring') {
        g.strokeStyle = `rgba(${e.color},${1 - k})`;
        g.lineWidth = 6 * (1 - k) + 1;
        g.beginPath(); g.arc(e.x, e.y, e.r * (0.4 + 0.6 * k), 0, Math.PI * 2); g.stroke();
      }
      out.push(e);
    }
    this.effects = out;
  }

  // 머리 스킬 조준 미리보기 (머리 담당에게만)
  drawSkillPreview(g, p, aimA, skill, time) {
    const ca = Math.cos(aimA), sa = Math.sin(aimA);
    g.save();
    g.setLineDash([8, 8]);
    g.lineDashOffset = -time * 30;
    if (skill === 'laser') {
      g.strokeStyle = 'rgba(140,230,255,0.35)';
      g.lineWidth = 2;
      g.beginPath(); g.moveTo(p.x + ca * 30, p.y + sa * 30); g.lineTo(p.x + ca * 700, p.y + sa * 700); g.stroke();
    } else {
      g.strokeStyle = 'rgba(255,190,80,0.45)';
      g.lineWidth = 2;
      g.beginPath(); g.arc(p.x + ca * 280, p.y + sa * 280, 125, 0, Math.PI * 2); g.stroke();
    }
    g.restore();
  }

  worldToScreen(x, y) {
    return { x: x - this.cam.x + this.W / 2, y: y - this.cam.y + this.H / 2 };
  }

  // 머리 방향 시야(부채꼴) 다각형: 벽에 막히는 레이캐스트
  visibilityPolygon(ex, ey, dir) {
    const pts = [];
    const N = 96;
    const step = 6;
    for (let i = 0; i <= N; i++) {
      const a = dir - VIEW_FOV / 2 + (VIEW_FOV * i) / N;
      const ca = Math.cos(a), sa = Math.sin(a);
      let d = 0;
      while (d < VIEW_RANGE) {
        d += step;
        const x = ex + ca * d, y = ey + sa * d;
        if (tileAt(this.map, Math.floor(x / TILE), Math.floor(y / TILE)) === T_WALL) { d += 10; break; }
      }
      d = Math.min(d, VIEW_RANGE);
      pts.push(ex + ca * d, ey + sa * d);
    }
    return pts;
  }

  render(view, dt, opts) {
    const { ctx, W, H } = this;
    const p = view.player;
    // 카메라
    this.cam.x += (p.x - this.cam.x) * Math.min(1, dt * 12);
    this.cam.y += (p.y - this.cam.y) * Math.min(1, dt * 12);
    this.shake = Math.max(0, this.shake - dt * 30);
    const sx = (Math.random() - 0.5) * this.shake, sy = (Math.random() - 0.5) * this.shake;
    const ox = Math.round(W / 2 - this.cam.x + sx), oy = Math.round(H / 2 - this.cam.y + sy);
    this.ox = ox; this.oy = oy;

    const headA = opts.headAngle ?? p.head;
    const aimA = opts.aimAngle ?? p.aim;

    // 1) 지형
    const tg = this.terrain.getContext('2d');
    tg.fillStyle = '#05070c';
    tg.fillRect(0, 0, W, H);
    tg.drawImage(this.worldCanvas, ox, oy);

    // 2) 시야 마스크
    const mg = this.mask.getContext('2d');
    mg.clearRect(0, 0, W, H);
    const poly = this.visibilityPolygon(p.x, p.y, headA);
    mg.save();
    mg.translate(ox, oy);
    mg.filter = 'blur(6px)';
    const grad = mg.createRadialGradient(p.x, p.y, 0, p.x, p.y, VIEW_RANGE);
    grad.addColorStop(0, 'rgba(255,255,255,1)');
    grad.addColorStop(0.7, 'rgba(255,255,255,0.95)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    mg.fillStyle = grad;
    mg.beginPath();
    mg.moveTo(p.x, p.y);
    for (let i = 0; i < poly.length; i += 2) mg.lineTo(poly[i], poly[i + 1]);
    mg.closePath();
    mg.fill();
    const g2 = mg.createRadialGradient(p.x, p.y, 0, p.x, p.y, PERIPHERAL_R);
    g2.addColorStop(0, 'rgba(255,255,255,0.9)');
    g2.addColorStop(0.6, 'rgba(255,255,255,0.6)');
    g2.addColorStop(1, 'rgba(255,255,255,0)');
    mg.fillStyle = g2;
    mg.beginPath(); mg.arc(p.x, p.y, PERIPHERAL_R, 0, Math.PI * 2); mg.fill();
    mg.restore();

    // 3) 시야 안 레이어: 선명한 지형 + 몬스터 + 아이템 + 파티클
    const vg = this.vis.getContext('2d');
    vg.globalCompositeOperation = 'source-over';
    vg.clearRect(0, 0, W, H);
    vg.drawImage(this.terrain, 0, 0);
    vg.save();
    vg.translate(ox, oy);
    this.drawPickups(vg, view.pickups, opts.time, opts.showItems);
    this.drawMonsters(vg, view.monsters);
    this.drawParticles(vg, dt);
    vg.restore();
    vg.globalCompositeOperation = 'destination-in';
    vg.drawImage(this.mask, 0, 0);
    vg.globalCompositeOperation = 'source-over';

    // 4) 합성: 흐릿하고 어두운 바깥 + 시야 안쪽
    ctx.save();
    ctx.filter = 'blur(3px) grayscale(0.6)';
    ctx.drawImage(this.terrain, 0, 0);
    ctx.restore();
    ctx.fillStyle = 'rgba(4,6,12,0.82)';
    ctx.fillRect(0, 0, W, H);
    ctx.drawImage(this.vis, 0, 0);

    // 5) 플레이어/총알/레이저 (항상 보임)
    ctx.save();
    ctx.translate(ox, oy);
    this.drawBullets(ctx, view.bullets);
    if (opts.showItems && p.headCD <= 0) this.drawSkillPreview(ctx, p, aimA, p.headSkill, opts.time);
    this.drawPlayer(ctx, p, headA, aimA, opts);
    this.drawEffects(ctx, dt);
    ctx.restore();

    // 6) 피격 화면 효과
    if (this.hurtFlash > 0) {
      this.hurtFlash -= dt;
      ctx.fillStyle = `rgba(200,0,0,${Math.max(0, this.hurtFlash) * 0.8})`;
      ctx.fillRect(0, 0, W, H);
    }
    if (p.hp < 30 && !view.over) {
      const v = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.3, W / 2, H / 2, Math.max(W, H) * 0.7);
      v.addColorStop(0, 'rgba(120,0,0,0)');
      v.addColorStop(1, `rgba(120,0,0,${0.35 + Math.sin(opts.time * 6) * 0.12})`);
      ctx.fillStyle = v;
      ctx.fillRect(0, 0, W, H);
    }
  }

  drawPickups(g, pickups, time, showItems) {
    for (const k of pickups) {
      if (k.kind >= ITEM_KIND_OFFSET) {
        // 장비 아이템: 머리 담당만 볼 수 있음
        if (!showItems) continue;
        const info = itemInfo(k.kind - ITEM_KIND_OFFSET);
        const bob = Math.sin(time * 3 + k.id) * 3;
        const col = ROLE_COLORS[info.role];
        g.save();
        g.translate(k.x, k.y + bob);
        g.shadowColor = col;
        g.shadowBlur = 18;
        g.fillStyle = 'rgba(10,12,20,0.85)';
        g.beginPath(); g.arc(0, 0, 17, 0, Math.PI * 2); g.fill();
        g.shadowBlur = 0;
        g.strokeStyle = col;
        g.lineWidth = 3;
        g.beginPath(); g.arc(0, 0, 17 + Math.sin(time * 6) * 2, 0, Math.PI * 2); g.stroke();
        g.font = '18px sans-serif';
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        g.fillText(info.icon, 0, 1);
        g.font = 'bold 11px sans-serif';
        g.fillStyle = col;
        g.fillText(info.name, 0, 30);
        g.restore();
        continue;
      }
      const bob = Math.sin(time * 4 + k.id) * 3;
      g.save();
      g.translate(k.x, k.y + bob);
      g.fillStyle = 'rgba(0,0,0,0.3)';
      g.beginPath(); g.ellipse(0, 14 - bob, 12, 5, 0, 0, Math.PI * 2); g.fill();
      g.fillStyle = '#f4f4f4';
      g.fillRect(-12, -10, 24, 20);
      g.fillStyle = '#e02a2a';
      g.fillRect(-3, -7, 6, 14);
      g.fillRect(-8, -2, 16, 4);
      g.restore();
    }
  }

  drawMonsters(g, monsters) {
    for (const m of monsters) {
      const img = m.type === 2 ? this.A.brute : m.type === 1 ? this.A.runner : this.A.zombie;
      const sc = m.type === 2 ? 1.45 : m.type === 1 ? 0.95 : 1.05;
      g.save();
      g.translate(m.x, m.y);
      g.fillStyle = 'rgba(0,0,0,0.3)';
      g.beginPath(); g.ellipse(3, 5, 20 * sc, 16 * sc, 0, 0, Math.PI * 2); g.fill();
      g.rotate(m.ang);
      if (m.flash) g.filter = 'brightness(3)';
      else if (m.type === 1) g.filter = 'hue-rotate(-40deg) saturate(2) brightness(0.9)';
      g.drawImage(img, (-img.width / 2) * sc, (-img.height / 2) * sc, img.width * sc, img.height * sc);
      g.restore();
      if (m.hp < 1) {
        g.fillStyle = 'rgba(0,0,0,0.6)';
        g.fillRect(m.x - 18, m.y - 34, 36, 5);
        g.fillStyle = '#e33';
        g.fillRect(m.x - 18, m.y - 34, 36 * Math.max(0, m.hp), 5);
      }
    }
  }

  drawBullets(g, bullets) {
    g.lineCap = 'round';
    for (const b of bullets) {
      const l = Math.hypot(b.vx, b.vy) || 1;
      g.strokeStyle = 'rgba(255,220,120,0.95)';
      g.lineWidth = 3;
      g.beginPath();
      g.moveTo(b.x, b.y);
      g.lineTo(b.x - (b.vx / l) * 18, b.y - (b.vy / l) * 18);
      g.stroke();
    }
  }

  drawParticles(g, dt) {
    const out = [];
    for (const q of this.particles) {
      q.life -= dt;
      if (q.life <= 0) continue;
      q.x += q.vx * dt; q.y += q.vy * dt;
      q.vx *= 0.9; q.vy *= 0.9;
      g.globalAlpha = Math.max(0, q.life / q.max);
      g.fillStyle = q.color;
      g.fillRect(q.x - q.size / 2, q.y - q.size / 2, q.size, q.size);
      out.push(q);
    }
    g.globalAlpha = 1;
    this.particles = out;
  }

  drawPlayer(g, p, headA, aimA, opts) {
    const vaultH = p.vault > 0 ? Math.sin(Math.PI * p.vault) : 0;
    const sc = 1 + vaultH * 0.35;
    // 그림자
    g.fillStyle = 'rgba(0,0,0,0.35)';
    g.beginPath(); g.ellipse(p.x + 3 + vaultH * 10, p.y + 5 + vaultH * 14, 20, 16, 0, 0, Math.PI * 2); g.fill();

    // 다리: 걷는 애니메이션 (발 두 개)
    if (p.moving && !p.vault) {
      const ph = Math.sin(opts.time * 16);
      g.save();
      g.translate(p.x, p.y);
      g.rotate(opts.moveAngle ?? aimA);
      g.fillStyle = '#3d3326';
      g.beginPath(); g.ellipse(ph * 9, -8, 7, 5, 0, 0, Math.PI * 2); g.fill();
      g.beginPath(); g.ellipse(-ph * 9, 8, 7, 5, 0, 0, Math.PI * 2); g.fill();
      g.restore();
    }

    // 손: 레이저 조준선
    const ca = Math.cos(aimA), sa = Math.sin(aimA);
    const mx = p.x + ca * 30 - sa * 10, my = p.y + sa * 30 + ca * 10;
    const lg = g.createLinearGradient(mx, my, mx + ca * 420, my + sa * 420);
    lg.addColorStop(0, 'rgba(255,40,40,0.55)');
    lg.addColorStop(1, 'rgba(255,40,40,0)');
    g.strokeStyle = lg;
    g.lineWidth = 1.5;
    g.beginPath(); g.moveTo(mx, my); g.lineTo(mx + ca * 420, my + sa * 420); g.stroke();

    // 몸통 (총을 든 방향 = 손 담당의 조준 방향)
    g.save();
    g.translate(p.x, p.y);
    let bodyA = aimA;
    if (p.dash === 2) bodyA += opts.time * 25; // 구르기
    if (p.spin > 0) bodyA += (1 - p.spin) * Math.PI * 4; // 회전 공격 (두 바퀴)
    g.rotate(bodyA);
    g.scale(sc, sc);
    if (p.inv && !p.dash && !p.vault && Math.floor(opts.time * 20) % 2) g.globalAlpha = 0.5;
    if (p.dash) g.filter = 'brightness(1.6)';
    const img = this.A.player;
    g.drawImage(img, -img.width / 2 + 4, -img.height / 2);
    g.restore();

    // 총구 화염
    if (this.muzzle > 0) {
      this.muzzle -= 1 / 60;
      g.save();
      g.translate(mx + ca * 8, my + sa * 8);
      g.rotate(aimA);
      g.fillStyle = 'rgba(255,230,140,0.95)';
      g.beginPath(); g.moveTo(0, -6); g.lineTo(18, 0); g.lineTo(0, 6); g.closePath(); g.fill();
      g.restore();
    }

    // 머리: 바라보는 방향 표시
    g.save();
    g.translate(p.x, p.y);
    g.rotate(headA);
    g.strokeStyle = 'rgba(255,230,90,0.9)';
    g.lineWidth = 3;
    g.beginPath(); g.arc(0, 0, 28, -VIEW_FOV / 2 * 0.5, VIEW_FOV / 2 * 0.5); g.stroke();
    g.fillStyle = 'rgba(255,230,90,0.95)';
    g.beginPath(); g.moveTo(36, 0); g.lineTo(28, -5); g.lineTo(28, 5); g.closePath(); g.fill();
    g.restore();
  }
}
