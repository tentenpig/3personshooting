import { Net, ROLES, getMyId } from './net.js';
import { GameSession, ROLE_INFO } from './game.js';
import { loadAssets } from './render.js';
import { unlockAudio } from './audio.js';
import { WEAPONS, HEAD_SKILLS, LEG_SKILLS } from './sim.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let net = null;
let assets = null;
let session = null;
let room = null; // 현재 방 메타 정보
let roomUnsub = null;
let listUnsub = null;
let isHost = false;
let solo = false;
const myId = getMyId();

function show(id) {
  for (const s of ['home', 'room', 'game']) $(s).classList.toggle('hidden', s !== id);
}
let toastT = 0;
function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastT);
  toastT = setTimeout(() => t.classList.remove('show'), 2600);
}
function nick() {
  const v = $('nick').value.trim() || `생존자${Math.floor(Math.random() * 900 + 100)}`;
  $('nick').value = v;
  localStorage.setItem('tps_nick', v);
  return v;
}

// ───────────────────────── 메인 화면 ─────────────────────────
function renderRoomList(list, err) {
  const ul = $('roomList');
  if (err) { ul.innerHTML = `<li class="muted">방 목록을 불러오지 못했습니다: ${esc(err.message)}</li>`; return; }
  $('roomCount').textContent = list.length ? `(${list.length})` : '';
  if (!list.length) { ul.innerHTML = '<li class="muted">열린 방이 없습니다. 방을 만들어보세요!</li>'; return; }
  ul.innerHTML = list.map((r) => `
    <li><div><b>${esc(r.name)}</b><div class="muted small">방장 ${esc(r.hostName)} · ${r.count}/3명</div></div>
    <button data-join="${esc(r.id)}" ${r.count >= 3 ? 'disabled' : ''}>${r.count >= 3 ? '가득 참' : '입장'}</button></li>`).join('');
}

function enterHome() {
  show('home');
  if (net && !listUnsub) listUnsub = net.watchRoomList(renderRoomList);
}

async function joinRoom(id) {
  if (!net) return toast('온라인 기능이 설정되지 않았습니다.');
  try {
    await net.joinRoom(id.trim(), nick());
    isHost = false;
    enterRoom();
  } catch (e) { toast(e.message); }
}

// ───────────────────────── 대기실 ─────────────────────────
function enterRoom() {
  if (listUnsub) { listUnsub(); listUnsub = null; }
  show('room');
  $('roomIdText').textContent = net.roomId;
  if (roomUnsub) roomUnsub();
  roomUnsub = net.watchRoom(onRoomUpdate);
}

function onRoomUpdate(r) {
  room = r;
  if (!r.hostId) { // 방 삭제됨 (방장 퇴장)
    leaveToHome('방장이 나가서 방이 닫혔습니다.');
    return;
  }
  isHost = r.hostId === myId;
  const players = r.players || {};
  if (!players[myId] && !isHost) { leaveToHome('방에서 나가졌습니다.'); return; }

  if (r.status === 'playing' && r.assign) {
    if (!session) startSession(r.assign);
    else session.setAssign(r.assign);
    updateRolePanel();
    if (isHost) checkAssignees(r);
    return;
  }
  if (r.status === 'lobby' && session) { stopSession(); }
  if (r.status === 'lobby') { show('room'); renderRoom(r); }
}

function renderRoom(r) {
  $('roomTitle').textContent = r.name || '방';
  const players = r.players || {};
  const roles = r.roles || {};
  $('roleCards').innerHTML = ROLES.map((role) => {
    const info = ROLE_INFO[role];
    const who = roles[role] && players[roles[role]] ? players[roles[role]].name : null;
    const mine = roles[role] === myId;
    return `<div class="card ${who ? 'taken' : ''} ${mine ? 'mine' : ''}" data-role="${role}" style="--rc:${info.color}">
      <div class="icon">${info.icon}</div><div class="title">${info.name}</div>
      <div class="desc">${info.desc}</div><div class="keys">${info.keys}</div>
      <div class="who">${who ? esc(who) + (mine ? ' (나)' : '') : '<span class="muted">비어 있음 — 클릭해서 맡기</span>'}</div></div>`;
  }).join('');
  const ids = Object.keys(players);
  $('playerCount').textContent = `(${ids.length}/3)`;
  $('playerList').innerHTML = ids.map((id) => {
    const role = ROLES.find((ro) => roles[ro] === id);
    return `<li><span>${id === r.hostId ? '👑 ' : ''}${esc(players[id].name)}${id === myId ? ' <span class="muted">(나)</span>' : ''}</span>
      <span style="color:${role ? ROLE_INFO[role].color : '#7d8799'}">${role ? ROLE_INFO[role].name : '역할 없음'}</span></li>`;
  }).join('');
  const unassigned = ids.filter((id) => !ROLES.some((ro) => roles[ro] === id));
  const empty = ROLES.filter((ro) => !roles[ro] || !players[roles[ro]]);
  $('btnStart').classList.toggle('hidden', !isHost);
  $('btnStart').disabled = unassigned.length > 0;
  $('startHint').textContent = !isHost ? '방장이 시작하기를 기다리는 중…'
    : unassigned.length ? '모든 참가자가 역할을 골라야 시작할 수 있어요'
      : empty.length ? `빈 역할(${empty.map((e) => ROLE_INFO[e].name).join(', ')})은 방장이 맡습니다` : '준비 완료!';
}

