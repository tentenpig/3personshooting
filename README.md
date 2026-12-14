# ONE BODY — 셋이서 한 몸 슈터 (프로토타입)

세 명이 **한 캐릭터**의 머리 · 손 · 다리를 나눠 맡아 몰려오는 몬스터를 막아내는 탑뷰 협동 슈터입니다.

| 역할 | 하는 일 | 조작 |
|---|---|---|
| 👁️ 머리 | 360° 시야(바라보는 부채꼴만 선명, 나머지는 워포그). **필드 아이템은 머리만 볼 수 있음**. 쿨타임 공격 스킬을 **상반신(손) 조준 방향**으로 발동 | 마우스 바라보기, 우클릭/Q 스킬 |
| ✋ 손 | 무기로 조준·사격 (레이저 조준선은 모두에게 보임) | 마우스 조준, 클릭 발사, R 재장전 |
| 🦵 다리 | 이동, 쿨타임 이동기, 나무 상자 넘기(파쿠르). 아이템은 다리가 밟아야 획득 | WASD, Shift 이동기, Space 상자 넘기 |

### 장비 (필드 아이템으로 교체)

| 역할 | 기본 | 아이템 |
|---|---|---|
| 머리 스킬 | 💣 폭발 (7초) | 💣 폭발 — 조준 방향 첫 적/벽에서 범위 폭발 · ⚡ 레이저 (5초) — 관통 광선 |
| 손 무기 | 🔫 권총 (12발) | 🔫 연사 소총 — 장거리 연사 30발 · 💢 샷건 — 단거리 7산탄 |
| 다리 이동기 | 💨 대시 | 💨 대시 (2.5초) — 긴 거리 직선 돌진, 무적 아님 · 🌀 회전 공격 (4초) — 잠시 멈춰 회전, 약한 피해 + 주변 적 밀어냄 · 🤸 구르기 (1.2초) — 짧은 거리, 구르는 동안 무적 |

아이템은 10~16초마다 필드에 생기고(최대 4개, 45초 후 사라짐) 몬스터도 가끔 떨굽니다.

- 웨이브제: 좀비(기본) / 러너(빠름) / 브루트(튼튼함, 회복 아이템 잘 떨굼)
- 로비: 닉네임 → 방 만들기(공개/비공개) 또는 공개 방 목록에서 입장 / 방 코드로 입장 → 역할 카드 선택 → 방장이 시작
- 빈 역할은 방장이 대신 맡고, 게임 중 누가 나가면 그 역할도 방장이 이어받음 → 혼자서 방을 만들어 시작해도 테스트 가능
- **연습 모드**: Firebase 없이 혼자 3역할 모두 조작

## 구조

- `src/sim.js` — 게임 로직 (방장 브라우저에서만 실행, 권위 호스트)
- `src/render.js` — Canvas 2D 렌더링, 시야 레이캐스트 + 마스크 합성(블러/어둠)
- `src/game.js` — 세션: 방장은 시뮬레이션 후 상태를 15Hz로 전송, 나머지는 자기 역할 입력만 20Hz로 전송하고 상태를 120ms 지연 보간
- `src/net.js` — Firebase Realtime Database (방 목록/입장/역할 선점 트랜잭션/onDisconnect 정리)
- `src/main.js` — 화면(UI) 흐름
- 그래픽: [Kenney Topdown Shooter](https://kenney.nl/assets/topdown-shooter) (CC0), 효과음: WebAudio 합성

> 방장 탭이 백그라운드로 가면 브라우저가 프레임을 멈춰 게임이 멈춥니다. 방장은 탭을 앞에 띄워두세요.

## 로컬 실행

게임 로직 테스트(무기 발사, 이동기, 스킬, 아이템): `npm test` — 배포 전에 자동으로 실행되며 실패하면 배포하지 않습니다.

```bash
npm install
npm run dev            # 연습 모드만 (Firebase 설정 없음)
```

멀티플레이를 로컬에서 테스트하려면 Database 에뮬레이터(Java 필요)를 띄우고 탭 여러 개로 접속합니다.

```bash
npx firebase-tools emulators:start --only database --project demo-tps
```

```bash
VITE_DB_EMULATOR=127.0.0.1:9000 npm run dev
```

## Firebase 배포 (GitHub Actions 자동 배포)

1. [Firebase 콘솔](https://console.firebase.google.com)에서 프로젝트 생성
2. **빌드 → Realtime Database → 데이터베이스 만들기** (위치 아무거나, 잠금 모드로 시작해도 됨 — 배포 시 `database.rules.json`이 올라감)
3. **빌드 → Hosting → 시작하기** (CLI 안내는 건너뛰어도 됨)
4. 서비스 계정 키 만들기: Google Cloud 콘솔 → IAM 및 관리자 → 서비스 계정 → 만들기 → 역할 **Firebase 관리자(Firebase Admin)** → 키 → JSON 키 추가
5. GitHub 저장소 → Settings → Secrets and variables → Actions → New repository secret
   - `FIREBASE_SERVICE_ACCOUNT`: 4번 JSON 파일 내용 전체
   - `FIREBASE_PROJECT_ID`: 프로젝트 ID
6. Actions 탭에서 **Deploy to Firebase** 워크플로를 실행(또는 push) → `https://<프로젝트ID>.web.app`

웹 앱 설정값(apiKey 등)은 Firebase Hosting이 제공하는 `/__/firebase/init.json`에서 자동으로 읽으므로 코드에 넣을 필요가 없습니다.

수동 배포:

```bash
npm run build && npx firebase-tools deploy --only hosting,database --project <프로젝트ID>
```

## 보안 메모

프로토타입이라 `rooms/` 아래는 누구나 읽고 쓸 수 있습니다(인증 없음). 공개 운영 전에는 익명 인증 + 규칙 강화가 필요합니다.
