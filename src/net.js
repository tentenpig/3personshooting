// Firebase Realtime Database 기반 방/로비/게임 동기화
import { initializeApp } from 'firebase/app';
import {
  getDatabase, ref, set, update, onValue, push, onDisconnect, remove, query,
  orderByChild, equalTo, runTransaction, serverTimestamp, get, connectDatabaseEmulator,
} from 'firebase/database';

// 프로젝트별 Realtime Database 주소 (지역이 미국이 아니면 주소가 다름)
const KNOWN_DB_URLS = {
  personshooting: 'https://personshooting-default-rtdb.asia-southeast1.firebasedatabase.app',
};

export const ROLES = ['head', 'hand', 'legs'];

function makeId() {
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
}

// 탭마다 다른 플레이어로 취급 (한 브라우저에서 탭 여러 개로 테스트 가능)
export function getMyId() {
  let id = sessionStorage.getItem('tps_pid');
  if (!id) { id = makeId(); sessionStorage.setItem('tps_pid', id); }
  return id;
}

async function loadConfig() {
  // Firebase Hosting에 배포되면 /__/firebase/init.json 으로 설정이 자동 제공됨
  try {
    const r = await fetch('/__/firebase/init.json', { cache: 'no-store' });
    if (r.ok && (r.headers.get('content-type') || '').includes('json')) return await r.json();
  } catch { /* ignore */ }
  const env = import.meta.env;
  if (env.VITE_FIREBASE_PROJECT_ID) {
    return {
      apiKey: env.VITE_FIREBASE_API_KEY,
      authDomain: env.VITE_FIREBASE_AUTH_DOMAIN,
      projectId: env.VITE_FIREBASE_PROJECT_ID,
      databaseURL: env.VITE_FIREBASE_DATABASE_URL,
      appId: env.VITE_FIREBASE_APP_ID,
    };
  }
  return null;
}

export class Net {
  static async create() {
    const emu = import.meta.env.VITE_DB_EMULATOR; // 예: localhost:9000 (로컬 테스트용)
    if (emu) {
      const app = initializeApp({ projectId: 'demo-tps', databaseURL: `http://${emu}?ns=demo-tps` });
      const db = getDatabase(app);
      const [host, port] = emu.split(':');
      connectDatabaseEmulator(db, host, Number(port));
      return new Net(db);
    }
    const cfg = await loadConfig();
    if (!cfg) return null;
    if (import.meta.env.VITE_FIREBASE_DATABASE_URL) cfg.databaseURL = import.meta.env.VITE_FIREBASE_DATABASE_URL;
    if (!cfg.databaseURL) cfg.databaseURL = KNOWN_DB_URLS[cfg.projectId] || `https://${cfg.projectId}-default-rtdb.firebaseio.com`;
    const app = initializeApp(cfg);
    return new Net(getDatabase(app));
  }

  constructor(db) {
    this.db = db;
    this.myId = getMyId();
    this.roomId = null;
    this.myRoleRef = null;
    this.subs = [];
  }

  r(path) { return ref(this.db, path); }
  roomPath(sub = '') { return `rooms/${this.roomId}${sub ? '/' + sub : ''}`; }

  watchRoomList(cb) {
    const q = query(this.r('rooms'), orderByChild('status'), equalTo('lobby'));
    return onValue(q, (snap) => {
      const list = [];
      snap.forEach((c) => {
        const v = c.val();
        if (!v || !v.isPublic || !v.hostId) return;
        list.push({ id: c.key, name: v.name, hostName: v.hostName, count: Object.keys(v.players || {}).length, createdAt: v.createdAt || 0 });
      });
      list.sort((a, b) => b.createdAt - a.createdAt);
      cb(list);
    }, (err) => cb(null, err));
  }

  async createRoom(roomName, myName, isPublic) {
    const roomRef = push(this.r('rooms'));
    this.roomId = roomRef.key;
    // 방장이 나가면 방 전체 삭제
    await onDisconnect(roomRef).remove();
    await set(roomRef, {
      name: roomName, hostId: this.myId, hostName: myName, status: 'lobby', isPublic: !!isPublic,
      createdAt: serverTimestamp(), players: { [this.myId]: { name: myName, joinedAt: serverTimestamp() } },
    });
    return this.roomId;
  }

  async joinRoom(roomId, myName) {
    const snap = await get(this.r(`rooms/${roomId}`));
    const v = snap.val();
    if (!v || !v.hostId) throw new Error('방이 존재하지 않습니다.');
    if (v.status !== 'lobby') throw new Error('이미 게임이 진행 중인 방입니다.');
    if (Object.keys(v.players || {}).length >= 3 && !(v.players || {})[this.myId]) throw new Error('방이 가득 찼습니다. (최대 3명)');
    this.roomId = roomId;
    const pRef = this.r(this.roomPath(`players/${this.myId}`));
    await onDisconnect(pRef).remove();
    await set(pRef, { name: myName, joinedAt: serverTimestamp() });
  }

  // 방 정보 구독 (state/inputs 같은 고빈도 데이터는 제외하고 필드별로 구독)
  watchRoom(cb) {
    const room = {};
    const fields = ['name', 'hostId', 'hostName', 'status', 'players', 'roles', 'assign', 'isPublic'];
    let ready = 0;
    const unsubs = fields.map((f) => onValue(this.r(this.roomPath(f)), (s) => {
      room[f] = s.val();
      if (ready < fields.length) ready++;
      if (ready >= fields.length) cb({ ...room });
    }));
    return () => unsubs.forEach((u) => u());
  }

  async claimRole(role) {
    const roleRef = this.r(this.roomPath(`roles/${role}`));
    const res = await runTransaction(roleRef, (cur) => {
      if (cur && cur !== this.myId) return; // 이미 다른 사람이 맡음
      return this.myId;
    });
    if (!res.committed) return false;
    // 이전 역할 해제
    await this.releaseRole(role);
    this.myRoleRef = roleRef;
    await onDisconnect(roleRef).remove();
    return true;
  }

  async releaseRole(except) {
    if (this.myRoleRef && this.myRoleRef.key !== except) {
      const old = this.myRoleRef;
      this.myRoleRef = null;
      await onDisconnect(old).cancel();
      await runTransaction(old, (cur) => (cur === this.myId ? null : cur));
    }
  }

  async leaveRoom(isHost) {
    if (!this.roomId) return;
    try {
      if (isHost) {
        await remove(this.r(this.roomPath()));
        await onDisconnect(this.r(this.roomPath())).cancel();
      } else {
        await this.releaseRole();
        const pRef = this.r(this.roomPath(`players/${this.myId}`));
        await remove(pRef);
        await onDisconnect(pRef).cancel();
      }
    } catch (e) { console.warn(e); }
    this.roomId = null;
    this.myRoleRef = null;
  }

  startGame(assign) {
    return update(this.r(this.roomPath()), { status: 'playing', assign, state: null, inputs: null });
  }
  setAssign(assign) { return set(this.r(this.roomPath('assign')), assign); }
  backToLobby() {
    return update(this.r(this.roomPath()), { status: 'lobby', state: null, inputs: null, assign: null });
  }

  sendInput(role, data) { return set(this.r(this.roomPath(`inputs/${role}`)), data); }
  watchInputs(cb) { return onValue(this.r(this.roomPath('inputs')), (s) => cb(s.val() || {})); }
  sendState(snap) { return set(this.r(this.roomPath('state')), snap); }
  watchState(cb) { return onValue(this.r(this.roomPath('state')), (s) => { const v = s.val(); if (v) cb(v); }); }
}
