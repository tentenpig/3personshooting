// 게임 로직 회귀 테스트 (브라우저 없이 실행: npm test)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Sim, ITEMS, ITEM_KIND_OFFSET, WEAPONS, LEG_SKILLS, decodeSnapshot } from '../src/sim.js';

const DT = 1 / 60;
const kindOf = (role, id) => ITEMS.findIndex((i) => i.role === role && i.id === id) + ITEM_KIND_OFFSET;

function newSim() {
  const s = new Sim();
  s.waveT = 999; // 웨이브 몬스터가 테스트를 방해하지 않게
  s.itemT = 999;
  // 주변이 탁 트인 위치(맵 12번째 줄)로 옮기고, 입력 기준값을 0으로 초기화
  s.player.x = 17.5 * 64; s.player.y = 12.5 * 64;
  s.step(DT, {});
  return s;
}
// 플레이어 발밑에 아이템을 두고 한 프레임 진행 → 실제 획득 경로로 장착
function equip(s, role, id) {
  s.pickups.push({ id: 999, x: s.player.x, y: s.player.y, kind: kindOf(role, id), life: 99 });
  s.step(DT, {});
}
function run(s, seconds, inputs) {
  for (let t = 0; t < seconds; t += DT) s.step(DT, typeof inputs === 'function' ? inputs() : inputs);
}
const shotCount = (s) => s.fx.filter((f) => f[1] === 'shot' || f[1] === 'shotgun').length;
function addMonster(s, x, y, extra = {}) {
  const m = { id: 5000 + s.monsters.length, type: 0, x, y, hp: 3, maxHp: 3, ang: 0, atkCD: 0, flash: 0, ...extra };
  s.monsters.push(m);
  return m;
}

// ── 손 ──
for (const w of ['pistol', 'rifle', 'shotgun']) {
  test(`손: ${w} 장착 후 발사된다`, () => {
    const s = newSim();
    if (w !== 'pistol') equip(s, 'hand', w);
    assert.equal(s.player.weapon, w);
    assert.equal(s.player.ammo, WEAPONS[w].mag);
    run(s, 0.6, { hand: { a: 0, f: 1, r: 0 } });
    assert.ok(shotCount(s) > 0, '발사 이벤트가 있어야 함');
    assert.ok(s.player.ammo < WEAPONS[w].mag, '탄약이 줄어야 함');
  });
}

test('손: 샷건은 한 번에 여러 발이 퍼져 나간다', () => {
  const s = newSim();
  equip(s, 'hand', 'shotgun');
  s.step(DT, { hand: { a: 0, f: 1, r: 0 } });
  assert.equal(s.bullets.length, WEAPONS.shotgun.pellets);
});

for (const leg of ['dash', 'roll', 'spin']) {
  test(`버그 회귀: 다리 ${leg} 사용 후에도 손 무기(소총/샷건)가 발사된다`, () => {
    for (const w of ['rifle', 'shotgun']) {
      const s = newSim();
      equip(s, 'legs', leg);
      equip(s, 'hand', w);
      run(s, 0.1, { legs: { x: 1, y: 0, d: 1, v: 0 } }); // 이동기 사용
      run(s, 1.0, { legs: { x: 0, y: 0, d: 1, v: 0 } }); // 이동기 끝날 때까지 대기
      const before = shotCount(s);
      run(s, 0.7, { legs: { x: 0, y: 0, d: 1, v: 0 }, hand: { a: 0, f: 1, r: 0 } });
      assert.ok(shotCount(s) > before, `${leg} 후 ${w} 발사 안 됨`);
    }
  });
}

// ── 다리 ──
test('다리: 대시는 긴 거리를 직선으로 이동하고 무적이 아니다', () => {
  const s = newSim();
  const p = s.player;
  const y0 = p.y, x0 = p.x;
  addMonster(s, p.x + 120, p.y); // 대시 경로 위의 적
  let i = 0;
  // 첫 프레임에 오른쪽으로 대시, 그 뒤로는 방향키를 아래로 눌러도 직선 유지
  run(s, LEG_SKILLS.dash.dur, () => (i++ === 0 ? { legs: { x: 1, y: 0, d: 1 } } : { legs: { x: 0, y: 1, d: 1 } }));
  assert.ok(p.x - x0 > 220, `대시 거리 ${Math.round(p.x - x0)}px`);
  assert.ok(Math.abs(p.y - y0) < 2, '대시는 직선이어야 함');
  assert.ok(p.hp < 100, '대시 중에 적과 부딪히면 피해를 입어야 함');
});

