// 로컬 키보드/마우스 입력 → 역할별 입력 데이터
export class LocalInput {
  constructor(target) {
    this.mouse = { x: innerWidth / 2 + 100, y: innerHeight / 2 };
    this.fire = false;
    this.keys = new Set();
    this.seq = { dash: 0, vault: 0, reload: 0, left: 0, right: 0, q: 0 };
    this.headKeyAngle = null;
    const onMove = (e) => { this.mouse.x = e.clientX; this.mouse.y = e.clientY; };
    const onDown = (e) => {
      if (e.button === 0) { this.fire = true; this.seq.left++; }
      if (e.button === 2) this.seq.right++;
      onMove(e);
    };
    const onUp = (e) => { if (e.button === 0) this.fire = false; };
    const onKeyDown = (e) => {
      if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA')) return;
      const k = e.code;
      if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(k)) e.preventDefault();
      if (!e.repeat) {
        if (k === 'ShiftLeft' || k === 'ShiftRight') this.seq.dash++;
        if (k === 'Space') this.seq.vault++;
        if (k === 'KeyR') this.seq.reload++;
        if (k === 'KeyQ') this.seq.q++;
      }
      this.keys.add(k);
    };
    const onKeyUp = (e) => this.keys.delete(e.code);
    const onBlur = () => { this.keys.clear(); this.fire = false; };
    const onCtx = (e) => e.preventDefault();
    target.addEventListener('mousemove', onMove);
    target.addEventListener('mousedown', onDown);
    window.addEventListener('mouseup', onUp);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    target.addEventListener('contextmenu', onCtx);
    this.dispose = () => {
      target.removeEventListener('mousemove', onMove);
      target.removeEventListener('mousedown', onDown);
      window.removeEventListener('mouseup', onUp);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
      target.removeEventListener('contextmenu', onCtx);
    };
  }

  // roles: Set<'head'|'hand'|'legs'>, playerScreen: 화면상의 캐릭터 위치
  build(roles, playerScreen) {
    const out = {};
    const mouseAngle = Math.atan2(this.mouse.y - playerScreen.y, this.mouse.x - playerScreen.x);
    const r2 = (a) => Math.round(a * 1000) / 1000;
    // 머리 스킬: 우클릭 / Q (손을 같이 맡지 않았다면 좌클릭도)
    if (roles.has('head')) out.head = { a: r2(mouseAngle), s: this.seq.right + this.seq.q + (roles.has('hand') ? 0 : this.seq.left) };
    if (roles.has('hand')) out.hand = { a: r2(mouseAngle), f: this.fire ? 1 : 0, r: this.seq.reload };
    if (roles.has('legs')) {
      const K = this.keys;
      let x = 0, y = 0;
      if (K.has('KeyA') || K.has('ArrowLeft')) x -= 1;
      if (K.has('KeyD') || K.has('ArrowRight')) x += 1;
      if (K.has('KeyW') || K.has('ArrowUp')) y -= 1;
      if (K.has('KeyS') || K.has('ArrowDown')) y += 1;
      out.legs = { x, y, d: this.seq.dash, v: this.seq.vault };
    }
    return out;
  }
}
