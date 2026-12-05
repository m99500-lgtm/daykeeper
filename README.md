# Daykeeper: One date, one keeper.

Pi로 달력의 하루를 입양하는 앱이에요. 날짜 하나에 지킴이는 단 한 사람이고, 과거 10년부터 미래 10년까지 해마다 따로 입양해요.

---

## 1. 기존 Vercel 앱을 Daykeeper로 바꾸는 순서

### ① GitHub 저장소 내용 교체
1. 기존 앱이 연결된 GitHub 저장소를 열어요.
2. 기존 파일을 모두 지워요(저장소는 그대로 두고 **파일만** 삭제).
3. 이 압축 파일 안의 내용을 그대로 올려요. `node_modules` 폴더는 올리지 않아요.
   - 꼭 있어야 하는 것: `server.js`, `package.json`, `vercel.json`, `api/index.js`, `lib/`, `public/`

### ② Pi 개발자 포털에서 새 앱 등록 (메인넷)
1. 새 앱을 만들고 이름은 **Daykeeper**로 해요.
2. 앱 URL은 기존 Vercel 주소(예: `https://○○○.vercel.app`)로 넣어요.
3. 포털에서 받은 **Validation Key**를 `public/validation-key.txt`에 붙여 넣고 커밋해요.
   (서버는 이 파일을 그대로 읽어요. 디부타데스 때처럼 server.js에 키를 직접 적는 일은 없어요.)
4. 포털에서 받은 **메인넷 API Key**를 메모해 둬요.
5. 로고는 `public/logo-400.png`(400×400)를 올려요.

### ③ Vercel 설정
1. **Storage → Create Database → Upstash for Redis(무료)** → 이 프로젝트에 Connect를 눌러요.
   `KV_REST_API_URL`, `KV_REST_API_TOKEN`이 자동으로 들어가요.
2. **Settings → Environment Variables**
   | 이름 | 값 | 설명 |
   |---|---|---|
   | `PI_API_KEY` | Daykeeper 메인넷 API Key | **기존 앱 키를 지우고 새 키로 바꾸세요** |
   | `MIN_PRICE_PI` | `1` | 최소 입양 가격 (예: 0.5, 1, 3) |
   | `ADMIN_USERNAMES` | 본인 Pi 사용자 이름 | 관리자: 부적절한 글과 축하 삭제 가능 |
   | `MAX_PRICE_PI` | `10000` | (선택) 오타 방지용 최대 금액 |
   | `ALLOC_OPS` | `50` | (선택) 운영에 쓰는 비율 % |
   | `ALLOC_COMMUNITY` | `30` | (선택) 파이오니어 이벤트 비율 % |
   | `ALLOC_ECOSYSTEM` | `20` | (선택) 생태계 응원 비율 % — 세 값의 합은 100 |
3. 기존 앱에서 쓰던 환경변수 중 필요 없는 것(Blob 토큰 등)은 지워도 돼요.
4. **Deployments → Redeploy**를 눌러요.

### ④ 확인
- `https://주소/validation-key.txt`를 열면 키가 보이나요? → 포털에서 Verify Domain
- 포털에서 **PiNet** 설정 (해커톤 필수)
- Pi Browser에서 열기 → 로그인 → 날짜 하나를 최소 금액으로 입양해 보기

> ⚠️ `PI_SANDBOX`는 넣지 마세요(메인넷). 테스트넷 앱으로 시험할 때만 `1`로 넣어요.

---

## 2. 기능
- **오늘** 탭: 오늘의 지킴이(그날 하루 종일 맨 위에 표시), 여러 해의 같은 날(2016~2036), 이번 주의 지킴이, 전체 통계
- **달력** 탭: 연도와 달 이동, 날짜 찾기. 빈 날 / 입양됨 / 내 날 / 오늘이 색으로 구분돼요.
- **날짜 입양**: 최소 가격 이상에서 금액을 자유롭게 정하고, 한마디(80자)와 방문자 질문(보기 2~4개)을 남겨요.
- **입양자 혜택**
  - 그날이 되면 "오늘의 지킴이"로 첫 화면에 표시
  - 지킴이 번호(No. 1, 2, 3…), "○ Pi로 지킨 날" 표시
  - 연속 지킴 배지: 같은 날짜를 2년 연속이면 실버, 5년 연속이면 골드, 10년 연속이면 레전드
  - 인증서 이미지(저장해서 X에 공유 가능)
  - 축하 받기, 질문 투표, 축하 글 관리(삭제 권한)
  - Pi 블록체인 결제 기록 링크
- **입양 전 미리 보기**: 결제 전에 '오늘의 지킴이' 화면, 질문 투표, 인증서(미리 보기 워터마크)와 내 Pi의 사용처를 먼저 보여 줘요.
- **Pi 사용처 공개**(안내 탭): 모인 Pi 합계, 항목별 배정액과 실제 사용액, 사용 기록(블록체인 링크). 관리자는 안내 탭 맨 아래에서 사용 기록을 추가하거나 삭제할 수 있어요.
- **안전장치**
  - 같은 날짜를 두 사람이 동시에 결제하지 못하게 10분 잠금
  - 서버에서 결제 금액과 사용자 일치 여부를 확인한 뒤 승인
  - 끝나지 않은 결제 자동 처리
  - 되팔기와 양도는 불가(투자 상품이 아님을 약관에 명시)
- **언어**: 영어 기본, 기기 언어가 한국어면 한국어. `public/i18n.js`에 언어 블록을 추가하면 늘릴 수 있어요.

## 3. 내 컴퓨터에서 시험해 보기 (선택)
```
npm install
DEV_FAKE_PI=1 node server.js
```
→ `http://localhost:3000/?dev=roger`로 열면 가짜 Pi 결제로 전체 흐름을 시험할 수 있어요. (`PI_API_KEY`가 있으면 가짜 모드는 절대 켜지지 않아요.)

---

## 4. 해커톤(Pi Next) 제출용 자료

**English name:** Daykeeper

**Short description (EN):**
Daykeeper lets Pioneers keep a day of the calendar with Pi. Each date of each year has exactly one keeper. Pick a birthday, an anniversary or the day you joined Pi, give at least the minimum in Pi (or more, if the day means more to you), and your name, words and question stay on that date for everyone to see. On the day itself you become "Today's keeper". Keepers get a numbered certificate, streak badges for keeping the same date across years, celebrations, wishes and a keeper's poll. Dates are open from 10 years in the past to 10 years in the future. A kept day is a keepsake, not an investment: it cannot be resold and earns no profit.

**Pi integration:** Pi Sign-In (username), Pi payments (user-to-app, server-verified approve and complete, incomplete-payment recovery), on-chain transaction link, PiNet.

**Preview images:** `docs/preview/` 폴더 (오늘 / 달력 / 입양 / 날짜 상세 / 인증서)

**데모 영상 3분 구성 예시**
1. (0:00–0:20) 문제: "기억하고 싶은 하루를 세상에 남길 곳이 없다"
2. (0:20–0:50) 오늘 탭: 오늘의 지킴이, 여러 해의 같은 날
3. (0:50–1:50) 달력에서 날짜 고르기 → 금액 직접 정하기 → Pi 결제 → 지킴이 되기
4. (1:50–2:30) 인증서, 연속 배지, 축하와 질문 투표
5. (2:30–3:00) 대상(전 세계 파이오니어)과 Pi 활용(로그인, 결제, 블록체인 기록), 규칙(되팔기 없음)