test('다리: 구르기는 짧은 거리를 이동하고 구르는 동안 무적이다', () => {
  const s = newSim();
  const p = s.player;
  equip(s, 'legs', 'roll');
  const x0 = p.x;
  addMonster(s, p.x + 60, p.y);
  const frames = Math.round(LEG_SKILLS.roll.dur / DT) - 1;
  for (let f = 0; f < frames; f++) {
    s.step(DT, { legs: { x: 1, y: 0, d: 1 } });
    assert.equal(p.hp, 100, '구르는 중 피해를 입으면 안 됨');
  }
  run(s, 0.1, { legs: { x: 0, y: 0, d: 1 } });
  const dist = p.x - x0;
  assert.ok(dist > 80 && dist < 160, `구르기 거리 ${Math.round(dist)}px`);
});

test('다리: 회전 공격은 잠시 멈추고 약한 피해와 넉백을 준다', () => {
  const s = newSim();
  const p = s.player;
  equip(s, 'legs', 'spin');
  const m = addMonster(s, p.x, p.y + 50, { hp: 5, maxHp: 5 });
  const x0 = p.x, y0 = p.y;
  const my0 = m.y;
  s.step(DT, { legs: { x: 1, y: 0, d: 1 } }); // 회전 시전 (오른쪽 이동 입력 중)
  run(s, LEG_SKILLS.spin.dur - 2 * DT, { legs: { x: 1, y: 0, d: 1 } });
  assert.ok(Math.hypot(p.x - x0, p.y - y0) < 1, '회전 중에는 이동하지 않아야 함');
  assert.equal(m.hp, 5 - LEG_SKILLS.spin.dmg, '약한 피해');
  assert.ok(m.y - my0 > 60, `넉백 거리 ${Math.round(m.y - my0)}px`);
  run(s, 0.3, { legs: { x: 1, y: 0, d: 1 } });
  assert.ok(p.x - x0 > 20, '회전이 끝나면 다시 움직여야 함');
});

test('다리: 쿨타임 중에는 다시 쓸 수 없다', () => {
  const s = newSim();
  const p = s.player;
  s.step(DT, { legs: { x: 1, y: 0, d: 1 } });
  const cd = p.legCD;
  assert.ok(cd > 0);
  run(s, 0.4, { legs: { x: 0, y: 0, d: 1 } });
  s.step(DT, { legs: { x: -1, y: 0, d: 2 } });
  assert.equal(p.moveT, 0, '쿨타임 중 재사용 불가');
});

// ── 머리 ──
test('머리: 폭발은 손 조준 방향에서 터져 적에게 피해를 준다', () => {
  const s = newSim();
  const p = s.player;
  const m = addMonster(s, p.x, p.y - 150, { hp: 20, maxHp: 20 });
  const behind = addMonster(s, p.x, p.y + 150, { hp: 20, maxHp: 20 });
  s.step(DT, { head: { a: 0, s: 1 }, hand: { a: -Math.PI / 2, f: 0, r: 0 } }); // 머리는 오른쪽, 손은 위
  assert.ok(m.hp < 20, '조준 방향 적 피해');
  assert.equal(behind.hp, 20, '반대편 적은 무사');
  assert.ok(p.headCD > 0);
});

test('머리: 레이저는 일직선의 적을 관통한다', () => {
  const s = newSim();
  const p = s.player;
  equip(s, 'head', 'laser');
  const a = addMonster(s, p.x, p.y - 100, { hp: 20, maxHp: 20 });
  const b = addMonster(s, p.x, p.y - 200, { hp: 20, maxHp: 20 });
  s.step(DT, { head: { a: 0, s: 1 }, hand: { a: -Math.PI / 2 } });
  assert.ok(a.hp < 20 && b.hp < 20);
});

// ── 아이템 / 동기화 ──
test('아이템: 줍기 전에는 장비가 바뀌지 않고, 주우면 바뀐다', () => {
  const s = newSim();
  const p = s.player;
  s.pickups.push({ id: 1, x: p.x + 150, y: p.y, kind: kindOf('hand', 'rifle'), life: 99 });
  s.step(DT, {});
  assert.equal(p.weapon, 'pistol');
  run(s, 1, { legs: { x: 1, y: 0 } });
  assert.equal(p.weapon, 'rifle');
});

test('스냅샷 인코딩/디코딩에 장비 상태가 유지된다', () => {
  const s = newSim();
  equip(s, 'hand', 'shotgun');
  equip(s, 'legs', 'roll');
  const v = decodeSnapshot(JSON.parse(JSON.stringify(s.snapshot())));
  assert.equal(v.player.weapon, 'shotgun');
  assert.equal(v.player.legSkill, 'roll');
});
