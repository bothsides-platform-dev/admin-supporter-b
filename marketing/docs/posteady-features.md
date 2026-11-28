# 포스테디 기능 한눈에 보기

포스테디(Posteady)에서는 글감 하나를 채널별 글·카드뉴스·영상으로 만들고, 7개 소셜 채널에 예약한 뒤 댓글과 성과까지 확인할 수 있다. 아래 업무명을 누르면 해당 기능과 화면 예시로 이동한다. 2026년 11월 25일 한국어 사이트 기준이다. [공식 기능 목록][features] · [사용 가이드][guide]

| 하고 싶은 일 | 쓸 수 있는 기능 |
| --- | --- |
| [실제 작업 화면부터 보기](#workspace) | 같은 글의 Threads·LinkedIn 미리보기, 카드뉴스 입력 창, 주간 캘린더, 엑셀 양식 |
| [글감 찾기·브랜드 말투 정하기](#planning) | 채널 구독, AI 소재 검색, 페르소나, 금칙어, 언어별 설정 |
| [글·카드뉴스·영상 만들기](#creation) | AI 초안, 성과 좋은 글 리믹스, 카드뉴스, 릴스·쇼츠, 긴 영상 자르기, 미디어 관리 |
| [채널에 맞춰 예약하기](#publishing) | 7개 채널 즉시·예약 발행, 달력, 발행 시간표, 반복·대량 예약, 자동 리포스트 |
| [댓글·DM에 응대하기](#inbox) | 통합 인박스, 미답변 필터, AI 추천 답글, 키워드 자동 응답, 자료 발송·리드 수집 |
| [성과·경쟁사·검색 순위 보기](#analytics) | 계정·게시물 지표, AI 보고서, 경쟁사 추적, 네이버 키워드 순위 |
| [고객사와 협업하기](#team) | 고객사 계정 연결 링크, 워크스페이스, 역할별 권한, 검토·승인, 알림 |
| [외부 도구 연결하기](#integrations) | REST API, MCP·AI 에이전트, Figma, Canva, Google Drive |
| [무료 도구 써보기](#free-tools) | 사진 비율 조정, 유튜브 수익 계산, 구글 리뷰 QR, 채널별 글쓰기 스타일 분석기 3종 |
| [이용 조건 확인하기](#plans) | 플랜별 기능·한도, 무료 체험 제한, 네이버 순위 전용 플랜, 출시 예정 기능 |

<a id="workspace"></a>

## 로그인해서 직접 확인한 화면

스튜디오에서 **새 게시물 → 직접 작성**을 열고 같은 문장으로 Threads와 LinkedIn을 선택했다. 입력한 23자는 Threads에서 **23/500**, LinkedIn에서 **23/3000**으로 표시됐다. 오른쪽 채널 탭을 바꾸자 같은 문장이 각 채널의 게시물 모양으로 바뀌었다. [콘텐츠 스튜디오][studio]

![로그인한 글 작성기에서 Threads와 LinkedIn의 글자 수를 비교하고, 오른쪽 휴대폰 화면에서 Threads 게시물을 미리 본 모습](assets/posteady/workspace-composer.png)

| 직접 열어 본 메뉴 | 조작과 결과 |
| --- | --- |
| 콘텐츠 스튜디오·게시물 | SNS 계정을 연결하기 전에도 글 초안·카드뉴스·영상 제작으로 들어갈 수 있었다. 게시물 목록에는 게시된 글, 예약된 글, 임시 저장, 템플릿, Top 10 탭이 있었다. [스튜디오][studio] · [게시물 목록][app-posts] |
| 카드뉴스·영상 | 새 카드뉴스에서 ‘링크’를 ‘프롬프트’로 바꾸자 요청 문구와 미디어 입력 칸이 열렸다. 영상의 ‘롱폼 → 숏폼’에서 ‘파일’을 고르자 최대 3시간·10GB의 원본 또는 Google Drive 파일을 선택할 수 있었다. [카드뉴스][app-carousel] · [영상][app-videos] |
| 캘린더·분석·대화 | 월간에서 주간으로 바꾸자 11월 22~28일의 시간대별 달력이 열렸다. 이 워크스페이스에는 연결된 SNS 계정이 없어 성과 분석과 댓글·DM 화면에 계정 연결 안내가 표시됐다. 아래 성과 수치와 댓글 사례의 출처는 공식 데모·가이드다. [캘린더][app-calendar] · [분석][app-analytics] · [대화][app-inbox] |
| 네이버 순위 | ‘엑셀로 추가 → 양식 내려받기’를 눌러 받은 파일을 열었다. 실제 통합 문서에 **네이버 순위**와 **작성 방법** 시트가 있었고, 등록 창에서는 키워드·링크와 선택 항목인 광고주·메모·지역·시각을 안내했다. [네이버 순위][app-rank] |

<details>
<summary>로그인한 콘텐츠 스튜디오 첫 화면 보기</summary>

![아직 SNS 계정을 연결하지 않은 스튜디오에서 AI 글 초안, 카드뉴스, 영상 중 시작할 작업을 선택하는 화면](assets/posteady/workspace-studio.png)

*예약·발행에 필요한 계정 연결 버튼이 세 가지 제작 메뉴 아래에 있다.* [콘텐츠 스튜디오][studio]

</details>

### 소재 하나로 만들 수 있는 결과물

![소재를 글·카드뉴스·릴스와 쇼츠로 가공해 7개 채널에 배포하는 포스테디 공식 설명 화면](assets/posteady/content-overview.png)

*공식 소개 데모를 캡처한 화면. 왼쪽의 링크·이미지·영상·글·파일이 가운데의 세 가지 제작 형식을 거쳐 오른쪽 채널로 이어진다.* [원소스 멀티유즈][repurposing]

<a id="planning"></a>

## 글감과 브랜드 말투

| 기능 | 할 수 있는 일 | 공식 출처 |
| --- | --- | --- |
| 브랜드 보이스·페르소나 | 내 게시물, 참고할 공개 계정, 브랜드 설명이나 글 샘플에서 첫 문장·글 전개·행동 유도 문구(CTA)의 패턴을 뽑는다. 계정당 최대 두 가지 페르소나를 만들어 비교할 수 있다. 계정 연결 전에도 브랜드 자료로 시작할 수 있다. | [브랜드 보이스][voice] · [페르소나 가이드][personas] |
| 브랜드 규칙·현지화 | 고객사별 정식 명칭, 틀리기 쉬운 표기, 금칙어, 회사 정보를 저장한다. 결과에서 해당 표현이 쓰인 위치를 확인한다. 언어별 호칭·글꼴·영상 템플릿·마지막 CTA도 정할 수 있다. | [브랜드 규칙][rules] · [현지화][localization] |
| 콘텐츠 소재 검색·생성 | 웹·YouTube·Reddit·X에서 페르소나가 제안한 검색어나 직접 입력한 키워드로 소재를 찾는다. AI가 새 주제를 제안하거나 업로드한 파일에서 글감을 뽑는 방법도 있다. | [소재 자동 검색][idea-generator] · [소재 생성 방법][studio-guide] |
| 외부 콘텐츠 피드 | 블로그·RSS, 소셜 계정, Reddit, GitHub 릴리스, Telegram 공개 채널 등을 구독한다. OPML로 구독 목록을 가져오고, 새 글을 플랫폼별로 걸러 그리드나 표로 본 뒤 초안에 재활용한다. | [외부 콘텐츠 피드][curation] · [소스 관리][ideas-guide] |
| 휴대폰에서 공유 | Android는 설치한 웹앱, iPhone은 단축어로 다른 앱의 링크를 보낸다. 게시물 초안을 만들거나 아이디어로 저장하고, 사진·영상만 라이브러리에 담을 수도 있다. | [모바일 공유][share] · [사용 방법][share-guide] |

![NASA 인스타그램 계정의 공개 게시물 10개로 실행한 한국어 브랜드 보이스 분석 결과](assets/posteady/brand-voice-public-analysis.png)

*직접 실행. 공개 분석 화면에서 Instagram과 한국어를 고르고 `@nasa`를 입력했다. 결과에 게시물 10개가 표시됐고 ‘Hook’을 펼치자 첫 문장 패턴과 예시가 나왔다.* [비회원 분석 화면][voice-demo]

<details>
<summary>외부 피드의 표 보기와 금칙어 표시 화면</summary>

![외부 피드 샘플 8개를 날짜·채널·제목·본문별로 보여 주는 표](assets/posteady/content-feed-table.png)

*직접 조작한 공개 샘플. 그리드에서 표 보기로 바꾸고 첫 글의 ‘재활용’을 눌렀을 때 회원가입 창이 열렸다.* [아이디어 화면][ideas-app]

![카드뉴스 두 장에 남은 금칙어와 해당 문구를 보여 주는 안내](assets/posteady/brand-rules.png)

*공식 사용 가이드의 확대 화면. 카드뉴스 몇 장의 어느 문구를 고쳐야 하는지 보여 준다.* [브랜드 규칙][rules]

</details>

<a id="creation"></a>

## 글·카드뉴스·영상 제작

| 만들 것 | 입력부터 결과물까지 | 공식 출처 |
| --- | --- | --- |
| 글과 채널별 초안 | 링크·파일·메모·프롬프트에서 글을 만들고, 링크 속 이미지 글자도 읽을 수 있다. 채널별 말투·분량 조정, 맞춤법·번역·자연스럽게 다시 쓰기, AI 이미지 생성이 가능하다. 스튜디오에서 소재 → 초안 → 예약 완료 → 게시 완료 순서로 관리한다. 쿠팡 파트너스 링크에는 대가성 문구를 넣는다. | [AI 글쓰기][ai-writing] · [콘텐츠 스튜디오][studio-guide] · [AI 도구 목록][pricing] |
| 기존 글의 새 버전 | 이미 올린 글을 다른 페르소나로 다시 쓰거나, Threads·X·LinkedIn·Instagram에서 성과가 좋았던 내 글 최대 5개를 골라 한 초안으로 리믹스한다. 소재와 초안을 카드뉴스나 릴스 대본으로 전환할 수도 있다. | [베스트 콘텐츠 리믹스][remix] · [원소스 멀티유즈][repurposing] |
| 카드뉴스 | 링크·텍스트·파일·게시물 또는 프롬프트에서 장별 기획·문구·이미지를 만든다. 참고 카드뉴스의 레이아웃을 템플릿으로 추출하고 글꼴·색·로고·마지막 장을 편집한다. 캐러셀로 예약하거나 ZIP·PDF, 음악을 넣은 슬라이드 영상 등으로 내보낸다. | [카드뉴스 제작][carousel] · [편집·다운로드][carousel-guide] |
| 새 릴스·쇼츠 | 링크나 메모에서 장면별 대본을 쓰거나 직접 촬영한 사진·영상으로 구성한다. 내레이션, 자막, 배경음악, AI 이미지·영상 장면을 추가한다. 기본 세로 영상은 1080×1920이며 최대 3분이다. Pro 이상은 본인 목소리 복제를 지원한다. | [AI 릴스][ai-video] · [릴스·쇼츠 가이드][videos-guide] · [요금제][pricing] |
| 긴 영상에서 숏폼 클립 | 인터뷰·웨비나 등에서 AI가 하이라이트 후보를 제안한다. 직접 구간을 고르거나 화자 추적, 2인 분할·3인 화면, 무음 제거, 자동 자막을 적용한다. 이미 만든 SRT·VTT 자막도 가져올 수 있다. | [롱폼 → 숏폼][clips] · [클립 설정][clips-guide] |
| 영상 편집·언어판 | 개요 화면에서 장면과 문구를 바꾸고 타임라인에서 영상·음성·자막의 위치와 길이를 고친다. 다른 언어판·화면 비율·자막 없는 영상·자막 파일도 만들 수 있다. Douyin·샤오홍슈·Bilibili용 영상은 표지와 게시 문구를 ZIP으로 받아 직접 올린다. 카드뉴스용 묶음은 Douyin·샤오홍슈를 지원한다. | [영상 편집기][editor] · [카드뉴스 내보내기][carousel-guide] |
| 미디어 라이브러리 | 사진·영상·문서를 파일당 최대 4GB까지 올리고 폴더·태그로 분류한다. Google Drive·Canva·Figma·외부 URL에서 가져오거나 편집기에서 Pexels·Pixabay·Unsplash 자료를 고른다. 사진·영상으로 게시물을, 문서로 AI 초안을 만든다. | [미디어 관리][media] · [편집기 미디어][editor] |

<details>
<summary>로그인한 카드뉴스 입력 창과 롱폼 영상 선택 화면</summary>

![새 카드뉴스에서 프롬프트 탭을 선택하면 요청과 사진·영상을 넣을 수 있는 입력 칸이 열린다](assets/posteady/workspace-carousel.png)

*카드뉴스 입력 방식은 링크·검색·프롬프트·게시물·텍스트·파일 여섯 가지다.* [카드뉴스 작업 화면][app-carousel]

![롱폼에서 숏폼을 만드는 작업 화면에서 파일 탭을 선택해 업로드와 구글 드라이브 버튼이 보이는 모습](assets/posteady/workspace-video-source.png)

*롱폼 영상의 파일 입력 단계. 파일을 선택하기 전에 경로와 원본 한도를 확인할 수 있다.* [영상 작업 화면][app-videos]

</details>

![포스테디 영상 타임라인 편집기의 미디어 선택, 세로 미리보기 및 영상·자막 트랙](assets/posteady/video-editor.png)

*공식 사용 가이드의 편집 화면을 확대해 캡처했다. 아래 타임라인에서는 영상과 자막의 위치·길이를 각각 바꿀 수 있다.* [영상 편집기][editor]

<details>
<summary>롱폼 영상에서 숏폼 후보를 고르는 화면</summary>

![긴 원본 영상에서 점수가 붙은 세로 클립 후보 여러 개를 보여 주는 공개 데모](assets/posteady/longform-highlight-demo.png)

*공개 데모의 ‘롱폼 → 숏폼’ 탭을 직접 선택했다. 영상의 점수와 클립은 사이트에서 보여 주는 예시다.* [릴스 소개 데모][ai-video]

</details>

<a id="publishing"></a>

## 발행과 예약

| 예약 방식 | 할 수 있는 일 | 공식 출처 |
| --- | --- | --- |
| 즉시·멀티채널 예약 | 공통 원고를 쓰고 계정별 캡션·미디어·공개 범위를 조정한다. 바로 게시하거나 최대 1년 앞까지 예약하고 캘린더에서 시각을 옮긴다. | [멀티채널 예약][scheduler] · [발행 가이드][publish-guide] |
| 계정별 발행 시간표 | 자주 올리는 요일과 시각을 정해 다음 빈 시간에 글을 배치한다. 충분한 데이터가 쌓이면 최근 게시물의 시간대별 성과 그래프에서 예약 시각을 선택할 수 있다. | [발행 시간표][scheduling-tools] |
| 대량 예약 | 엑셀·CSV 또는 표 붙여넣기로 최대 200행을 등록한다. 오류 행을 고치거나 빼고, 시각을 비운 행은 계정 시간표의 빈칸에 채운다. | [대량 예약][scheduling-tools] |
| 반복 예약 | 며칠·몇 주·몇 달 간격인지, 무슨 요일에 몇 회 또는 언제까지 올릴지 정한다. 회차 하나 또는 남은 회차를 수정·취소한다. 연속 글은 반복 예약할 수 없다. | [반복 예약][recurring] · [사용 조건][scheduling-tools] |
| 자동 리포스트 | Threads·X·LinkedIn에서는 발행 직후부터 30일 이내에 같은 계정이 글을 한 번 다시 공유하도록 설정한다. | [자동 리포스트][scheduling-tools] |

### 채널마다 다른 발행 형식

| 채널 | 지원 형식과 조건 | 공식 출처 |
| --- | --- | --- |
| Instagram | 프로페셔널 계정의 사진·캐러셀·릴스·스토리. 첫 댓글과 공동 작업자를 설정할 수 있고 스토리 음악·투표 스티커 등에는 제한이 있다. | [인스타 예약][ig] |
| Facebook | 페이지의 피드·릴스·스토리. 첫 댓글은 스토리 이외 게시물에서 지원한다. | [발행 가이드][publish-guide] |
| TikTok | 영상·사진. 계정에 허용된 공개 범위와 댓글·듀엣·이어찍기를 설정한다. 앱에서 음원·효과를 마무리할 수도 있다. 첫 댓글은 바로 발행하는 영상에서 지원한다. | [틱톡 예약][tt] · [발행 가이드][publish-guide] |
| YouTube | 일반 동영상·쇼츠, 공개 범위와 첫 댓글을 설정한다. 아동용 동영상에는 첫 댓글을 달 수 없다. | [유튜브 예약][yt] |
| X | 글·GIF·영상, 최대 25개의 연속 글, 커뮤니티 게시. X 발행에는 별도 크레딧이 든다. | [X 예약][xs] · [크레딧 안내][credits] |
| LinkedIn | 개인 프로필·회사 페이지의 글·사진·영상·PDF 문서 캐러셀과 첫 댓글을 지원한다. | [링크드인 예약][li] |
| Threads | 최대 15개의 연속 글에 미디어·주제 태그·링크 미리보기를 붙인다. | [스레드 예약][th] |

<details>
<summary>로그인한 주간 캘린더와 공식 발행 시간표 예시</summary>

![로그인 후 월간에서 주간으로 전환하자 11월 22일부터 28일까지 요일과 시각별로 펼쳐진 예약 캘린더](assets/posteady/workspace-calendar.png)

*직접 전환한 주간 캘린더. 연결된 계정이 없는 상태에서는 예약 목록이 비어 있다.* [캘린더][app-calendar]

![요일별 체크박스로 주 17회 발행하도록 구성한 시간표](assets/posteady/publishing-schedule.png)

*공식 사용 가이드의 예시를 확대해 캡처했다. 한 줄의 시각을 여러 요일에 함께 적용할 수 있다.* [발행 시간표][scheduling-tools]

</details>

<a id="inbox"></a>

## 댓글·DM·고객 응대

| 기능 | 지원 채널과 동작 | 공식 출처 |
| --- | --- | --- |
| 통합 소셜 인박스 | 7개 채널의 댓글을 모아 미답변 건만 보고, AI 추천 답글 3개 중 하나를 골라 원래 채널에 답한다. 게시물별 대화, 검색, 일괄 해결, 댓글 내보내기를 지원한다. | [소셜 인박스][inbox] · [대화 가이드][conversations] |
| 받은 DM·멘션 | Instagram·Facebook·X의 DM을 관리한다. X DM은 Pro 이상에서 별도 연결하고 수동으로 새로고침한다. Instagram·Threads·X의 멘션도 모아 본다. | [지원 채널][inbox] · [DM 연결][conversations] |
| 키워드 댓글 자동화 | Instagram·Facebook 페이지에서는 키워드 댓글에 공개 답글과 버튼이 있는 DM을 보내고 스팸 댓글을 숨길 수 있다. YouTube·TikTok에서는 키워드에 공개 답글을 보낸다. | [채널별 자동화 표][auto-dm] |
| 리드 수집·자료 발송 | Instagram에서 팔로우를 요청하거나 이메일을 받은 뒤 링크를 보내고 주소 목록을 CSV로 받는다. 받은 DM의 키워드 자동 답장도 지원한다. Pro 이상은 Instagram에서 수집한 이메일 또는 Threads 댓글 속 주소로 PDF 자료를 보낸다. 규칙별 발송·열람·클릭을 확인한다. | [자동 DM][auto-dm] · [설정 가이드][automation-guide] |

<details>
<summary>게시물별 미답변 댓글과 답글 화면</summary>

![게시물을 고르면 해당 게시물의 미답변 댓글이 오른쪽에 모이는 소셜 인박스](assets/posteady/social-inbox.png)

*공식 사용 가이드의 예시를 확대해 캡처했다. 왼쪽은 게시물 목록, 오른쪽은 선택한 글의 댓글 스레드다.* [대화 가이드][conversations]

</details>

<a id="analytics"></a>

## 성과 분석·경쟁사·네이버 순위

| 기능 | 볼 수 있는 데이터와 다음 작업 | 공식 출처 |
| --- | --- | --- |
| 내 채널 성과 | 7개 채널의 게시물별 반응과 이전 기간 대비 변화, 팔로워 추이, 게시 시간·요일·형식별 성과를 본다. 팔로워 이력은 연결일부터 쌓이며 제공 지표는 채널마다 다르다. 표를 Excel·CSV·JSON으로 내려받을 수 있다. | [성과 분석][analytics] · [플랫폼별 차이][analytics-guide] |
| AI 보고서 | 게시물에서 반응이 좋았던 주제와 패턴을 찾아 다음 30일 실행 계획을 제안한다. Facebook은 AI 분석 탭을 제공하지 않는다. | [성과 리포트][analytics] · [분석 가이드][analytics-guide] |
| 경쟁사 스파이 | 공개 Threads·Instagram·TikTok 계정의 프로필과 최근 게시물 성과를 비교하고 태그로 묶는다. 성과 좋은 Threads 게시물은 내 브랜드 말투의 초안으로 바꿀 수 있다. Threads 대상 계정에는 공개 여부·연령·팔로워 수 조건이 있다. | [경쟁사 스파이][spy] · [대상 계정 조건][spy-guide] |
| 네이버 순위 기록 | 블로그 글·카페 글·플레이스·쇼핑 상품의 키워드별 순위를 매일 측정한다. 일반 순위·광고 순위·모바일 통합검색 첫 페이지 노출 여부를 확인한다. 플레이스는 검색 지역도 선택한다. | [네이버 순위 체크][rank] · [측정 기준][rank-guide] |
| 키워드·증빙 관리 | 키워드별 측정 시각, 광고주, 메모를 정하고 링크로 AI 키워드를 추천받는다. Excel 일괄 등록, 다시 측정, Excel·CSV 내보내기, 검색결과 캡처 90일 보관·ZIP 다운로드를 지원한다. 캡처는 키워드 3개 무료이며 전체 이용은 추가 구매다. | [키워드 등록][rank-guide] · [순위 관리][rank-manage] |

![게시물 탭에서 주요 성과 지표와 게시물별 수치를 비교하는 공식 데모](assets/posteady/analytics.png)

*공식 소개 페이지의 성과 분석 데모. 게시물별 표에서 어떤 글이 반응을 얻었는지 비교하는 예시다.* [성과 분석 화면][analytics]

<details>
<summary>로그인한 엑셀 등록 창과 날짜별 순위표 예시</summary>

![네이버 순위 메뉴의 엑셀 일괄 등록 창에서 양식 내려받기와 파일 고르기를 제공하는 화면](assets/posteady/workspace-rank-import.png)

*직접 열어 본 일괄 등록 창. 양식은 첫 번째 시트에 데이터를 적고 두 번째 시트에서 작성법을 확인하는 구조다.* [네이버 순위][app-rank]

![네이버 키워드마다 날짜별 순위 변동을 보여 주는 표](assets/posteady/naver-rank.png)

*공식 소개 데모를 캡처했다. 같은 키워드가 일자별로 몇 위였는지 가로로 읽는다.* [네이버 순위 체크][rank]

</details>

<a id="team"></a>

## 고객사·팀 협업과 계정 관리

| 기능 | 할 수 있는 일 | 공식 출처 |
| --- | --- | --- |
| 고객사 계정 연결 | 고객사가 7일 유효한 링크를 열고 각 SNS에서 직접 로그인한다. 연결 링크는 철회할 수 있고, 계정만 연결할 때는 고객사의 포스테디 가입이나 사용자 좌석이 필요하지 않다. | [고객사 계정 연동][client] |
| 워크스페이스·권한 | 고객사별로 소셜 계정·초안·예약·성과를 나눈다. 소유자·관리자·멤버·클라이언트 역할과 추가 권한을 정하고 고객사 담당자도 초대할 수 있다. 계정 그룹, 워크스페이스 간 계정 이동, 조직 단위 결제·크레딧 관리를 지원한다. | [워크스페이스][workspaces] · [역할·초대][members] |
| 검토·승인 | Pro 이상에서 승인 한 단계 또는 검토 후 승인 두 단계로 설정한다. 승인한 글만 예약 시각에 발행하고, 카드뉴스·영상도 승인한 판을 내려받는다. 수정 요청, 변경 비교, 재승인, 담당자 알림과 최대 50건 일괄 처리를 지원한다. | [검토·승인][approval] · [사용 가이드][approvals-guide] |
| 이메일·푸시 알림 | 댓글·DM 알림을 사람·워크스페이스·계정별로 선택한다. 개인 이메일 요약, 기기별 푸시, 고객사 공용 메일을 설정한다. 게시 실패·계정 연결 끊김도 메일로 알린다. 알림 시점은 채널별로 다르다. | [알림 설정][notifications] |
| 개인 계정·제휴 | 이메일·Google 로그인, 이름·비밀번호와 계정 탈퇴를 관리한다. 제휴 프로그램에서는 추천 코드·채널별 링크를 발급하고 방문 → 가입·체험 → 결제 전환, 수수료와 지급 내역을 확인한다. | [계정 관리][account] · [제휴 프로그램][referrals] |

*직접 조작한 공개 승인 데모에서 ‘팀 안에서’를 선택하자 작성자 → 검토 담당 → 승인 담당 순서의 예시로 바뀌었다.* [검토·승인 데모][approval]

<a id="integrations"></a>

## 외부 도구와 AI 연결

| 연결 방식 | 할 수 있는 일 | 공식 출처 |
| --- | --- | --- |
| REST API | 워크스페이스 API 키로 미디어 업로드·가져오기, 게시물 작성·예약·취소, 카드뉴스 생성, 성과 조회, 지원 채널의 댓글 관리를 자동화한다. n8n·Make·Zapier 워크플로에도 연결할 수 있다. | [REST API][api] · [개발자 가이드][developers] |
| MCP·AI 에이전트 | ChatGPT·Claude 등에서 워크스페이스 접근을 승인한 뒤 대화로 카드뉴스를 만들고, 계정별 글을 예약하거나 최근 성과를 조회한다. Codex·Claude Code·Gemini CLI·Cursor 등 도구별 연결 가이드가 있다. 연결 권한은 설정에서 해제한다. | [MCP][mcp] · [에이전트별 연결][agents] |
| Figma·Canva·Drive | Figma 파일 URL로 프레임을 골라 2배 해상도 PNG로 가져오고 여러 장을 캐러셀로 쓴다. Canva 디자인이나 Google Drive 파일도 글 작성기·미디어 라이브러리에서 가져올 수 있다. | [Figma·Canva][figma] · [미디어 가져오기][media] |

<a id="free-tools"></a>

## 가입 없이 쓰는 무료 도구 6종

| 도구 | 입력과 결과 | 공식 화면 |
| --- | --- | --- |
| 인스타 비율·사이즈 맞추기 | 사진을 피드·릴스·스토리 규격으로 조정한다. PNG를 올리고 ‘릴스·스토리 9:16’ → ‘전체 보이기’ → ‘JPG로 저장’을 선택해 **1080×1920 JPEG** 파일을 받았다. | [사진 비율 조정][tool-image] |
| 유튜브 수익 계산기 | 영상 종류·조회수·분야 또는 내 RPM(조회수 1,000회당 수익)으로 예상 금액을 계산한다. ‘쇼츠’와 ‘100만 회’를 선택하자 대부분 분야 기준 추정액으로 **95,100~272,000원**이 표시됐다. | [수익 계산기][tool-youtube] |
| 구글 리뷰 링크·QR 생성기 | 매장을 검색해 리뷰 작성 화면으로 바로 가는 링크와 인쇄용 QR 코드를 만든다. | [리뷰 링크·QR][tool-qr] |
| Threads 글쓰기 스타일 분석기 | 공개 계정명을 입력해 최근 게시물의 말투와 글 구성을 페르소나 카드로 본다. | [Threads 분석기][tool-th] |
| LinkedIn 글쓰기 스타일 분석기 | 공개 프로필을 입력해 게시물의 글쓰기 패턴을 확인한다. | [LinkedIn 분석기][tool-li] |
| X 글쓰기 스타일 분석기 | 공개 계정명을 입력해 최근 글의 문체와 패턴을 확인한다. | [X 분석기][tool-x] |

<details>
<summary>쇼츠 유효 조회수 100만 회를 입력한 계산 결과</summary>

![쇼츠와 유효 조회수 100만 회를 선택한 유튜브 수익 계산 결과](assets/posteady/youtube-calculator.png)

*직접 조작한 무료 계산기. 영상 종류를 롱폼에서 쇼츠로 바꾸자 조회수 입력 안내와 적용 RPM도 함께 바뀌었다.* [유튜브 수익 계산기][tool-youtube]

</details>

<a id="plans"></a>

## 요금제와 이용 조건

공식 요금표의 **월간 결제** 기준이다. 예약 발행은 Creator부터 쓸 수 있고, 팀원 역할·검토 승인·X DM·자료 이메일 발송·본인 목소리 복제는 Pro부터 제공한다. [플랜별 비교표][pricing]

| 플랜 | 월 요금 | 소셜 계정 / 사용자 / 워크스페이스 | 월 AI 크레딧 / 미디어 | 아이디어 소스 / 순위 키워드 | 월 API·MCP 호출 |
| --- | ---: | --- | --- | --- | ---: |
| Creator | 39,000원 | 3 / 1 / 1 | 1,500 / 30GB | 30 / 10 | 10,000 |
| Pro | 99,000원 | 10 / 3 / 5 | 5,000 / 100GB | 100 / 100 | 50,000 |
| Team | 199,000원 | 20 / 5 / 10 | 12,000 / 300GB | 300 / 300 | 200,000 |

- **Custom·네이버 순위 전용.** Custom은 계정·인원·크레딧 등을 협의한다. 순위만 추적할 때는 키워드 100개당 월 10,000원인 전용 플랜을 선택할 수 있다. [요금표][pricing]
- **무료 체험.** 공식 사이트는 결제 정보 없이 7일 체험을 안내한다. 카드뉴스·영상은 체험 중에도 연결 계정에 예약·게시할 수 있지만 파일 다운로드는 제한된다. 미디어 라이브러리의 원본 열기·파일 다운로드·URL 복사도 제한된다. [요금표][pricing] · [카드뉴스][carousel-guide] · [영상][editor] · [미디어][media]
- **크레딧과 추가 구매.** 조직 소유자가 플랜 변경, 계정·워크스페이스·좌석 추가 구매, 크레딧 충전·사용 내역을 관리한다. AI 소재 제안과 인박스 추천 답글은 무료이며, 초안·이미지·영상 생성 및 X 발행은 작업별로 차감한다. [크레딧 안내][credits] · [작업별 차감표][pricing]

### 출시 예정으로 표시된 기능

| 항목 | 확인한 상태 | 공식 출처 |
| --- | --- | --- |
| 마케팅 자동화 파이프라인 | 홈페이지 비교표와 스튜디오 메뉴에 ‘곧 출시’가 표시된다. 소재 수집·선별부터 제작·검수·예약·성과 반영까지 이어지는 흐름을 소개한다. | [홈페이지][home] · [스튜디오][studio] |
| 계정 키우기 | 로그인한 스튜디오 메뉴에서 ‘곧 출시’로 표시된다. | [스튜디오][studio] |
| 블로그 연동 | 로그인한 계정 연결 메뉴에 ‘블로그 연동 (준비중)’으로 표시된다. 현재 예약 발행 대상으로 안내하는 채널은 위의 7개다. | [계정 연결][app-accounts] · [예약 발행][scheduler] |
| 구글 비즈니스 프로필 관리 | 여러 매장의 소식·이벤트·혜택 예약, 리뷰 AI 답글, 전화·길찾기·웹 클릭 보고는 출시 예정이다. 리뷰 작성 링크·QR 생성기는 현재 공개돼 있다. | [출시 예정 안내][gbp] · [리뷰 링크 도구][tool-qr] |

[home]: https://www.posteady.com/ko
[features]: https://www.posteady.com/ko/features
[guide]: https://www.posteady.com/docs/ko
[studio]: https://www.posteady.com/studio
[app-posts]: https://www.posteady.com/posts
[app-carousel]: https://www.posteady.com/carousel
[app-videos]: https://www.posteady.com/videos
[app-calendar]: https://www.posteady.com/calendar
[app-analytics]: https://www.posteady.com/analytics
[app-inbox]: https://www.posteady.com/conversations
[app-rank]: https://www.posteady.com/rank-tracking
[app-accounts]: https://www.posteady.com/accounts
[voice]: https://www.posteady.com/ko/features/brand-voice
[personas]: https://www.posteady.com/docs/ko/user-guide/personas
[voice-demo]: https://www.posteady.com/personas?demo=persona
[rules]: https://www.posteady.com/docs/ko/user-guide/brand-rules
[localization]: https://www.posteady.com/docs/ko/user-guide/localization
[idea-generator]: https://www.posteady.com/ko/features/content-idea-generator
[curation]: https://www.posteady.com/ko/features/content-curation
[ideas-guide]: https://www.posteady.com/docs/ko/user-guide/ideas
[ideas-app]: https://www.posteady.com/ideas
[share]: https://www.posteady.com/ko/features/share-to-content
[share-guide]: https://www.posteady.com/docs/ko/user-guide/share-to-content
[ai-writing]: https://www.posteady.com/ko/features/ai-content
[studio-guide]: https://www.posteady.com/docs/ko/user-guide/create-content
[remix]: https://www.posteady.com/ko/features/best-content-remix
[repurposing]: https://www.posteady.com/ko/features/ai-content-repurposing
[carousel]: https://www.posteady.com/ko/features/carousel
[carousel-guide]: https://www.posteady.com/docs/ko/user-guide/carousels
[ai-video]: https://www.posteady.com/ko/features/ai-video
[videos-guide]: https://www.posteady.com/docs/ko/user-guide/videos
[clips]: https://www.posteady.com/ko/features/ai-clip-maker
[clips-guide]: https://www.posteady.com/docs/ko/user-guide/video-clips
[editor]: https://www.posteady.com/docs/ko/user-guide/video-editor
[media]: https://www.posteady.com/docs/ko/user-guide/media-library
[scheduler]: https://www.posteady.com/ko/features/multi-channel-scheduler
[publish-guide]: https://www.posteady.com/docs/ko/user-guide/publish-and-schedule
[scheduling-tools]: https://www.posteady.com/docs/ko/user-guide/scheduling-tools
[recurring]: https://www.posteady.com/ko/features/recurring-posts
[ig]: https://www.posteady.com/ko/features/instagram-scheduler
[tt]: https://www.posteady.com/ko/features/tiktok-scheduler
[yt]: https://www.posteady.com/ko/features/youtube-scheduler
[xs]: https://www.posteady.com/ko/features/x-scheduler
[li]: https://www.posteady.com/ko/features/linkedin-scheduler
[th]: https://www.posteady.com/ko/features/threads-scheduler
[inbox]: https://www.posteady.com/ko/features/social-media-inbox
[conversations]: https://www.posteady.com/docs/ko/user-guide/conversations
[auto-dm]: https://www.posteady.com/ko/features/auto-dm
[automation-guide]: https://www.posteady.com/docs/ko/user-guide/automation
[analytics]: https://www.posteady.com/ko/features/analytics
[analytics-guide]: https://www.posteady.com/docs/ko/user-guide/analytics
[spy]: https://www.posteady.com/ko/features/competitor-spy
[spy-guide]: https://www.posteady.com/docs/ko/user-guide/competitor-spy
[rank]: https://www.posteady.com/ko/features/naver-rank-tracking
[rank-guide]: https://www.posteady.com/docs/ko/user-guide/rank-tracking
[rank-manage]: https://www.posteady.com/docs/ko/user-guide/rank-tracking-manage
[client]: https://www.posteady.com/ko/features/client-account-connect
[workspaces]: https://www.posteady.com/docs/ko/user-guide/workspaces
[members]: https://www.posteady.com/docs/ko/user-guide/members
[approval]: https://www.posteady.com/ko/features/social-media-approval
[approvals-guide]: https://www.posteady.com/docs/ko/user-guide/approvals
[notifications]: https://www.posteady.com/docs/ko/user-guide/notifications
[account]: https://www.posteady.com/docs/ko/user-guide/my-account
[referrals]: https://www.posteady.com/docs/ko/user-guide/referrals
[api]: https://www.posteady.com/ko/features/api
[developers]: https://www.posteady.com/docs/ko/developers
[mcp]: https://www.posteady.com/ko/features/mcp
[agents]: https://www.posteady.com/ko/ai-agents
[figma]: https://www.posteady.com/ko/features/figma
[tool-image]: https://www.posteady.com/ko/tools/instagram-post-size
[tool-youtube]: https://www.posteady.com/ko/tools/youtube-money-calculator
[tool-qr]: https://www.posteady.com/ko/tools/google-review-link-generator
[tool-th]: https://www.posteady.com/ko/tools/threads-brand-voice-analyzer
[tool-li]: https://www.posteady.com/ko/tools/linkedin-brand-voice-analyzer
[tool-x]: https://www.posteady.com/ko/tools/x-brand-voice-analyzer
[pricing]: https://www.posteady.com/ko/pricing
[credits]: https://www.posteady.com/docs/ko/user-guide/plans-and-credits
[gbp]: https://www.posteady.com/ko/features/google-business-profile
