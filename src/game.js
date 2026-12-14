// 게임 세션: 호스트는 시뮬레이션을 돌리고 상태를 전송, 나머지는 입력만 전송하고 상태를 보간해서 그림
import { Sim, decodeSnapshot, parseMap, itemInfo } from './sim.js';
import { Renderer } from './render.js';
import { LocalInput } from './input.js';
import { playSfx } from './audio.js';

const SEND_INTERVAL = 1000 / 15; // 상태 전송 주기
const INPUT_INTERVAL = 1000 / 20; // 입력 전송 주기
const INTERP_DELAY = 120;

const lerp = (a, b, k) => a + (b - a) * k;
const lerpAngle = (a, b, k) => a + Math.atan2(Math.sin(b - a), Math.cos(b - a)) * k;

export const ROLE_INFO = {
  head: { name: '머리', icon: '👁️', color: '#ffd84a', desc: '360° 시야 담당. 바라보는 방향만 밝게 보입니다.', keys: '마우스: 바라보기 · 우클릭/Q: 스킬(손 조준 방향)' },
  hand: { name: '손', icon: '✋', color: '#ff6a5a', desc: '총기 담당. 조준하고 쏩니다.', keys: '마우스: 조준 · 클릭: 발사 · R: 재장전' },
  legs: { name: '다리', icon: '🦵', color: '#5ad1ff', desc: '이동 담당. 달리고 피하고 장애물을 넘습니다.', keys: 'WASD: 이동 · Shift: 이동기 · Space: 상자 넘기' },
};

export class GameSession {
  // opts: { canvas, assets, net, isHost, myId, assign, names, hud, onExit }
  constructor(opts) {
    Object.assign(this, opts);
    this.map = parseMap();
    this.renderer = new Renderer(this.canvas, this.map, this.assets);
    this.input = new LocalInput(this.canvas);
    this.remoteInputs = {};
    this.buffer = [];
    this.offset = null;
    this.lastFx = -1;
    this.lastSend = 0;
    this.lastInputSend = 0;
    this.lastInputStr = {};
    this.time = 0;
    this.acc = 0;
    this.prevPos = null;
    this.moveAngle = 0;
    this.unsubs = [];
    this.running = true;
    this.view = null;
    this.over = false;

    if (this.isHost) {
      this.sim = new Sim();
      if (this.net) this.unsubs.push(this.net.watchInputs((v) => { this.remoteInputs = v; }));
    } else {
      this.unsubs.push(this.net.watchState((s) => this.onState(s)));
    }

    this.onResize = () => this.renderer.resize();
    window.addEventListener('resize', this.onResize);
    this.last = performance.now();
    this.raf = requestAnimationFrame((t) => this.frame(t));
  }

  get myRoles() {
    const s = new Set();
    for (const r of ['head', 'hand', 'legs']) if (this.assign && this.assign[r] === this.myId) s.add(r);
    return s;
  }

  setAssign(assign) { this.assign = assign; }

  restart() {
    if (this.isHost) { this.sim.reset(); this.over = false; }
  }

  onState(s) {
    const now = performance.now();
    const last = this.buffer[this.buffer.length - 1];
    if (last && s.t < last.t) { this.buffer = []; this.offset = null; } // 재시작
    const est = now - s.t;
    this.offset = this.offset == null ? est : Math.min(est, this.offset + (est - this.offset) * 0.05);
    // 네트워크 지연이 줄어든 경우 즉시 반영, 늘어난 경우 천천히 반영
    if (est < this.offset) this.offset = est;
    this.buffer.push(decodeSnapshot(s));
    if (this.buffer.length > 30) this.buffer.shift();
  }