function computeAssign(r) {
  const players = r.players || {};
  const roles = r.roles || {};
  const a = {};
  for (const ro of ROLES) a[ro] = roles[ro] && players[roles[ro]] ? roles[ro] : r.hostId;
  return a;
}

// 게임 중 플레이어가 나가면 그 역할을 방장이 이어받음
function checkAssignees(r) {
  const players = r.players || {};
  const a = { ...r.assign };
  let changed = false;
  for (const ro of ROLES) if (!players[a[ro]]) { a[ro] = r.hostId; changed = true; }
  if (changed) { net.setAssign(a); toast('나간 플레이어의 역할을 방장이 이어받습니다.'); }
}

async function leaveToHome(msg) {
  stopSession();
  if (roomUnsub) { roomUnsub(); roomUnsub = null; }
  if (net && net.roomId) await net.leaveRoom(isHost);
  room = null;
  isHost = false;
  if (msg) toast(msg);
  enterHome();
}

// ───────────────────────── 게임 ─────────────────────────
const hud = {
  last: 0,
  waiting(v) { $('waiting').classList.toggle('hidden', !v); },
  banner(text, color) {
    const b = $('banner');
    b.textContent = text;
    b.style.color = color || '';
    b.classList.add('show');
    clearTimeout(this.bt);
    this.bt = setTimeout(() => b.classList.remove('show'), 1600);
  },
  update(v, roles) {
    const now = performance.now();
    if (now - this.last < 80) return;
    this.last = now;
    const p = v.player;
    $('hpFill').style.transform = `scaleX(${Math.max(0, p.hp) / 100})`;
    $('hpText').textContent = `HP ${Math.max(0, Math.round(p.hp))}`;
    $('waveText').textContent = v.waveT > 0 && v.left === 0 ? (v.wave ? `다음 웨이브까지 ${Math.ceil(v.waveT)}초` : `준비… ${Math.ceil(v.waveT)}`) : `WAVE ${v.wave} · 남은 적 ${v.left}`;
    $('scoreText').textContent = `${v.score}점 · ${v.kills}킬`;
    const W = WEAPONS[p.weapon] || WEAPONS.pistol;
    const mag = W.mag;
    $('ammoText').textContent = p.reload > 0 ? `${W.name} · 재장전 중…` : `${W.name} ${p.ammo} / ${mag}`;
    const HS = HEAD_SKILLS[p.headSkill] || HEAD_SKILLS.explode;
    const LS = LEG_SKILLS[p.legSkill] || LEG_SKILLS.dash;
    const slot = (role, icon, name, cd, max, key) => {
      const ready = cd <= 0;
      const pct = ready ? 0 : Math.min(100, (cd / max) * 100);
      return `<div class="skill ${ready ? 'ready' : ''} ${roles.has(role) ? 'mine' : ''}" style="--rc:${ROLE_INFO[role].color}">
        <div class="cdmask" style="height:${pct}%"></div><div class="sicon">${icon}</div>
        <div class="sname">${name}</div><div class="skey">${ready ? key : cd.toFixed(1) + 's'}</div></div>`;
    };
    $('skillBar').innerHTML = slot('head', HS.icon, HS.name, p.headCD, HS.cd, '우클릭/Q')
      + slot('hand', W.icon, W.name, 0, 1, 'R 재장전')
      + slot('legs', LS.icon, LS.name, p.legCD, LS.cd, 'Shift');
    const bar = $('ammoBar');
    if (bar.childElementCount !== mag) bar.innerHTML = '<i></i>'.repeat(mag);
    [...bar.children].forEach((el, i) => el.classList.toggle('used', i >= p.ammo));
  },
  gameOver(v) {
    $('gameOver').classList.toggle('hidden', !v);
    if (!v) return;
    $('goStats').innerHTML = `WAVE <b>${v.wave}</b> 도달 · <b>${v.score}</b>점 · <b>${v.kills}</b>킬`;
    const btns = $('goButtons');
    if (solo) {
      btns.innerHTML = '<button id="goRestart" class="primary">다시 하기</button><button id="goHome">메인으로</button>';
    } else if (isHost) {
      btns.innerHTML = '<button id="goRestart" class="primary">다시 하기</button><button id="goLobby">대기실로</button>';
    } else {
      btns.innerHTML = '<span class="muted">방장의 선택을 기다리는 중…</span>';
    }
    const rs = $('goRestart'); if (rs) rs.onclick = () => session && session.restart();
    const gh = $('goHome'); if (gh) gh.onclick = () => { stopSession(); solo = false; enterHome(); };
    const gl = $('goLobby'); if (gl) gl.onclick = () => net.backToLobby();
  },
};

