[README.md](https://github.com/user-attachments/files/36445585/README.md)
# Daykeeper: One date, one keeper.

**Live app:** https://daykeeper-navy.vercel.app (open in Pi Browser to sign in and keep a day)

Daykeeper lets Pioneers keep a day of the calendar with Pi. Each date of each year has exactly one keeper. Pick a birthday, an anniversary or the day you joined Pi, give at least the minimum in Pi (or more if the day means more to you), and your name, words and question stay on that date for everyone to see. On the day itself you become **Today's keeper**.

A kept day is a keepsake, not an investment: it cannot be resold or transferred and earns no profit.

## Features

- **Today**: Today's keeper, the same date across the years, keepers this week, totals
- **Calendar**: dates from 10 years in the past to 10 years in the future (each year's date is kept separately)
- **Keep a day**: pay what you want above the minimum, leave words (80 chars) and an optional poll (2 to 4 choices)
- **Preview before paying**: see your Today's keeper card, certificate (watermarked) and how your Pi will be used
- **Keeper benefits**: keeper number, "Kept with N Pi", certificate image, streak badges (silver 2 / gold 5 / legend 10 years in a row), celebrations, wishes, keeper's poll, link to the payment on the Pi blockchain
- **A year of stars**: every day of the year as a star — gold for kept days, silver for everyone's days
- **Everyone's days**: New Year's Day (every year), Pi Day and Pi2Day of 2019 can't be kept by one person; anyone keeps them together with one line, and gets a group card with every name
- **New Year event**: countdown banner through December, group card, fireworks on January 1
- **Find my birthday stars**: one month-day across every open year, with a share card (nothing is saved)
- **Gift a day**: add another Pioneer's username; their name shows on the day and the certificate, the payer stays the keeper, and the receiver can take their name off
- **Time capsule**: a future day's message can stay sealed until that day begins
- **Share preview**: link cards on X and other apps show the Daykeeper image
- **Where the Pi goes**: total collected, share per category, real uses recorded with blockchain links (admin only can add records)
- **Languages**: English by default, Korean when the device language is Korean

## Pi integration

- Pi Sign-In (username)
- Pi payments (user-to-app): server-side approve and complete, amount and user checks, incomplete-payment recovery
- 10-minute date lock so the same day can never be sold twice
- PiNet

## Tech

Node.js (Express) on Vercel, Upstash Redis for storage, plain HTML/CSS/JS front end (no build step).

```
api/index.js        Vercel entry
server.js           API: config, days, adoption, payments, wishes, polls, transparency
lib/pi.js           Pi Platform API (verify user, approve/complete payments)
lib/store.js        Upstash Redis (in-memory fallback for local testing)
public/             App pages, logo, privacy.html, terms.html
```

## Environment variables (Vercel)

| Name | Example | Notes |
|---|---|---|
| `PI_API_KEY` | (secret) | Mainnet API key from the Pi Developer Portal |
| `KV_REST_API_URL`, `KV_REST_API_TOKEN` | (auto) | Added by connecting Upstash for Redis |
| `MIN_PRICE_PI` | `1` | Minimum Pi to keep a day |
| `MAX_PRICE_PI` | `314` | Maximum Pi for one day (default 314) |
| `ADMIN_USERNAMES` | `yourname` | Pi usernames that can moderate and add use records |
| `ALLOC_OPS` / `ALLOC_COMMUNITY` / `ALLOC_ECOSYSTEM` | `50` / `30` / `20` | Published shares (%), should add up to 100 |

`public/validation-key.txt` must contain only the domain validation key from the portal.

## Run locally (test mode)

```
npm install
DEV_FAKE_PI=1 node server.js
```

Open `http://localhost:3000/?dev=yourname`. Payments are simulated. Test mode never turns on when `PI_API_KEY` is set.

## Links

- Privacy Policy: https://daykeeper-navy.vercel.app/privacy.html
- Terms of Service: https://daykeeper-navy.vercel.app/terms.html
- Developer: 007Roger · X [@minkyeungsoon31](https://x.com/minkyeungsoon31)

---

## 한국어 소개

Daykeeper는 Pi로 달력의 하루를 입양하는 앱이에요. 날짜 하나에 지킴이는 단 한 사람이고, 과거 10년부터 미래 10년까지 해마다 따로 입양해요. 최소 금액 이상이면 금액은 자유롭게 정하고, 한마디와 질문을 남기면 그날 모두에게 보여요. 그날이 오면 '오늘의 지킴이'가 돼요.

- 결제 전 미리 보기: 지킴이 카드, 인증서, 내 Pi가 쓰이는 곳을 먼저 확인
- 입양자 혜택: 지킴이 번호, 인증서, 연속 지킴 배지, 축하와 질문 투표, 블록체인 기록 링크
- Pi 사용처 공개: 모인 Pi와 실제 사용 내역을 블록체인 링크와 함께 공개
- 365개의 별: 한 해의 모든 날을 별로 보여 줘요 (금색은 지킴이, 은색은 모두의 날)
- 모두의 날: 매년 1월 1일, 2019년 3월 14일·6월 28일은 입양할 수 없고, 누구나 한마디로 함께 지켜요 (단체 기념 카드)
- 새해 이벤트: 12월 내내 카운트다운, 1월 1일 불꽃놀이
- 내 생일 별 찾기: 21년 치 내 생일 별과 공유 카드 (생일은 저장 안 함)
- 하루 선물하기: 받는 분의 Pi 아이디를 넣으면 그날과 인증서에 이름이 함께 나와요 (지킴이는 그대로, 받는 분은 언제든 이름 빼기 가능)
- 타임캡슐: 미래의 날 메시지를 그날까지 잠가 둘 수 있어요
- 입양한 날은 기념이지 투자가 아니에요. 되팔거나 넘길 수 없고 수익도 없어요.

### 관리자 메모

- GitHub에 파일을 올릴 때 `public/validation-key.txt`는 덮어쓰지 않기
- 앱 주소(`daykeeper-navy.vercel.app`)를 바꾸면 Pi 포털에서 도메인 인증을 다시 해야 함
- 모두의 날을 바꾸려면 `server.js`의 `COMMON_DAYS`와 `public/i18n.js`의 `common_…` 문구를 함께 고치기
- X 미리보기 이미지는 `public/og.png` (주소가 PiNet으로 바뀌면 `index.html`의 og:image 주소도 바꾸기)
- 실제로 Pi를 이벤트나 생태계 응원에 쓰면 안내 탭 맨 아래(관리자)에서 사용 기록 남기기