  interpolatedView(now) {
    const B = this.buffer;
    if (!B.length) return null;
    const rt = now - this.offset - INTERP_DELAY;
    let a = B[0], b = B[0];
    if (rt >= B[B.length - 1].t) { a = b = B[B.length - 1]; } else {
      for (let i = B.length - 1; i > 0; i--) {
        if (B[i - 1].t <= rt) { a = B[i - 1]; b = B[i]; break; }
      }
    }
    const k = b.t > a.t ? Math.max(0, Math.min(1, (rt - a.t) / (b.t - a.t))) : 1;
    const pa = a.player, pb = b.player;
    const player = {
      ...pb,
      x: lerp(pa.x, pb.x, k), y: lerp(pa.y, pb.y, k),
      head: lerpAngle(pa.head, pb.head, k), aim: lerpAngle(pa.aim, pb.aim, k),
      vault: pb.vault && pa.vault ? lerp(pa.vault, pb.vault, k) : pb.vault,
    };
    const prevM = new Map(a.monsters.map((m) => [m.id, m]));
    const monsters = b.monsters.map((m) => {
      const o = prevM.get(m.id);
      if (!o) return m;
      return { ...m, x: lerp(o.x, m.x, k), y: lerp(o.y, m.y, k), ang: lerpAngle(o.ang, m.ang, k) };
    });
    const dtB = (rt - b.t) / 1000;
    const bullets = b.bullets.map((q) => ({ ...q, x: q.x + q.vx * dtB, y: q.y + q.vy * dtB }));
    // 이펙트는 가장 최신 스냅샷 기준으로 즉시 처리
    const latest = B[B.length - 1];
    return { ...b, player, monsters, bullets, fx: latest.fx, over: latest.over, score: latest.score, wave: latest.wave, waveT: latest.waveT, left: latest.left, kills: latest.kills };
  }

  frame(t) {
    if (!this.running) return;
    const dt = Math.min(0.05, (t - this.last) / 1000);
    this.last = t;
    this.time += dt;

    // 내 입력 만들기 (렌더링된 캐릭터 화면 좌표 기준)
    const r = this.renderer;
    const ps = this.view ? r.worldToScreen(this.view.player.x, this.view.player.y) : { x: r.W / 2, y: r.H / 2 };
    const roles = this.myRoles;
    const mine = this.input.build(roles, ps);

    let view;
    if (this.isHost) {
      const inputs = { ...this.remoteInputs };
      for (const k of Object.keys(mine)) inputs[k] = mine[k];
      this.acc += dt;
      const STEP = 1 / 60;
      while (this.acc >= STEP) { this.sim.step(STEP, inputs); this.acc -= STEP; }
      const snap = this.sim.snapshot();
      if (this.net && t - this.lastSend > SEND_INTERVAL) {
        this.lastSend = t;
        this.net.sendState(snap).catch((e) => console.warn('sendState', e));
      }
      view = decodeSnapshot(snap);
    } else {
      if (t - this.lastInputSend > INPUT_INTERVAL) {
        this.lastInputSend = t;
        for (const role of Object.keys(mine)) {
          const str = JSON.stringify(mine[role]);
          if (str !== this.lastInputStr[role]) {
            this.lastInputStr[role] = str;
            this.net.sendInput(role, mine[role]).catch((e) => console.warn('sendInput', e));
          }
        }
      }
      view = this.interpolatedView(t);
    }

    if (!view) {
      this.hud.waiting(true);
      this.raf = requestAnimationFrame((x) => this.frame(x));
      return;
    }
    this.hud.waiting(false);
    this.view = view;

    // 이펙트/사운드
    const fx = view.fx || [];
    if (this.lastFx < 0) this.lastFx = fx.length ? fx[fx.length - 1][0] : 0;
    for (const f of fx) {
      if (f[0] > this.lastFx) {
        this.lastFx = f[0];
        r.onFx(f);
        if (f[1] !== 'spark' || Math.random() < 0.5) playSfx(f[1], f[4]);
        if (f[1] === 'wave') this.hud.banner(`WAVE ${Math.round(f[4] / 100)}`);
        if (f[1] === 'item') {
          const info = itemInfo(f[5]);
          this.hud.banner(`${ROLE_INFO[info.role].icon} ${ROLE_INFO[info.role].name}: ${info.icon} ${info.name}`, ROLE_INFO[info.role].color);
        }
      }
    }

    // 이동 방향 (발 애니메이션)
    const p = view.player;
    if (this.prevPos) {
      const dx = p.x - this.prevPos.x, dy = p.y - this.prevPos.y;
      if (dx * dx + dy * dy > 0.25) this.moveAngle = Math.atan2(dy, dx);
    }
    this.prevPos = { x: p.x, y: p.y };

    r.render(view, dt, {
      time: this.time,
      headAngle: mine.head ? mine.head.a : undefined,
      aimAngle: mine.hand ? mine.hand.a : undefined,
      moveAngle: this.moveAngle,
      showItems: roles.has('head'),
    });

    this.hud.update(view, roles);
    if (view.over !== this.over) {
      this.over = view.over;
      this.hud.gameOver(view.over ? view : null);
    }
    this.raf = requestAnimationFrame((x) => this.frame(x));
  }

  destroy() {
    this.running = false;
    cancelAnimationFrame(this.raf);
    this.unsubs.forEach((u) => u());
    this.input.dispose();
    window.removeEventListener('resize', this.onResize);
  }
}
