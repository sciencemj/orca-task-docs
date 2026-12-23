# orca-task-docs

Orca 플러그인. 작업 문서를 Notion 대신 저장소 안의 파일로 두고, Orca 안에서 바로 읽고 결정·피드백을 남기는 것이 목표입니다.

상태: 시작 전. 아직 코드는 없습니다.

## 왜

auto-battle식 프로젝트 관리([role-team-orchestrator](https://github.com/sciencemj/role-team-orchestrator))는 작업과 문서를 Notion에 정리했습니다. 정리는 잘 되지만 불편한 점이 있습니다.

- Orca와 Notion 사이를 왔다 갔다 해야 합니다.
- Notion에서 쓴 의견이 에이전트에게 바로 가지 않습니다. 결정(U 작업)은 결국 채팅으로 따로 전해야 했습니다.
- 에이전트는 MCP 도구로 Notion 페이지를 만들고 고쳐야 해서 번거롭고, 저장소의 `docs/`와 내용이 둘로 나뉩니다.

## 목표

1. **에이전트는 그냥 파일을 씁니다.** 작업 문서는 저장소 안의 마크다운 파일입니다. 에이전트는 MCP 없이 평소처럼 파일을 만들고 고칩니다.
2. **사용자는 Orca 안에서 읽습니다.** 플러그인 패널에 작업 보드(상태별, 큰 작업 T별)와 문서 보기를 띄웁니다.
3. **그 자리에서 결정과 피드백을 남깁니다.** U(사용자 결정) 문서에서 선택지를 고르거나 의견을 쓰면, 그 내용이 파일에 기록되고 오케스트레이터에게 전달됩니다.

## 처음 정할 것 (초안)

- 작업 파일 위치와 형식. 예: `tasks/T12/C12-1.md`에 frontmatter(`id`, `title`, `status`, `agent`, `parent`)와 본문(목표, 범위, 결과)
- U 문서 형식. 질문, 선택지, 사용자 답, 결정 시각
- 피드백을 에이전트에게 전하는 방법. 파일에 쓰고 Orca 메시지(`orca orchestration send`)로 알리는 방식 등
- 플러그인 종류. `orca plugin create --template` 중 `panel`, `components`, `worker-panel` 비교
- 작업 ID 규칙은 role-team-orchestrator와 같게. `T<n>`, `<역할 글자><n>-<순번>`(C 코더, D 디자이너, S 사운드, P 기획자, B 측정, R 리뷰, O 오케스트레이터, U 사용자 결정)

## 참고

- 기존 방식: role-team-orchestrator 스킬의 Notion·Slack 절
- Orca 플러그인 명령: `orca plugin create`, `orca plugin dev watch`, `orca plugin check`
