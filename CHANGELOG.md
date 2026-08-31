# 변경 이력

## [0.1.0] — 2026-08-31

첫 공개 릴리스.

### 기능

- Claude Code 세션 목록을 사이드바 웹뷰로 표시
- **그룹(폴더)** — 만들기, 드래그로 넣기, 이름 바꾸기
- **핀** — `고정` 그룹으로 항상 맨 위에
- **색상** — 임의 HEX (기본 팔레트 10색)
- **이모지 태그** — 라벨 앞 원형 태그
- **보관** — 맨 아래 `보관` 그룹으로 내리기
- **검색** — 제목·세션ID, 툴바 `⌕` 로 대화 내용 전문 검색과 발췌 표시
- **모든 프로젝트 보기** — 현재 워크스페이스 밖 세션까지
- 제목은 공식 사이드바와 같은 우선순위 (`사용자지정 > AI제목 > 마지막 프롬프트 > 요약 > 첫 프롬프트`)
- transcript 파싱 결과를 `globalStorage/scan-cache.json` 에 mtime+size 키로 캐시

### 설정

| 키 | 기본값 |
|---|---|
| `claudeSessions.allProjects` | `false` |
| `claudeSessions.autoRefreshSeconds` | `10` |
| `claudeSessions.titleSource` | `official` |

### 참고

- 네트워크를 쓰지 않는다. `vscode`, `node:fs`, `node:path`, `node:os`, `node:readline` 만 사용
- 핀·그룹·색상은 `globalState`(로컬)에 저장하며 클라우드 동기화하지 않는다
- 세션을 열 때 공식 `anthropic.claude-code` 확장의 `claude-vscode.editor.open` 커맨드를 호출한다
