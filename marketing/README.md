# 온에어 스튜디오

포스테디의 마케팅 작업을 구현하는 한국어 워크스페이스입니다. 원고·카드뉴스를 편집하고, 계정별 승인과 예약을 관리하고, 영상 클립을 실제 파일로 내보낼 수 있습니다. 비교 기준과 구현 상태는 [포스테디 조사](docs/posteady-features.md)와 [기능별 검증 현황](docs/parity.md)에 정리했습니다.

## 로컬 실행

Node.js 22.23.4 이상인 22.x 또는 Node.js 24 이상과 pnpm이 필요합니다. 숏폼 MP4 렌더에는 `scale` 필터의 `reset_sar`를 지원하는 FFmpeg(예: 8.x)와 FFprobe가 필요합니다.

```sh
rtk proxy pnpm install --frozen-lockfile   # 저장소 루트에서
cd marketing && rtk proxy pnpm start
```

[로컬 앱](http://localhost:4317)에서 회원가입하면 개인 워크스페이스가 생깁니다. 가입 전에도 [무료 도구](http://localhost:4317/#tools)를 사용할 수 있습니다. 처음에는 연결된 채널이나 예시 게시물이 없습니다.

서버는 SQLite 데이터베이스와 미디어 파일, 소셜 토큰 암호화 키를 `data/`에 저장합니다. 백업·이전할 때 이 디렉터리를 함께 옮기세요. 예약 발행과 영상 렌더는 서버가 실행되는 동안 처리되며 재시작하면 저장된 대기열을 확인합니다.

## 서포트비 관리자 콘솔에 설치

관리자는 **운영 현황 → 마케팅툴**에서 `https://admin.support-b.com/marketing/`을 엽니다. 콘솔의 Google 로그인과 2단계 인증을 통과하고 `marketing.manage` 권한이 있으면 바로 사용할 수 있습니다. 처음 들어온 관리자가 **서포트비 마케팅** 워크스페이스의 소유자가 되고 다음 관리자들은 같은 공간의 관리자로 참여합니다. 기존 개인 계정과 이메일이 겹치면 자동 연결을 중단합니다.

관리자 콘솔 안에서는 콘솔과 같은 사이드바(메뉴·대기 건수·역할·로그아웃·테마 전환)가 왼쪽에 유지되고, 이 워크스페이스의 메뉴는 그 옆 열에 놓입니다. 색·글꼴은 콘솔의 `styles/tokens.css`와 Pretendard를 그대로 받아 라이트·다크 테마를 따릅니다. 화면 색은 `public/base.css`의 변수로만 지정하고, 콘솔용 값은 `public/admin-shell.css`가 정합니다.

이 디렉터리는 `admin-supporter-b` 저장소의 pnpm 워크스페이스 패키지입니다. 저장소 `main`이 관리자 검사와 이 패키지의 서버·브라우저 테스트를 통과하면 관리자 콘솔과 함께 배포됩니다. 의존성은 저장소 루트에서 `pnpm install --frozen-lockfile`로 설치하고, 테스트와 단독 실행은 이 디렉터리에서 합니다.

SQLite·미디어·암호화 키는 릴리스 간 같은 `MARKETING_DATA_DIR`을 사용합니다. 외부 채널·AI·알림 키가 필요하면 운영 관리자의 `MARKETING_ENV_FILE`에 마케팅 설정 파일 경로를 지정하세요. 최초 설치와 기동 실패 복구 절차는 [관리자 배포 런북](../docs/DEPLOY.md#마케팅툴)에 있습니다.

이 배포에서 아래 연동 설정표의 콜백·웹훅·MCP 공개 주소에는 `https://admin.support-b.com/marketing`을 사용합니다. 예를 들어 X 콜백은 `https://admin.support-b.com/marketing/oauth/x/callback`입니다. 초대받은 사람이 브라우저에서 워크스페이스를 열 때도 관리자 계정이 필요합니다. 별도 발급한 REST 키와 MCP 승인은 자체 권한으로 동작하며 **팀과 API 키**에서 폐기할 수 있습니다. 서명된 미디어와 제공자 웹훅은 각 기능의 검증 절차를 사용합니다.

## 연동 설정

[.env.example](.env.example)을 `.env`로 복사하고 사용할 기능의 설정을 입력한 뒤 서버를 재시작하세요. 다중 사용자가 접속하는 환경에서는 `APP_ORIGIN`을 사용자가 여는 HTTPS 주소로 설정합니다.

| 기능 | 필요한 설정 |
| --- | --- |
| Google 로그인 | Google OAuth 웹 앱에 `{APP_ORIGIN}/oauth/login/google`을 등록하고 `GOOGLE_LOGIN_CLIENT_ID`, `GOOGLE_LOGIN_CLIENT_SECRET`을 설정합니다. 기존 사용자는 **내 계정**에서 Google을 연결할 수 있습니다. |
| 소셜 계정 연결 | 채널별 OAuth 앱에서 `{APP_ORIGIN}/oauth/{channel}/callback`을 등록합니다. `channel`은 `threads`, `linkedin`, `x`, `facebook`, `instagram`, `youtube`, `tiktok` 중 하나입니다. 채널 이름을 대문자로 쓴 `_CLIENT_ID`와 `_CLIENT_SECRET`을 설정합니다. |
| Instagram·Facebook | Facebook 로그인을 사용합니다. 승인된 페이지와 연결된 Instagram 프로페셔널 계정을 사용할 수 있습니다. |
| LinkedIn 회사 페이지 | `LINKEDIN_ORGANIZATIONS=1`로 설정하고 회사 페이지 주소 또는 ID를 입력해 연결합니다. LinkedIn 앱에 조직 관리·발행 권한이 있어야 합니다. 개인·회사 계정은 작성기에서 별도로 선택합니다. |
| YouTube·TikTok | 발행 대상 계정이 허용하는 공개 범위를 선택합니다. TikTok 사진 발행에는 TikTok에서 소유권을 확인한 공개 HTTPS `APP_ORIGIN`이 필요합니다. 외부 CDN을 함께 쓸 때는 검증된 경로를 `TIKTOK_VERIFIED_URL_PREFIXES`에 쉼표로 구분합니다. 운영 발행에는 채널 앱 승인이 필요합니다. |
| 추가 권한 | 댓글·멘션 수집과 답글, Instagram·Facebook·YouTube 첫 댓글에 필요한 권한은 `SOCIAL_INBOX=1`, 승인받은 LinkedIn 분석 권한은 `LINKEDIN_ANALYTICS=1`로 요청합니다. 설정을 바꾼 뒤 해당 채널을 다시 연결하세요. |
| X 미디어 | 기존 텍스트 전용 연결은 **채널 연결**에서 같은 X 계정에 `media.write`를 추가 승인합니다. 원글과 연속 글의 답글마다 사진 최대 4장이나 GIF·동영상 1개를 첨부할 수 있습니다. |
| AI | Chat Completions 호환 서비스의 `AI_API_KEY`, `AI_MODEL`, 선택 사항인 `AI_BASE_URL`을 사용합니다. |
| 카드뉴스 이미지·템플릿 | `AI_IMAGE_MODEL`로 장별 이미지를 생성하거나 선택한 참고 사진을 편집합니다. `AI_VISION_MODEL`은 참고 사진에서 템플릿을 추출합니다. 이미지와 비전의 주소·키는 각각 `AI_IMAGE_`, `AI_VISION_` 접두사의 `BASE_URL`과 `API_KEY`로 지정합니다. |
| AI 하이라이트·전사 | 글쓰기 AI가 영상의 내장 자막이나 업로드한 SRT·VTT에서 후보를 고릅니다. 자막이 없는 영상의 음성 전사는 SRT 출력을 지원하는 `VIDEO_TRANSCRIPTION_MODEL`과 `VIDEO_TRANSCRIPTION_API_KEY`를 설정하세요. `VIDEO_TRANSCRIPTION_BASE_URL`로 주소를 지정할 수 있습니다. 동일 출처에서는 공통 AI 키를 사용할 수 있습니다. 숏폼 원본은 로컬 파일 또는 Google Drive에서 최대 3시간·10GB까지 읽습니다. |
| 대본 영상 | **숏폼 편집 → 대본으로 영상 만들기**에서 장면 이미지와 문구, 길이와 내레이션을 편집합니다. **AI로 대본 기획**은 소재·링크·문서·게시물이나 프롬프트로 주제 후보를 찾고 장면별 대본을 만들며 `AI_API_KEY`와 `AI_MODEL`을 사용합니다. 내레이션을 넣으려면 TTS 설정도 필요합니다. TTS는 `VIDEO_TTS_MODEL`, `VIDEO_TTS_BASE_URL`, `VIDEO_TTS_API_KEY`를 사용합니다. 화면 문구 합성에는 `rsvg-convert`와 한글 글꼴이 필요합니다. 완성된 클립이나 장면 영상에서 **영상 내보내기**를 열어 SRT 또는 더우인·샤오홍슈·Bilibili용 영상·표지·게시 문구 ZIP을 받을 수 있습니다. |
| 브랜드 규칙 | **페르소나 → 브랜드 규칙**에서 고유명사, 금칙어, 회사 사실, 헷갈리기 쉬운 이름, 필수 문구, 언어별 말투와 CTA를 정합니다. 별도 환경 변수 없이 워크스페이스마다 저장되며, 저장한 뒤 새로 만드는 콘텐츠부터 적용됩니다. AI 글 초안과 성과 글 리믹스는 요청을 시작할 때의 규칙으로 글을 쓰고 완성 원고의 금칙어를 검사합니다. 생성 도중 저장한 변경은 다음 요청부터 적용됩니다. 카드뉴스와 대본에서 지정한 자리에 필수 문구를 모두 담을 수 없으면 편집기에 빠진 문구의 전문과 위치가 표시됩니다. 저장한 초안을 다시 열어도 생성 언어로 확인할 수 있으며, 대본에 직접 지정한 문구와 CTA도 함께 검사합니다. 문구를 고치거나 경고를 확인하고 출력할 수 있습니다. |
| 경쟁사 지표 | Threads는 `COMPETITOR_THREADS=1`, Instagram은 `COMPETITOR_INSTAGRAM=1`을 설정하고 조회용 계정을 다시 연결합니다. 제공자 승인 범위에 따라 외부 프로필과 지표의 공개 범위가 다릅니다. |
| 알림 | 개인·워크스페이스·계정별 수신 범위는 **알림 설정**에서 정합니다. 메일은 `RESEND_API_KEY`와 `NOTIFICATION_EMAIL_FROM`(기본 `AUTOMATION_EMAIL_FROM`), 브라우저 푸시는 VAPID 키 쌍 `WEB_PUSH_PUBLIC_KEY`, `WEB_PUSH_PRIVATE_KEY`와 연락처 URI `WEB_PUSH_SUBJECT`를 사용합니다. |
| 소재 추출 | 웹 문서와 텍스트 파일을 지원합니다. PDF에는 MuPDF의 `mutool`, 이미지 OCR에는 Tesseract가 필요합니다. 한글 이미지에는 한국어 언어 데이터를 설치하고 `OCR_LANGUAGES=kor+eng`를 설정합니다. |
| 네이버 순위 | `NAVER_CLIENT_ID`, `NAVER_CLIENT_SECRET`으로 블로그·카페·쇼핑의 검색 API 순위를 측정합니다. `DATAFORSEO_LOGIN`, `DATAFORSEO_PASSWORD`를 설정하면 모바일 통합검색 첫 페이지의 노출, 광고 및 플레이스 영역 순위를 별도로 기록합니다. 캡처는 90일간 보관하며 기간·광고주별 ZIP으로 내려받습니다. |
| 스톡 사진 | Pexels는 `PEXELS_API_KEY`, Pixabay는 `PIXABAY_API_KEY`, Unsplash는 `UNSPLASH_ACCESS_KEY`로 연결합니다. |
| 외부 미디어 | Google Drive·Figma·Canva에는 각각 `DRIVE`, `FIGMA`, `CANVA` 접두사의 OAuth 설정을 사용합니다. 콜백은 `{APP_ORIGIN}/oauth/import/{drive 또는 figma 또는 canva}/callback`입니다. **외부 미디어**에서 개인 계정을 연결한 후 가져올 파일이나 프레임을 선택하세요. |
| 외부 피드 | RSS·Atom 주소, GitHub 저장소, YouTube 채널 ID, Telegram 공개 채널을 등록합니다. Reddit 최신 글은 승인된 앱의 `REDDIT_CLIENT_ID`, `REDDIT_CLIENT_SECRET`, 앱과 운영자 연락처를 식별하는 `REDDIT_USER_AGENT`를 설정합니다. |
| 콘텐츠 소재 검색 | `IDEA_SEARCH_BRAVE_KEY`를 설정하면 웹·YouTube·Reddit·X 공개 검색 결과를 소재로 저장할 수 있습니다. 글쓰기 AI를 설정하면 페르소나별 검색어를 제안합니다. |
| 공개 글쓰기 스타일 분석 | Threads는 프로필 검색 권한이 있는 `PUBLIC_STYLE_THREADS_TOKEN`, X는 타임라인 읽기용 `PUBLIC_STYLE_X_BEARER`를 사용합니다. LinkedIn은 `PUBLIC_STYLE_BRAVE_KEY`로 프로필 이름과 일치하는 검색 색인의 게시물 발췌를 읽습니다. `PUBLIC_STYLE_AI=1`을 켜면 방문자가 외부 AI 분석을 선택할 수 있습니다. 키가 없어도 직접 입력한 글 5~10개로 표현 빈도를 확인할 수 있습니다. |
| 구글 리뷰 QR | 매장 검색에는 Places API (New)의 `GOOGLE_PLACES_API_KEY`가 필요합니다. 매장 ID나 리뷰 링크가 있으면 검색 없이 QR을 생성할 수 있습니다. |

채널 연결과 실제 발행은 서로 다른 작업입니다. 작성기에서 발행 또는 예약을 선택하면 지정한 계정으로 전송합니다. 채널 결과를 확정할 수 없을 때는 **채널 연결 → 발행 결과**에 해당 상태를 표시합니다.

### 검토와 다운로드 승인

**검토·승인**에서 한 단계 또는 내부 검토 후 최종 승인을 선택하고 담당자를 지정합니다. 카드뉴스와 영상은 언어판과 채널 패키지마다 승인받습니다. 담당자는 미리보기와 수정 이력을 열어 보고 의견을 남길 수 있습니다. 승인 메일은 15분 단위로 모아 보내고, 예약 원고는 24시간과 1시간 전에 미결 항목을 확인합니다.

### 소셜 인박스

X DM은 `SOCIAL_INBOX=1`과 Pro 이상에서 인박스의 **X DM 연결**로 별도 동의합니다. X DM·멘션은 수동 새로고침으로 가져옵니다. Threads 멘션에 답하려면 멘션 권한을 승인하고, Instagram 멘션은 연결된 Facebook 페이지의 서명 웹훅에서 수신합니다. [포스테디 인박스 안내](https://www.posteady.com/ko/features/social-media-inbox)

### 댓글·DM 자동 응답

Instagram·Facebook 수신에는 공개 HTTPS `APP_ORIGIN`, `SOCIAL_MESSAGING=1`, 임의의 검증 문자열 `META_WEBHOOK_VERIFY_TOKEN`이 필요합니다. Meta 앱 대시보드에 `{APP_ORIGIN}/webhooks/meta/instagram`을 Instagram 객체 콜백으로, `{APP_ORIGIN}/webhooks/meta/facebook`을 Page 객체 콜백으로 등록하세요. Instagram에서는 `mentions`, `comments`, `messages`, `messaging_postbacks`, `messaging_seen`을, Page에서는 `feed`, `messages`, `messaging_postbacks`, `message_reads`를 구독합니다. 채널 계정을 다시 승인한 뒤 **DM과 자동 응답 → 수신 시작**을 누르면 연결된 페이지를 구독합니다. [Meta 웹훅 설정](https://developers.facebook.com/docs/graph-api/webhooks/getting-started/webhooks-for-instagram/)

규칙에는 키워드, 대상 게시물, 답글과 DM 문구를 지정합니다. Instagram에서는 오프닝 DM, 팔로우 확인, 이메일 수집을 조합할 수 있습니다. 자료를 이메일로도 보내려면 Resend의 `RESEND_API_KEY`와 검증한 발신 주소 `AUTOMATION_EMAIL_FROM`을 설정합니다. Threads 자료 신청과 YouTube 키워드 답글은 **댓글 인박스**에서 동기화를 켜고 **DM과 자동 응답**에서 수신을 시작한 계정의 게시물을 처리합니다. 링크 클릭 집계는 규칙에서 켤 수 있으며, 집계 링크는 공개 `APP_ORIGIN`을 사용합니다. [포스테디 자동화 가이드](https://www.posteady.com/docs/ko/user-guide/automation) · [Instagram 비공개 답글](https://developers.facebook.com/docs/instagram-platform/private-replies/) · [Resend 메일 API](https://resend.com/docs/api-reference/emails/send-email)

### 개인 계정과 팀

**내 계정**에서 로그인 수단을 추가하고 이름과 비밀번호를 바꿀 수 있습니다. 탈퇴 화면에서는 조직별로 지워질 데이터와 넘겨줄 데이터를 확인합니다. 공유 조직을 소유하고 있으면 새 소유자를 지정합니다. 단독 조직의 예약·파일은 삭제하고, 다른 팀에 남길 채널과 원고는 해당 팀에 넘깁니다.

**조직과 팀 관리**에서 이메일 제한 초대를 발급·철회하고, 구성원의 역할과 계정 그룹을 관리할 수 있습니다. 소셜 계정을 같은 조직의 다른 워크스페이스로 옮기기 전에 함께 옮길 게시물과 계정별 원고를 확인할 수 있습니다.

쿠팡 파트너스의 제휴 링크가 있는 글에는 작성기에서 대가성 문구를 설정할 수 있습니다. 브랜드 보이스 기본값이나 게시물별로 표준 문장, 짧은 `[광고]`, Threads 광고 주제 태그를 선택합니다. 승인 미리보기에서 첫 글과 링크가 들어간 답글에 적용된 결과를 확인할 수 있습니다. [포스테디 기능 안내](https://www.posteady.com/ko/coupang-partners)

## 조직 요금제

**요금제와 크레딧**에서 소유자가 7일 체험, 구독, 좌석과 크레딧을 관리합니다. 기본 실행 모드는 `local`입니다. `BILLING_MODE=managed`는 새 조직을 Free로 시작하며, 기존 조직은 소유자가 체험이나 구독을 시작하면 한도를 적용합니다. 체험 시작 때 제공할 AI 크레딧 수는 `BILLING_TRIAL_CREDITS`로 정합니다.

결제를 연결할 때는 Stripe의 `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`와 HTTPS 엔드포인트 `/webhooks/stripe`를 설정합니다. 서버의 Stripe API 버전은 `2024-06-20`입니다. `BILLING_PRICES`는 내부 상품명과 해당 Stripe 원화 Price ID를 연결하는 JSON 객체입니다. 월 구독 키는 `creator`, `pro`, `team`, `rank`이고, 추가 자리는 `accounts`, `seats`, `spaces`입니다. 네이버 캡처 전체 이용은 `captures`에 운영자가 설정한 원화 정기 가격을 연결합니다. 별도 구매 전에는 조직당 무료 키워드 3개를 지정할 수 있습니다. 연간 상품은 같은 키에 `_year`를 붙입니다. 일회성 충전은 플랜별로 `creator_credit`, `pro_credit`, `team_credit`에 연결합니다. 구성한 상품만 결제 화면에 표시됩니다.

Stripe 웹훅에서는 `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.expired`, `checkout.session.async_payment_failed`, `invoice.paid`, `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`를 받습니다. 충전 환불은 `charge.refunded`, `refund.created`, `refund.updated`, `refund.failed`, `charge.refund.updated`를 구독합니다. 공급자에서 확인한 환불액에 따라 크레딧을 회수하고, 이미 사용한 수량은 소유자에게 표시합니다. 고객 포털 구성을 직접 지정하려면 `STRIPE_PORTAL_CONFIGURATION`을 사용합니다.

관리형 콘텐츠 플랜은 조직 전체의 미디어 저장 바이트와 등록한 피드 구독 수를 합산합니다. REST 키로 보낸 요청과 MCP가 실행한 워크스페이스 데이터 요청은 같은 월간 한도를 사용합니다. 사용량은 **요금제와 크레딧**에서 확인할 수 있습니다. [포스테디 요금표](https://www.posteady.com/ko/pricing) · [조직 크레딧 관리](https://www.posteady.com/docs/ko/user-guide/plans-and-credits)

### 제휴 추천과 정산

**제휴 프로그램**에서 추천 코드를 등록하고 채널별 링크를 만듭니다. 가입 전 60일 안에 마지막으로 방문한 유효 링크에 귀속합니다. 첫 구독 20% 할인은 `AFFILIATE_STRIPE_COUPON`에 연결한 Stripe의 일회 적용 쿠폰을 사용합니다. 대시보드는 방문·가입·체험·결제와 실제 구독·좌석 결제액에서 적립한 30% 수수료를 원화로 표시합니다. 연간 구독은 12개월로 나누고 환불을 반영합니다. [제휴 조건](https://www.posteady.com/ko/affiliates)

정산 문의 주소는 `AFFILIATE_CONTACT_EMAIL`입니다. 운영자는 앱의 `DATA_DIR`에서 `rtk proxy node server/affiliate-settlements.js preview CODE YYYY-MM`으로 월말 잔액을 조회하고 `review CODE`로 지급 대상과 영수증을 대조합니다. 실제 Wise 송금이 끝나면 `record CODE YYYY-MM KRW WISE_REFERENCE --reviewed`로 금액과 이체 번호를 기록합니다.

## REST와 MCP

**팀과 API 키**에서 발급한 키는 워크스페이스 한 곳에만 적용됩니다. `Authorization: Bearer <키>`로 REST API를 호출합니다. `GET /api/accounts`, `GET /api/posts`, `POST /api/posts`, `GET /api/analytics`가 기본 진입점입니다. 원고를 수정하거나 예약을 취소할 때는 조회 응답의 최신 `version`을 `PATCH /api/posts/{id}`에 함께 보냅니다.

stdio MCP 클라이언트에서 Node.js로 `server/mcp.js`의 절대 경로를 실행하고 환경 변수 `WORKSPACE_URL`과 `WORKSPACE_API_KEY`를 전달하세요. 사용 가능한 도구에는 초안 작성, 계정·예약 조회, 예약과 취소, 카드뉴스 저장, 성과 조회가 있습니다.

원격 MCP 클라이언트에는 `{APP_ORIGIN}/mcp`를 등록합니다. OAuth 승인 화면에서 워크스페이스와 읽기·쓰기 권한을 선택합니다. **팀과 API 키 → 연결한 AI 앱**에서 승인을 철회할 수 있습니다. 사용자 기기 밖의 클라이언트가 접속하려면 해당 서버에 접근 가능한 HTTPS 주소가 필요합니다. 브라우저에서 MCP 요청을 직접 보내는 호스트는 해당 HTTPS 출처를 `MCP_ALLOWED_ORIGINS`에 쉼표로 구분해 등록합니다.

## 검증

```sh
rtk proxy pnpm test
rtk proxy pnpm test:ui
```

단위·HTTP 통합 테스트는 임시 SQLite를 사용합니다. 영상 검증에는 FFmpeg와 FFprobe가 필요합니다. UI 테스트는 설치된 Chrome에서 임시 서버를 열어 무료 도구, 계정·팀 관리, 원고 작성, 자료 다운로드, DM 규칙 저장 및 답장을 확인합니다. `PLAYWRIGHT_CHANNEL`로 다른 설치 채널을 지정할 수 있습니다. 외부 서비스 테스트에서는 모의 응답과 업로드 서버를 사용합니다.