function updateRolePanel() {
  const assign = session ? session.assign : {};
  const players = (room && room.players) || {};
  $('rolePanel').innerHTML = ROLES.map((ro) => {
    const info = ROLE_INFO[ro];
    const id = assign[ro];
    const mine = id === myId;
    const name = solo ? '나' : (players[id] ? players[id].name : '?');
    return `<div class="role-line ${mine ? 'mine' : ''}" style="--rc:${info.color}">${info.icon} ${info.name}: ${esc(name)}${mine ? ' (나)' : ''}
      ${mine ? `<div class="k">${info.keys}</div>` : ''}</div>`;
  }).join('');
}

function startSession(assign) {
  show('game');
  $('gameOver').classList.add('hidden');
  session = new GameSession({
    canvas: $('canvas'), assets, net: solo ? null : net, isHost: solo || isHost, myId, assign, hud,
  });
  updateRolePanel();
}

function stopSession() {
  if (session) { session.destroy(); session = null; }
  $('gameOver').classList.add('hidden');
}

// ───────────────────────── 이벤트 연결 ─────────────────────────
document.addEventListener('click', (e) => {
  unlockAudio();
  const j = e.target.closest('[data-join]');
  if (j) joinRoom(j.dataset.join);
  const card = e.target.closest('[data-role]');
  if (card && net && room && room.status === 'lobby') {
    const role = card.dataset.role;
    const roles = room.roles || {};
    if (roles[role] === myId) return;
    net.claimRole(role).then((ok) => { if (!ok) toast('이미 다른 사람이 맡은 역할입니다.'); });
  }
});

$('btnCreate').onclick = async () => {
  if (!net) return toast('온라인 기능이 설정되지 않았습니다. (README 참고)');
  const name = nick();
  const rn = $('roomName').value.trim() || `${name}의 방`;
  try {
    await net.createRoom(rn, name, $('roomPublic').checked);
    isHost = true;
    enterRoom();
  } catch (e) { toast('방 생성 실패: ' + e.message); }
};
$('btnJoinCode').onclick = () => { const c = $('roomCode').value.trim(); if (c) joinRoom(c); };
$('btnSolo').onclick = () => {
  solo = true;
  if (listUnsub) { listUnsub(); listUnsub = null; }
  startSession({ head: myId, hand: myId, legs: myId });
};
$('btnLeave').onclick = () => leaveToHome();
$('btnStart').onclick = () => {
  if (!room || !isHost) return;
  net.startGame(computeAssign(room));
};
$('btnCopy').onclick = () => { navigator.clipboard?.writeText(net.roomId); toast('방 코드를 복사했습니다.'); };
$('btnQuit').onclick = () => {
  if (solo) { stopSession(); solo = false; enterHome(); return; }
  if (isHost) { if (confirm('방장이 나가면 방이 닫힙니다. 나갈까요?')) leaveToHome(); } else leaveToHome();
};
window.addEventListener('beforeunload', () => { if (net && net.roomId) net.leaveRoom(isHost); });

// ───────────────────────── 초기화 ─────────────────────────
(async function init() {
  $('nick').value = localStorage.getItem('tps_nick') || '';
  try {
    assets = await loadAssets();
  } catch (e) { toast(e.message); }
  try {
    net = await Net.create();
  } catch (e) { console.error(e); net = null; }
  if (!net) {
    $('netStatus').textContent = '⚠️ Firebase 설정을 찾지 못해 온라인 기능이 꺼져 있습니다. 연습 모드만 가능합니다.';
    $('roomList').innerHTML = '<li class="muted">온라인 기능 비활성화</li>';
    $('btnCreate').disabled = true;
    $('btnJoinCode').disabled = true;
  }
  enterHome();
  // 디버그/테스트용 훅
  window.__tps = { get session() { return session; } };
})();
