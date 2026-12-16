# 외부 발행(DEV.to) 파이프라인 계약

> 이 문서는 외부 플랫폼(DEV.to) 초안 발행 파이프라인의 도메인 규칙 정본이다. 헌법은 `AGENTS.md`(§0.4 발행 계약), 절차는 `docs/agents/task-process.md`에, 단계별 실행은 `docs/DEVTO_PUBLISH_RUNBOOK.md`에 있다.

## 본문 변환 (`scripts/post-to-dev.ts`)

- 외부 발행 본문(`body_markdown`)의 사이트 내부 참조는 모두 공개 기본 URL(`BLOG_PUBLIC_BASE_URL`, 기본 `https://wintrover.github.io/`) 기준 절대 URL로 변환되어야 한다. [REQ-EXT-PUB-01]
- 변환 대상은 이미지(`![](...)`, `<img src>`)뿐 아니라 일반 마크다운 링크(`[텍스트](URL)`)를 포함한다. 루트 상대 링크(예: `/evidence/p0d2g/README.md`)가 변환 없이 남으면 DEV.to 도메인에서 깨진 링크가 된다. [REQ-EXT-PUB-02]
- 링크 변환 판별 규칙: 링크 대상이 `/`로 시작하고 `//`로 시작하지 않으면 공개 기본 URL로 해석해 절대화한다. `#` 앵커, `http(s)://` 등 스킴을 가진 절대 URL, `//` 프로토콜 상대 URL, 문서 상대 경로(`./`, `../`)는 변환하지 않고 원문을 유지한다. [REQ-EXT-PUB-03]
- 변환 후 초안 본문에는 루트 상대 링크 대상이 남아 있어서는 안 된다. [REQ-EXT-PUB-04]

## 재실행(초안 재동기화) 계약

- Draft One 재실행이 canonical URL(또는 제목 폴백)으로 기존 초안을 찾으면(adopt), 해당 초안의 본문·제목·태그·설명·canonical을 현재 포스트 원문으로 PUT 갱신한다. 초안은 저장소 포스트가 SSOT이며 DEV.to 초안은 파생 산출물이다. [REQ-EXT-PUB-05]
- 갱신 PUT은 동일 article id를 대상으로 하며 새 POST를 만들지 않고 `published:false`를 유지한다. [REQ-EXT-PUB-06]
- 갱신 PUT이 4xx면 `failed`, 5xx·타임아웃·응답 유실이면 `unknown`으로 종료한다. `unknown`은 성공이 아니며 자동 재POST·자동 재PUT 없이 외부 목록 재조회로만 판정한다(헌법 §0.4 불변). [REQ-EXT-PUB-07]
- 완료 판정의 유일한 증거는 외부 관측(`GET /api/articles/me/all`에서 동일 `id`가 `published:false`)이다. 워크플로 로그의 success는 증거가 아니다. [REQ-EXT-PUB-08]
- 제목 변경으로 canonical URL이 달라진 재실행은 canonical 대신 정규화된 제목이 일치하는 기존 초안을 adopt하고, 같은 article id로 제목·canonical·본문을 PUT 갱신한다. 제목 폴백은 공개되지 않은 초안에만 적용하며, 일치하는 초안이 둘 이상이면 `ambiguous`로 종료하고 아무것도 쓰지 않는다. [REQ-EXT-PUB-09]
- 제목과 canonical이 같은 실행에서 함께 바뀌면 두 키 어느 쪽으로도 기존 초안을 찾을 수 없어 새 초안이 만들어진다. 제목 변경은 canonical을 이전 값으로 고정한 실행과 canonical을 새 값으로 바꾸는 실행으로 나눈다.
- Forem API는 글 삭제 엔드포인트를 제공하지 않는다. `DELETE /api/articles/{id}`는 라우트가 없어 404를 반환한다(실측 2026-11-21). 중복 초안은 DEV.to 대시보드에서 직접 삭제하며, 자동화 경로를 두지 않는다.

## DEV.to 전용 통합본

- `scripts/post-to-dev.ts`의 등록이 대표 영문 포스트 하나와 보조 영문 포스트 하나를 DEV.to 통합 초안으로 지정한다. 대표 경로에 대한 Draft One만 두 포스트의 자료 항목(중복 제거)과 본문 절(번호 절 제목은 합친 순서로 재번호)을 한 본문으로 만들고 두 원본 포스트 링크를 남긴다. 블로그 포스트·canonical URL·사이트맵은 바꾸지 않으며 통합 원고를 별도 블로그 포스트로 저장하지 않는다. [REQ-EXT-PUB-10]
- 통합 초안의 제목·설명은 등록이 지정하고 canonical은 대표 포스트의 canonical이다. Draft One은 대표 canonical과 정확히 하나의 비공개 초안이 일치할 때만 그 id로 PUT한다. 제목 폴백·신규 POST·공개 전환은 허용하지 않는다. 보조 경로에 대한 Draft One은 DEV.to 요청을 보내지 않고 `failed`로 끝난다. [REQ-EXT-PUB-11]
- 통합 초안의 `draft_verified`는 인증 목록에서 같은 id의 통합 제목·대표 canonical·통합 본문 일치와 `published:false`를 관측했을 때만 기록한다. 제목·본문이 다르거나 본문을 관측할 수 없으면 `unknown`이며 중복 초안을 정리하지 않는다. 보조 초안은 관측 확인 후 DEV.to 대시보드에서 직접 정리한다. [REQ-EXT-PUB-12]

## 관련

- [AGENTS.md §0.4](../../AGENTS.md) — 발행 계약(초안 전용·단일 실행 경로·외부 관측)
- [docs/agents/task-process.md](../agents/task-process.md) — 외부 플랫폼 발행 절차
- [docs/DEVTO_PUBLISH_RUNBOOK.md](../DEVTO_PUBLISH_RUNBOOK.md) — 단계별 실행 절차
