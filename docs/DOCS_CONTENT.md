# 문서 사이트 콘텐츠 편집 (/docs-content)

docs.support-b.com의 도입 가이드·용어 사전·저자를 이 콘솔에서 편집합니다. 원고 검증, 충돌 감지(sha 비교), GitHub 커밋은 docs 저장소의 `/api/internal/content/*`가 처리하고, 이 콘솔은 서버에서만 그 API를 호출합니다. 브라우저에는 키가 전달되지 않습니다.

## 권한과 기록

- 메뉴: 사이드바 **문서 사이트** 그룹. 권한 `docs.edit`(운영자·최고 관리자).
- 모든 호출은 Google 로그인과 2단계 인증을 마친 세션(`requireAdminPermission('docs.edit')`)에서만 나갑니다.
- 쓰기 요청은 `X-Admin-Actor`에 관리자 ID(`admin_users.id`)를 보냅니다. docs D1 `admin_audit`와 커밋 trailer에 `main-admin:<ID>`로 남습니다. slug 기반 원고라 이 콘솔의 `admin_audit_logs`(entity_id가 UUID)에는 남기지 않습니다.

## 설정

| 이 콘솔 | docs Pages | 값 |
| --- | --- | --- |
| `DOCS_CONTENT_TOKEN` | `CONTENT_ADMIN_TOKEN` (Secret) | 같은 64자리 hex. `openssl rand -hex 32`. 대화 조회 키와 다른 값 |
| `DOCS_ORIGIN` (선택) | — | 프리뷰를 연결할 때만. https만 허용 |

배포 순서: docs에 `CONTENT_ADMIN_TOKEN`과 내부 API를 먼저 배포 → 이 콘솔에 `DOCS_CONTENT_TOKEN` 설정 후 배포. 키가 없거나 다르면 화면에 연결 설정 안내가 나옵니다.

## 동작

- **초안 저장**은 `content/drafts/<slug>.json`에 쓰고 공개본을 바꾸지 않습니다. **발행**은 공개 원고 저장과 초안 제거를 한 커밋으로 처리합니다. 저장 성공은 커밋 성공이며, Pages 배포가 끝나야 사이트에 반영됩니다.
- 다른 관리자가 먼저 저장했다면 docs가 409로 거부합니다. 화면의 내용을 복사해 두고 새로고침해 합칩니다.
- 본문은 Markdown 원문으로 편집합니다. 본문 이미지는 docs 저장소 `public/uploads/`에 즉시 커밋됩니다(5MB 이하 PNG·JPG·GIF·WebP).
- 아직 지원하지 않는 것: 새 용어 추가, 글의 FAQ·대표 이미지·검색어 편집(기존 값은 유지), 모아 챗봇 지식 편집(API는 준비됨), 문서형(WYSIWYG) 편집기.
- 서버 액션 본문 한도는 `next.config.ts`에서 6MB로 올렸습니다(원고 최대 200,000자, 이미지 5MB).
