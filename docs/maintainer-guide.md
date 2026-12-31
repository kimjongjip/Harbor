# Harbor 개발·Git 게시·배포 절차

## 현재 기준 (2.11.0)

2.0.19는 앱 전체를 1.18.55 코드로 되돌린 배포다(`5152b4d`). 2.0.0~2.0.18의 서버 상주 작업 공간·관리형 대화 탭·여러 AI 질문·worktree 검토 코드는 현재 없다. 아래 1.x 메모는 해당 버전의 구현 기록이며, 이후 바뀐 내용은 항목 안에 현재 동작을 덧붙였다. 2.0.20 이후의 변경은 [CHANGELOG](../CHANGELOG.md)와 이 절을 기준으로 한다.

### 릴리스 순서

1. `node scripts/set-version.mjs X.Y.Z`로 버전을 바꾸고 CHANGELOG.md를 쓴다.
2. 변경과 관련된 테스트와 `npx tsc --noEmit`을 실행한다. 브라우저 테스트(`*.browser.test.ts`)는 파일 하나씩 실행한다. 한 번에 모두 실행하면 Electron 메모리 사용이 크게 늘어난다.
3. `npm run build` 뒤 `node scripts/package-desktop.mjs --staged`로 `release-next/Harbor-win32-x64`를 만든다. 패키지는 이 명령을 실행한 Node를 `runtime/node.exe`로 그대로 넣으므로, Node 24.16 이상(Setup이 고정한 버전, 예: `.runtime\node-v24.22.3-win-x64\node.exe` 또는 같은 공식 zip)으로 실행한다. 그보다 낮으면 스크립트가 중단한다.
4. 패키지를 다른 포트·데이터·프로필과 `HARBOR_DESKTOP_HIDDEN=1`로 띄워 `/api/health` 버전과 페이지 오류를 확인한다. 사용자가 실행 중인 Harbor·터미널은 건드리지 않는다.
5. 폴더를 `release/Harbor-X.Y.Z-win32-x64`로 옮기고 `scripts/desktop-release.mjs`의 `writeDesktopReleasePointer`로 `release/current.json`을 갱신한다. `Start-Harbor-Desktop.ps1 -CheckOnly`로 설치·실행 버전을 확인한다. 새 버전은 사용자가 Harbor를 다시 실행할 때 적용된다.
6. 스테이징한 내용을 검토하고 `npm run audit:publication`을 통과한 뒤 main에 게시한다.
7. 이전 설치본을 정리할 때는 실행 중인 폴더와 `current.json`이 가리키는 폴더를 남긴다. `.runtime/desktop-update.json`이 없으면 `.runtime/updates`의 앱 내 업데이트 복사본도 사용 중이 아니다.

### 화면의 규칙 (2.7.0)

사용자가 토스를 참고해 앱과 PC 화면 전체를 다듬어 달라고 했다. PC와 휴대폰이 같은 규칙을 쓴다. 새 화면도 이것을 따른다.

- **선이 아니라 바탕의 차이로 나눈다.** 바닥은 회색(`--page`), 읽고 만지는 것은 그 위의 흰 판(`--bg`)이다. 판 안의 줄 사이는 여백으로 나눈다. `1px solid`를 새로 넣지 않는다. 표와, 위아래로 스크롤되는 것의 경계만 예외다.
- **약한 단추와 입력칸은 `--fill`**(누르거나 올리면 `--fill-hover`). 반투명이라 회색 바닥과 흰 판 어디에나 맞는다. 고른 것은 `--lift`에 옅은 그림자, 화면 안의 탭은 글자색을 뒤집은 알약(`--text` 바탕, `--bg` 글자)이다.
- **파란색은 그 화면에서 할 일 하나에만 쓴다**(`--primary-bg`). 링크와 글 단추는 `--accent`. 나머지 색은 상태를 뜻할 때만 쓴다: 빨강은 작업 중과 실패, 초록은 입력 대기와 성공, 주황은 사용자의 답이 필요한 것. 보라는 토론방이다.
- **모서리:** 배지 6, 작은 단추 8~10, 단추와 입력칸 10~12, 카드 16~20, 대화 상자 20. 떠 있는 것만 그림자(`0 8px 28px #0000001f`)를 갖고 테두리는 없다.
- **글자:** 제목은 굵고 크게, 설명은 `--muted`, 때와 곳은 `--dim`. PC는 화면 글자 크기의 11/12, 휴대폰은 12px보다 작게 쓰지 않는다. 보통 글자의 대비는 어느 테마에서나 4.5를 넘는다.
- **갈라 놓은 터미널**에서 지금 입력을 받는 칸은 옅은 파란 줄로 알린다(`.terminal-tree-grid:has(> .terminal-tree-divider) > .terminal-card.focused::before`). 이것이 없으면 엉뚱한 칸에 치게 된다.
- 색은 `themes.css`(라이트, 페이퍼), `theme-palettes.ts`(다크 다섯), 휴대폰은 `mobile.css` 맨 위에 있다. 휴대폰은 라이트 하나다. 색을 바꾸면 세 곳을 함께 고친다. `journal.css`와 `team-ask.css`는 PC와 휴대폰이 함께 쓴다.
- 대화 글(터미널 화면, 기본 보기)의 크기, 줄 간격, 폭은 여기에 맞추려고 바꾸지 않는다. CLI의 화면과 줄이 맞아야 한다.
- 그림 장식, 그러데이션, 영어 머리글을 넣지 않는다.
- 팀 방의 책상 그림은 자리가 조금만 모자라도 목록으로 바뀐다(`team-scene-layout.ts`). 둘레 여백이나 머리 높이를 바꾸면 창 1700×920에서 열두 명짜리 팀이 그림으로 나오는지 본다.

**화면의 글 (2.9.0).** 사용자가 "아령을 들고 있어요", "로컬 추정"처럼 AI가 만든 티가 나는 많은 정보와 이상한 작은 글씨를 줄여 달라고 했다. 새 화면을 만들 때 아래 것을 넣지 않는다.

- 그림이나 상태를 말로 다시 설명하는 문장. 캐릭터의 움직임은 두고 설명은 뺀다. 상태는 한 화면에 한 번, 한 낱말로 쓴다("작업 중").
- 값을 어떻게 쟀는지, Harbor 안에서 어떻게 도는지("로컬 추정", "이전 측정", "브리지", "훅", "ACP"). 사용자는 값만 필요하다.
- 같은 뜻의 숫자 두 개(퍼센트와 막대와 "남음"), 모르는 값의 자리 채우기("미확인", "미제공", "미수집"). 모르면 이름까지 보여 주지 않는다.
- 늘 떠 있는 요령과 표어, 제목을 되풀이하는 설명, 아무도 쓰지 않는 개수("4개 터미널 · 3개 AI 연결"), 둘 넘게 이어지는 가운뎃점.
- 12px보다 작은 글자. 배지의 숫자, 사용자가 정한 글자 크기를 따르는 코드와 터미널 줄만 예외다. 제목 아래의 작은 줄은 하나까지다.

남기는 것은 잃거나 되돌릴 수 없는 일의 경고, 오류의 뜻과 다음에 할 일, 사용자의 답이 필요한 상태, 이름, 사용자가 찾는 숫자(한도와 다시 차는 때, 컨텍스트, 비용), 시각, 화면 낭독기를 위한 이름이다. 가끔 필요한 자세한 것은 그 요소의 `title`에 둔다(PC만). 시각은 `src/client/when.ts`의 `clock`("15:12")과 `when`("어제 15:12")으로만 쓴다. 브라우저의 한국어 형식은 판마다 다르다("PM 3:12").

### 캐릭터 그림과 움직임 (2.11.0)

사용자가 원한 것은 "일할 때는 진짜 일하는 것처럼, 쉴 때는 얼마나 쉬었는지에 따라 다르게"다. 그림은 Codex가 그렸다. 전에는 SVG 조각을 CSS 애니메이션으로 움직였는데, 애니메이션이 하나라도 보이면 창 전체가 1초에 60번 다시 그려졌다.

| 파일 | 하는 일 |
|---|---|
| `public/crew/<캐릭터>-<자세>.webp` | 자세마다 그림 네 장을 옆으로 이은 띠(1280×292, 한 장 320×292, 투명, 발은 y=287). `<캐릭터>-face.webp`는 얼굴 |
| `src/client/crew-cast.ts` | 캐릭터 일곱, CLI마다의 기본 캐릭터, 동료에게 캐릭터 나눠 주기, 그림의 판 번호 `crewEdition` |
| `src/client/crew-poses.ts` | 자세마다 네 장을 언제 바꾸는지, 쉰 시간에 따른 자세, 도구 이름과 상태를 자세로 바꾸기, 함께 놀기 |
| `src/client/crew-screen.ts` | 터미널 화면의 줄을 읽어 지금 하는 일을 자세로 바꾸기 |
| `src/client/crew-motion.ts` | 캐릭터 설정, 움직여도 되는지, 그림을 바꾸는 타이머 하나, 쉰 시간을 보는 시계 하나 |
| `src/client/CrewCharacter.tsx`, `CrewScene.tsx` | 캐릭터 하나, 둘 이상이 함께 있는 장면 |
| `src/client/TerminalCrew.tsx`, `CrewDemo.tsx` | 터미널 오른쪽 패널, 미리보기 |
| `src/server/terminal-rest.ts` | 언제부터 쉬는지, 마지막 일이 어떻게 끝났는지 |

- **움직임은 그림을 바꾸는 것뿐이다.** `onStage`의 타이머 하나가 다음에 바꿀 때까지 자고, 그때 `<image>`의 `x`만 옮긴다. React는 다시 그리지 않는다. 시간을 모두 60ms의 배수로 두어 여럿이 같은 순간에 바뀐다. 끝없이 도는 CSS 애니메이션을 여기에도 다른 화면에도 넣지 않는다.
- 앞에 있지 않은 터미널에는 타이머도 시계도 없다. 팀과 토론의 방은 앞에 없어도 5초마다 쉰 시간만 본다. 동작 줄이기와 애니메이션 끄기에서는 그림이 멈춰 있고 함께 놀지도 않지만, 쉰 시간에 따라 자세는 바뀐다.
- 그림은 불러온 뒤에 바꾼다. 새 그림을 그릴 수 있을 때까지 앞의 그림을 그대로 두고, 함께 놀기는 모두의 그림이 있을 때 시작한다. 그러지 않으면 캐릭터가 잠깐 사라진다. 받지 못한 그림은 간격을 늘려 가며 다시 청한다.
- **일하는 자세:** 패널의 메인은 `TerminalUsageBar`가 화면을 읽는 김에 `screenPose`로 정한다. 훅이나 app-server의 도구 이벤트는 CLI마다 다르고 빠지는 것이 있어서, 세 CLI가 모두 그리는 화면의 줄을 쓴다. 동료와 팀원은 CLI와 `team-stream.ts`가 준 도구 이름을 `workPose`로 바꾼다. 자세 하나는 적어도 2.4초 이어지고, 차례의 첫 자세(생각)는 바로 나온다.
- **화면을 읽는 법:** 입력칸(`workEnd`)에서 위로 올라가며 마지막 일의 줄을 찾는다. 입력칸이 없으면 반쯤 그린 화면이므로 `undefined`를 돌려주고 자세를 그대로 둔다. 헷갈리기 쉬운 것은 이렇다.
  - 보내 놓은 메시지는 일과 입력칸 사이에 끼어든다. 사용자의 말로 읽으면 일하던 캐릭터가 생각에 잠긴다. Claude는 여러 개가 기다려도 안내(`⎿ Queued …`)를 마지막 것 아래에만 적으므로, 안내를 만나면 그 위에 이어진 메시지를 모두 건너뛴다(`waitingStart`).
  - Claude의 도구 줄은 글머리표가 깜빡여 두 번에 한 번은 없다. `thought for 4s`는 도구가 도는 동안에도 남으므로 `thinking`만 생각으로 본다. 시간을 세는 줄의 낱말이 우연히 `Thinking`일 때도 있어서 `…` 뒤만 본다.
  - Windows의 Claude는 답을 다 쓴 뒤에야 화면에 그린다. 그동안은 대화 화면에 쓰는 글(`LiveDrafts`)이 최근 2초 안에 늘었는지를 본다.
  - agy는 도구의 출력을 도구 줄 안에 접어 두므로, 그 아래에 표시 없이 있는 글은 모두 답이다. 상태 줄의 `Reading file...`은 답을 쓰기 시작한 뒤에도 남고, 문장이 있으면 모델이 하는 생각이다.
  - Codex는 긴 답 위에 질문의 첫 줄을 붙여 둔다. 바탕색이 칠해진 줄(`filled`)이라 구별된다.
  - 답에 든 코드나 표를 도구의 줄로 읽지 않는다. `Running the tests takes…` 같은 문장도 마찬가지다.
  - CLI의 화면이 바뀌면 `crew-screen.test.ts`에 새 줄부터 넣는다. 실제 CLI의 줄을 쓰되 내용은 지어낸다.
- **쉰 시간**은 백엔드가 잰다(`TerminalInfo.restsSince`, `terminal-rest.ts`). 훅, app-server, 화면 가운데 무엇으로 알았든 일이 끝난 때다. 일하거나 물을 때, AI가 없을 때, 다른 대화나 다른 CLI로 바뀌었을 때는 없다. 연결이 끊긴 사이에 끝난 일도 없다. 서버 터미널의 것은 저장하므로 Harbor를 다시 켜도 이어진다.
- **어떻게 끝났는지**는 `restsAfter`다. 오류로 끝나면 `failed`(Claude의 `StopFailure`, Codex의 실패한 차례나 화면의 `■ …`), 사용자가 멈추면 `stopped`(Esc, `■ Conversation interrupted`)다. 둘 다 없을 때만 엄지를 든다.
- **화면에서만 보이는 질문**은 `screenAsks`다. Codex와 agy가 입력칸 자리에 선택지를 띄우면 훅 없이도 "승인 대기"가 되고, 쉬는 것으로 세지 않는다. 쉴 때 사용자가 연 목록은 질문이 아니다. 일지와 휴대폰의 목록은 이 값을 쓰지 않는다.
- **그림을 더하거나 바꿀 때:** 네 장의 몸 크기와 발의 자리가 같아야 한다. 다르면 움직일 때 몸이 커졌다 작아졌다 한다. 테두리에 바탕색이 남으면 어두운 테마에서 흰 줄로 보인다. `crew-poses.test.ts`가 파일이 모두 있는지, 크기가 맞는지, 어느 자세도 쓰이지 않는 것이 없는지 본다. 그림을 하나라도 바꾸면 `crewEdition`도 바꾼다(모든 파일의 이름과 내용으로 만든 값이고, 틀리면 시험이 맞는 값을 알려 준다). 주소에 이 값이 붙어 있어서 브라우저가 하루 동안 옛 그림을 쓰는 일(`max-age=86400`)이 없다.
- 말이나 설명은 그림 옆에 적지 않는다. 쉬기 시작한 때만 마우스를 올리면 나온다.

### 조합 중인 한글과 Claude의 커서 (2.11.0)

기본 보기에서 Claude에 한글을 치면 음절이 완성되어야 보인다는 문제였다. 영문과 Codex는 괜찮았다.

- 조합 중인 글자는 아직 CLI에 보내지 않은 것이라 CLI가 그려 줄 수 없다. `projectNativeComposition`이 xterm의 조합 칸을 화면의 커서 자리(`[data-native-cursor]`)로 옮겨 보여 준다. 그 자리를 전에는 터미널 커서로만 정했다.
- Claude는 터미널 커서를 숨기고, 반전된 칸 하나를 커서로 직접 그린다. 숨은 커서는 대개 같은 자리에 있지만 버전과 화면 모드에 따라 줄의 마지막 칸, 시간을 세는 줄, 맨 아래에 있기도 하다. 그러면 조합 중인 글자가 엉뚱한 곳에 나오거나 대화 뒤에 가려진다.
- 그래서 Claude의 입력칸에서는 `claude-caret.ts`가 커서를 찾는다. 터미널 커서가 반전된 칸 위에 있으면 그 자리, 아니면 입력칸 안에 하나만 있는 반전된 칸, 그것도 없으면 입력칸 안의 터미널 커서다. 입력칸 밖의 커서는 쓰지 않는다. 기록이 된 줄은 읽지 않는다. 키를 누를 때마다 도는 코드다.
- 입력칸은 `claudeInputBox`(`terminal-native-chrome.ts`)가 찾는다. 첫 칸에 있는 것은 위아래 실선과 `❯`(명령 모드는 `!`)뿐이고, 사용자의 글은 두 칸 들어가 있다. 실선에 이름표가 끼기도 한다(`─── ↑ 5 more ───`, `─── History 2/2 ───`, 세션 이름). 질문 창에서는 고른 답이 글을 쓰는 칸일 수 있어서, 거기 반전된 칸도 커서다.
- 조합하는 동안에는 글자를 감추지 않는다. 화면을 반만 그린 순간처럼 커서가 없으면 마지막에 있던 자리, 그것도 없으면 맨 아래 줄에 둔다. CLI의 메뉴처럼 터미널 자체가 보일 때만 xterm이 놓은 자리를 그대로 쓴다.
- 위로 올려 읽던 중에 조합을 시작하면 맨 아래로 돌아온다. 완성된 글자를 칠 때와 같다.
- `terminal-native-ime.browser.test.ts`가 커서가 있을 수 있는 자리마다 빈 입력칸과 글이 있는 입력칸에서 `ㅎ → 하 → 한`을 확인하고, `terminal-native-chrome.test.ts`가 입력칸의 여러 모양을 본다. Claude의 새 버전에서 다시 어긋나면 먼저 그 버전의 화면을 녹화해 커서와 반전된 칸이 어디 있는지부터 본다.

### 창을 가볍게 (2.11.0)

"가끔 버벅인다"의 원인은 한 곳이 아니라 화면이 조금씩, 그러나 쉬지 않고 일하는 것이었다. 터미널은 열어 둔 만큼 모두 마운트되어 있고 AI는 1초에 열 번쯤 화면을 바꾸므로, 한 번에 드는 일이 작아도 합치면 커진다.

- **끝없이 도는 CSS 애니메이션은 `steps()`로만 쓴다.** 매끄러운 것이 하나라도 보이면 Chromium은 창 전체를 1초에 60번 그린다. 점 하나가 깜빡여도 그렇다. SVG의 `<animateMotion>` 같은 것은 단계를 나눠도 매번 그리므로 쓰지 않는다. 길을 따라 움직일 것은 CSS의 `offset-path`로 한다. `endless-motion.test.ts`가 모든 CSS와 화면 코드를 본다. 잠깐 나왔다 끝나는 움직임은 상관없다.
- **대화에 가려진 xterm의 줄은 그리지 않는다.** 대화 화면이 덮고 있는 동안 `.terminal-mount`에 `data-covered`가 붙고 `.xterm-rows`가 `content-visibility: hidden`이 된다. xterm의 내용은 계속 맞다. CLI의 메뉴나 Mods 패널처럼 터미널 자체를 보일 때는 표시를 뗀다.
- **보이지 않는 탭은 쉰다.** xterm은 숨어 있을 때 출력을 그리지 않지만, 스크롤할 때마다 선택 표시 때문에 모든 줄을 다시 그리고 글자의 폭까지 쟀다. `hidden-terminal.ts`가 이것을 보일 때까지 미루고, 탭을 열거나 대화가 비켜설 때 곧바로 그린다. xterm 안쪽의 이름을 쓰므로, 이름이 바뀌면 아무것도 하지 않고 원래대로 돈다.
- **탭을 연 순간의 크기는 바로 적용한다**(`applySize`). xterm은 자기가 보인다는 것을 한 프레임 뒤에 알고, 그때까지 새 크기를 미뤄 둔다. 그 사이에 출력이 오면 옛 크기로 자리를 잡아 끝보다 몇 줄 위에 멈추고 더는 따라가지 않았다.
- **소식이 있는 차례만 다시 그린다.** `TranscriptTurn`과 `TerminalPane`은 `memo`다. 넘기는 값이 렌더마다 새로 만들어지면 소용이 없으므로, 전과 같은 부분은 `keep`(`team-data.ts`)과 `keptTurns`로 전의 것을 그대로 넘긴다. 함수는 `useCallback`이나 바깥의 것을 쓴다. 상태 방송도 `useHarbor`가 `keep`으로 받는다.
- **차례마다 층을 나눈다.** `.conversation-turn`의 `isolation: isolate`다. 배치가 바뀔 때마다 브라우저가 같은 층의 상자를 모두 훑으므로, 한 줄이 바뀌는 값이 대화의 길이만큼 커졌다.
- **줄의 폭은 한 번만 잰다.** `measureRows`는 글꼴마다, 줄마다 잰 값을 기억한다. 나란히 있는 터미널들이 함께 쓴다. 한도를 넘으면 10초 동안 어느 터미널에도 없던 줄만 잊는다. 지금 있는 줄까지 버리면 매번 모두 다시 재게 된다. 캔버스는 잰 글을 붙들고 있으므로 천 개마다 새로 만든다.
- **배치를 억지로 앞당기지 않는다.** `Selection.isCollapsed`는 물어볼 때마다 배치를 끝내게 한다. `selection.type`을 먼저 본다.
- 백엔드가 덜 보내고 덜 읽는 방법은 "`state-messages.ts`", "`ClaudeHistory`"를 찾아 본다. 보관하는 터미널 출력은 `terminal-replay.ts`가 큰 덩어리로 둔다.
- **다시 재려면** 격리한 백엔드와 Electron에 실제 CLI를 지어낸 모델로 붙이고, 숨긴 창의 `paint` 이벤트 수와 `app.getAppMetrics()`, CDP의 `Performance.getMetrics`를 본다. 사용자의 앱에는 붙이지 않는다. `terminal-input-performance.browser.test.ts`는 키 하나에 기록을 다시 그리거나 재지 않는지, `terminal-unseen-work.browser.test.ts`는 소식이 없거나 보이지 않는 것을 다시 그리지 않는지 본다.

### 에이전트 팀 (2.6.0)

목표 하나를 Claude Code와 Codex 여러 명이 역할을 나눠 함께 한다. 사용자는 누가 무엇을 하고 어떤 의견이 오갔는지 지켜본다. 토론 기능이 아니다. 개발, 조사, 실험, 아이디어 내기 같은 실제 일을 하고, 말은 그 일 때문에 오간다.

**뼈대**

- 진행자는 AI가 아니라 `src/server/teams.ts`의 `Teams`다. 팀원을 부르고, 말을 전하고, 할 일을 한 명에게 하나씩 주고, 끝난 일을 합치고, 검사를 돌리고, 사용량을 본다.
- 팀원 한 명은 화면 없는 CLI 대화 하나다. 부를 때만 한 차례 일하고(`claude --print --resume`, `codex exec resume`) 끝나면 프로세스도 없다. 그래서 열두 명짜리 팀도 동시에 일하는 네 명만큼만 무겁다.
- 진행자는 CLI, Git, 서버를 직접 모른다. 모두 `src/server/team-ports.ts`의 인터페이스로 받는다. 그래서 `teams.test.ts`는 AI 없이 팀 하나를 처음부터 끝까지 돌린다.

**파일**

| 파일 | 하는 일 |
|---|---|
| `src/shared/team.ts` | 타입, 한도, 화면에 쓰는 이름. PC와 휴대폰이 함께 쓴다 |
| `src/server/teams.ts`, `team-rules.ts`, `team-store.ts` | 진행자, 판단만 하는 순수 함수, 저장 |
| `src/server/team-tools.ts` | 팀원이 쓰는 도구의 이름·설명·검사. 표 하나가 전부다 |
| `src/server/team-cards.ts` | 역할 카드(시스템 프롬프트)와 차례를 시작하는 글 |
| `src/server/team-turn.ts`, `team-runner.ts`, `team-stream.ts`, `team-agy.ts` | 차례 하나를 Harbor와 따로 돌리고 따라 읽기, CLI 출력 해석, agy |
| `src/server/team-git.ts`, `team-shell.ts` | 사본·합치기·내 폴더에 넣기, 검사 명령과 팀 폴더 |
| `src/server/team-usage.ts`, `team-guard.ts` | 남은 사용량, 먼저 물어볼 명령 |
| `src/server/teams-router.ts`, `team-terminal-tools.ts`, `team-notes.ts` | `/api/teams`, 터미널 AI의 `harbor_team_*`, 프로젝트 노트 |
| `src/client/Team*.tsx`, `team-data.ts` | 팀 화면 |
| `src/client/TeamScene.tsx`, `team-scene-layout.ts`, `team-scene-member.ts` | 팀의 사무실: 자리 계산(순수 함수), 팀원의 상태를 자세와 말로 바꾸기 |
| `src/client/Crew*.tsx`, `crew-*.ts` | 캐릭터([캐릭터 그림과 움직임](#캐릭터-그림과-움직임-2110)) |
| `desktop/background.cjs` | 창을 닫아도 남아 있기 |

**차례 하나 (`team-runner.ts`)**

차례마다 작은 실행 프로그램이 Harbor와 따로 돈다(이 PC는 Node, 서버는 Python 3). CLI를 띄우고, 그 CLI가 쓸 팀 도구(MCP)와 훅의 주소를 `127.0.0.1`에 직접 연다. CLI의 출력, 도구 호출, 붙잡은 명령을 `stream.jsonl` 한 파일에 덧붙인다. Harbor는 이 파일을 저장해 둔 위치부터 따라 읽고, 답과 전할 말을 `reply/`, `inbox/`에 파일로 넣는다.

이렇게 한 이유: Harbor의 MCP 주소는 켤 때마다 바뀌고, 서버에서는 터널이 끊길 수 있다. 실행 프로그램이 도구를 직접 받으면 Harbor를 껐다 켜도, 업데이트해도 호출이 사라지지 않는다. Harbor가 닫혀 있으면 쓰는 도구에는 "저장했고 나중에 처리한다", 읽는 도구에는 "지금은 볼 수 없다"고 답한다.

- 일하는 도중에 전하는 말은 `PostToolUse`, 팀 도구의 답, `Stop` 가운데 먼저 오는 곳으로 들어간다. 역할 카드에 "[팀 알림]·[팀 메시지]는 Harbor가 전하는 진짜 말"이라고 적어야 Claude가 따른다. 적지 않으면 훅에서 왔다며 무시한다(실제 CLI로 확인).
- Codex는 사용자의 `config.toml`과 연결된 앱을 빼고 띄운다(`--ignore-user-config --disable apps`). 앱 도구가 많으면 팀 도구 목록이 잘려 이름을 틀리게 추측한다. 모델과 effort의 기본값은 파일에서 읽어 넘긴다. 훅은 해시로 미리 믿게 한다.
- 역할 카드는 첫 차례에 기록되고, 이어 하는 차례에서 바꾼 카드는 무시된다. 바뀐 것은 차례를 시작하는 글에 넣는다.
- 차례의 길이(3시간)는 컴퓨터가 깨어 있던 시간으로 센다. `job.json`에는 시각이 아니라 길이(`lastsMs`)를 적는다. PC가 잠들거나 서버의 시계가 틀려도 끊지 않기 위해서다. 세 번 연달아 끝까지 가서 끊기면 그 일은 막힌 것으로 두고 리더를 부른다.
- 끊긴 것으로 보기 전에 Harbor가 그 차례의 `lock`을 먼저 만든다. 늦게 도착한 시작이 다음 차례와 나란히 돌지 않게 하기 위해서다. 서버에서는 시작을 하나씩 보내고, 로그인이 느리면 3분까지 기다린다.
- 서버에서는 역할 카드를 명령줄에 넣지 않는다(다른 사용자가 `ps`로 볼 수 있다). root로 로그인한 서버에서는 Claude가 `bypassPermissions`를 거부하므로 `acceptEdits`와 허용 목록(`claudeAsRoot`)으로 띄운다. 그러면 `.git`, `.claude` 같은 보호된 폴더의 파일은 편집 도구로 고치지 못한다(문서로만 확인했다). 답을 마치고도 끝나지 않는 CLI는 60초 뒤에 끝내고, 그 답은 그대로 쓴다.
- 사본에서 하는 커밋에는 Harbor의 이름을 쓴다(`teamSignature`). Git에 이름이 없는 컴퓨터에서도 합칠 수 있어야 하고, AI가 사본에서 정한 이름은 사용자의 저장소에 남기 때문이다.
- 살아 있는지는 파일 시각으로 판단하지 않는다. PC가 잠들면 시각이 어긋나기 때문이다. 따라 읽는 쪽이 자기 시계로 20초 동안 박동이 멈춘 것을 보고, 프로세스도 없을 때만 끊긴 것으로 본다.

**저장 (`<데이터 폴더>/teams/<id>/`)**

`team.json`(지금 상태와 진행자만 쓰는 값), `log.jsonl`(오간 말과 일, 덧붙이기만 한다), `turns/`(차례마다 한 일). 기록을 먼저 덧붙이고 상태를 나중에 저장한다. 켤 때 저장된 상태보다 뒤의 줄은 잘라 낸다. 그 사건은 저장된 위치부터 다시 읽으면서 똑같이 다시 생긴다. 어느 순간에 꺼져도 도구 호출이 빠지거나 두 번 처리되지 않는 것은 이 순서 때문이다.

앱 상태에는 `teams`(요약)만 싣는다. 열린 팀 화면은 `GET /api/teams/:id/changes?after=&rev=`를 1초마다 묻고, 새것이 없으면 아무것도 다시 그리지 않는다.

**끝내기**

리더의 `finish` → 약속한 검사를 Harbor가 공용 사본에서 실행 → 그 일을 하지 않은 반박하는 이(되도록 다른 회사의 AI)의 `verdict`. 리더는 이 둘을 건너뛸 수 없고, 사용자가 정한 검사는 바꿀 수 없다. 검토하는 동안 사용자가 검사나 조건을 바꾸면 처음부터 다시 확인한다(`judgeAnew`).

팀이 영원히 돌거나 서 있지 않게 하는 한도는 `team-rules.ts`의 맨 위에 모여 있다. 반박에 세 번 되돌아오거나(`REVIEW_ROUNDS`), 검사가 다섯 번 연달아 실패하거나(`CHECK_FAILS`), 마흔 차례 동안 아무것도 나오지 않으면(`BARREN_TURNS`) 사용자에게 묻는다. 답장에 대한 답장은 상대를 깨우지 않는다. 새 규칙을 넣을 때는 "아무도 부르지 않는데 끝나지도 않는 상태"가 생기는지 먼저 본다.

**Git**

- 시작점은 사용자의 폴더의 지금 상태다. 커밋하지 않은 것까지 임시 인덱스로 커밋을 만들어 쓴다. 사용자의 인덱스, 브랜치, stash, 파일은 `apply()` 말고는 건드리지 않는다.
- 사본은 worktree다. 이 PC는 `<데이터 폴더>/team-work/`, 서버는 저장소 옆의 `.harbor-team/`(쓸 수 없으면 `~/.harbor/team/work/`)에 둔다.
- 하던 일이 그 팀원의 것이 아니게 된 뒤(버림, 넘김, 막힘) 다른 일을 받으면, 사본에 남은 변경은 `left-T<번호>` 브랜치로 옮기고 사본을 공용 사본과 같게 만든다(`refresh`의 `aside`). 옮기지 않으면 버린 일의 코드가 다음 일과 함께 합쳐진다.
- 합치기는 팀마다 한 번에 하나다. 부딪히면 두 사본 모두 그대로 두고 만든 이에게 돌려보낸다.
- 내 폴더에 넣기(`apply()`)는 전부 아니면 전무다. 쓰는 동안 `code.applying`을 저장해 두고, 도중에 Harbor가 꺼지면 다음에 켤 때 마저 넣는다. 사용자의 Git에 없던 파일은 지우지 않는다(`kept`). 종료할 때는 넣기가 끝나기를 최대 1.5초 기다린다.

**창 없이 계속하기 (`desktop/background.cjs`)**

- 백엔드는 끝나지 않은 팀의 수가 바뀔 때마다 `harbor:background`를 보낸다. 데스크톱은 자기가 띄운 백엔드의 팀만 센다. 다른 프로그램이 띄운 백엔드는 앱을 종료해도 남기 때문이다.
- 창을 닫을 때는 Chromium의 `beforeunload`에 맡기지 않고 `main.cjs`의 `closeWindow`가 페이지에 직접 묻는다(`unsaved`). Chromium은 1초 안에 답하지 않는 페이지를 그냥 닫기 때문이다. 3초 안에 답이 없으면 저장하지 않은 내용이 있는 것으로 본다. 함께 닫히는 창은 `closing`에 모으고, 그중 마지막 창이 Harbor 전체의 질문을 맡는다. 아이콘 뒤에는 창이 항상 하나 있다. 로그오프(`session-end`)는 창만 듣기 때문이다.
- 마지막 창을 닫을 때의 답은 `<데이터 폴더>/last-window.json`에 있다. 답을 기다리거나 쉬는 팀도 Harbor를 켜 둔다. 휴대폰에서 답할 수 있기 때문이다.
- 잠들지 않게 하는 것은 전원에 연결되어 있고 일하는 팀이 있을 때뿐이다.
- 업데이트 직전에는 `harbor:teams-hold`로 새 차례를 막고, 실패하면 `harbor:teams-release`로 푼다. 하던 차례는 막지 않는다.
- 밤의 CLI 업데이트(`cli-updates.ts`)는 npm 설치를 막는 다른 이유가 없을 때만 팀을 세운다. 하던 차례가 끝나기를 하룻밤에 한 번, 최대 15분 기다리고, 그 뒤 조건을 다시 확인한다. 그동안 `replacing`이 그 CLI를 알리고, 이 PC에서 그 CLI를 쓰는 팀원만 기다린다. 되돌리기는 기다리지 않는다. 팀이 일하거나 업데이트가 진행 중이면 이유를 답하고 아무것도 설치하지 않는다.

**지킬 것**

- 팀의 대화는 대화 기록 목록에 나오지 않는다(`ownsSession`). 일지에는 `team:<id>`로 들어간다. 하루 기록은 끝난 할 일마다 한 줄로 저장하고(`DayLog.record`), 보여 줄 때 팀마다 한 건으로 합친다(`DayLog.between`). 사용자의 말(`ask`)은 목표뿐이고, AI끼리 나눈 할 일은 `parts`다.
- `team-guard.ts`는 흔한 경우를 붙잡는 그물이지 벽이 아니다. "이 명령은 계속 허용"은 글자까지 같은 명령만 연다. 그래서 규칙이 평범한 명령을 붙잡으면 사용자가 그때마다 질문을 받는다. 규칙을 더할 때는 통과해야 하는 평범한 명령도 시험에 함께 넣는다. 실제 AI와 해 본 네 팀에서 붙잡힌 명령은 모두 평범한 명령이었다. 파일에 쓰는 글(heredoc)은 그 파일을 뒤에서 실행할 때만 명령으로 보고, 스스로 만든 임시 폴더를 지우는 것은 묻지 않는다. Harbor가 돌리는 검사 명령(`set_check`)도 같은 규칙으로 본다. 규칙은 JavaScript와 Python에서 똑같이 읽히는 정규식이어야 한다. 사본에서 일하는 팀원에게만 거는 규칙(`user`, `repository`, `stash`, `link`)은 사용자의 폴더와 저장소를 지키는 것이다. 사본은 worktree라서 브랜치, 설정, stash를 사용자의 저장소와 함께 쓴다.
- 팀원 도구를 더하거나 바꾸면 `team-tools.ts`의 표만 고친다. 설명은 AI가 읽는 글이다. 짧고 구체적으로 쓴다.
- 시험에서 실제 CLI를 부르지 않는다. 시험용 백엔드는 데이터 폴더에 있는 팀만 이어 간다.
- 캐릭터를 그리는 곳은 `terminal-crew.css`를 부르고 `useCrewMotion(보이는가)`의 답을 `<CrewMotion.Provider>`로 준다. 주지 않으면 그림이 멈춰 있다.
- `src/client/main.tsx`는 `animationiteration`을 듣지 못하게 한다. React는 모든 이벤트를 듣는데, 이것을 듣는 페이지는 CSS 애니메이션이 한 바퀴 돌 때마다 깨어난다.
- 옛 공동 작업(`research-lab.ts`)은 전에 만든 기록을 읽고 마무리하는 데만 남아 있다. 새로 만들지 않는다.

### 일지 (2.5.0)

**날짜 하나가 한 장이다.** 재료는 둘이고 따로 저장한다. 훅과 화면에서 저절로 쌓이는 **기록**과, AI가 쓰는 **글**이다. 2.5.0부터 글은 낮에도 쌓인다. 사용자가 원한 것은 "지금 어떤 연구를 하고 있고 어떤 얘기를 나눴는지가 전부 적힌 일지"다.

**기록** (`<데이터 폴더>/day/YYYY-MM-DD.json`, 하루에 파일 하나)

- `src/shared/day.ts`: 타입, 길이 제한, 날짜·시간 계산. PC와 휴대폰이 함께 쓴다.
- `src/server/day-log.ts`: 훅의 신호를 받고, 5초마다 그리고 터미널이 바뀔 때 `watch()`가 열린 차례를 화면 상태와 맞춘다. 듣기만 한다. 실패해도 CLI의 훅은 그대로 답한다(`AgentBridge.withDay`).
- `src/server/day-work.ts`: 명령에서 검사(test·build·lint 등)를 찾고, 저장된 대화에서 바뀐 파일과 검사를 읽는다.
- `src/server/day-router.ts`: `GET /api/day?date=`. 휴대폰은 `GET /mobile-api/day`. 앱 상태에는 `day: {revision, questions, working}`만 싣고, 화면은 `revision`이 바뀔 때 다시 읽는다.

**글** (`<데이터 폴더>/journal/`)

- `src/server/night.ts`: 밤의 일정. 1분마다 일지를 보고, 그다음 노트 정리(`notes-tidy.ts`)를 10분에 한 번 이하로 돌린다. 시각은 `NoteSettings.nightAt`(자정부터 분, 기본 1430)이다. 2.2.0까지의 `tidyHour`는 읽을 때 옮긴다: 기본값이던 3은 1430으로, 다른 시각은 그대로.
- `src/server/journal.ts`: 저장, 쓸 차례 판단, 다시 쓰기, 날 목록(`index`). 하루의 경계는 자정이 아니라 `journalCut(날짜, nightAt)`이다. 시각을 바꿔도 빈틈이 없도록 한 장은 앞 장이 끝난 곳에서 시작한다. **낮의 글:** `tick()`이 `live()`를 부르고, 화면이 목록을 읽을 때(`seen()`)도 부른다. 새로 끝난 일이 있을 때만, 보통 60분, 화면을 보고 있으면 30분, 새로 열었으면 10분 간격으로 쓴다. 이미 쓴 글(`draft`)을 함께 주고 `page.to` 뒤의 대화만 읽는다. 밤의 시각 30분 전부터는 쓰지 않는다. 밤에는 하루 전체를 다시 쓰고 마지막 `draft`는 `old/`에 남긴다. 밀린 날은 14일 전까지 쓰고, 하룻밤에 세 번까지 10분 간격으로 다시 해 본다.
- `src/server/journal-source.ts`: 재료 모으기. 기록과 CLI에 저장된 대화를 합친다. Harbor가 하루를 처음부터 기록하지 못한 첫날(`recorded`가 거짓)에는 CLI의 대화 목록까지 보고, 시간·검사·파일도 대화에서 채운다.
- `src/server/journal-write.ts`: AI에게 주는 글과 답 검사. 프로젝트마다 나눠 묻는다(`materialTexts`): 한 번에 9만 자까지, 작은 프로젝트는 네 개까지 함께, 동시에 세 개까지. 한 프로젝트가 그보다 크면 고르게 줄인다. 일부만 실패하면 나온 답은 다음 시도에 다시 쓴다(`drafted`). `Review`가 글자 수, 기록에 없는 숫자, 기록에 없는 근거 파일을 찾는다. 문제가 있으면 `askTwice`가 한 번 다시 묻고, 남은 문제는 줄이거나 뺀다. AI는 도구 없이 빈 폴더에서 한 번 답한다.
- `src/shared/journal-text.ts`: 하루나 한 주(`journalBlocks`), 한 프로젝트의 모든 날(`placeBlocks`)을 순서가 있는 칸으로 바꾼다. 글 복사와 Word가 함께 쓴다. `src/server/journal-docx.ts`·`zip.ts`: Word 파일. 의존성을 늘리지 않으려고 직접 만든다. `src/shared/journal-file.ts`: Harbor 없이 여는 웹 페이지. 모양을 바꾸면 `JOURNAL_LOOK`을 올린다. 다음에 켤 때 이미 있는 파일을 한 번 다시 만든다.
- `src/shared/journal-figure.ts`: 막대그래프, 흐름도, 시간 그림. 받은 폭에 맞춰 그린다.
- `src/server/journal-router.ts`: `/api/journal`(읽기, 쓰기, Word, 폴더·브라우저 열기)과 `/api/journal-files`(그림과 Word 내려받기). 폴더와 브라우저는 이 PC의 화면에서만 연다. 휴대폰은 `GET /mobile-api/journal`로 읽기만 한다.

저장하는 파일: `days/YYYY-MM-DD.json`과 `weeks/<월요일>.json`이 원본이고, 다시 쓰면 앞의 것은 `old/`로 옮긴다. `images/`는 그날 만든 그래프의 사본, `state.json`은 시작한 날, 일이 없던 날, 쓰지 못한 이유다. `Harbor 일지/`는 사람이 여는 웹 페이지다. 원본에서 다시 만들 수 있고 Harbor는 이 폴더를 읽지 않는다.

**화면** (PC와 휴대폰이 같은 부품을 쓴다)

- `src/client/Journal.tsx`: `useJournal`(목록과 고른 날), `JournalPage`(한 장), `JournalList`(왼쪽 목록). 보는 것은 날짜, `week:<월요일>`, `place:<프로젝트 이름>` 가운데 하나다. `DayRecord.tsx`: 답할 것, 지금 하는 중, 시각과 띠, 시킨 일. `Figure.tsx`: 그림. `Act.tsx`: 누르면 일하고 결과를 그 자리에서 알리는 단추. `journal-client.ts`: 서버와 주고받기.
- `src/client/JournalWindow.tsx`: 일지만 있는 창(`/?preview=1&page=journal`). `/journal`과 `/today`는 여기로 넘긴다. `preview` 창에서는 `Notifications.tsx`가 창 제목을 바꾸지 않는다.
- **화면을 꽉 채운다.** 폭을 제한하지 않는다. 2.4.0은 1120px로 묶어 두어 사용자가 "화면도 다 안 찬다"고 했다. 프로젝트마다 한 장(`Part`)이고, 하루·한 주·프로젝트 화면 모두 같은 세 칸(어디까지 왔나, 나눈 얘기, 한 일과 결과)을 쓴다. 내용이 없는 칸은 빼고 나머지가 자리를 나눠 갖는다. 아주 넓으면(128em) 얘기를 두 줄로 놓고, 74em 이하면 "어디까지 왔나"가 위로 가고, 50em 이하면 모두 아래로 쌓인다. 저장되는 웹 페이지(`journal-file.ts`)도 같은 칸을 쓴다. 테마의 색 변수만 쓰고, 눈에 띄는 색은 "답 기다림"과 "안 됨"뿐이다. 그림 장식이나 색 배지를 넣지 않는다. 사용자가 2.3.0의 항구 그림을 "색이 쨍하고 AI 티가 난다"고 물렸다.
- 프로젝트는 id가 아니라 **이름으로** 고른다. 폴더가 나중에 프로젝트가 되면 id가 바뀌기 때문이다. 글 복사와 Word도 같은 선택을 쓴다.
- 저장된 화면 이름 `day`는 `journal`로, `research`와 `debates`는 `teams`로 읽는다(`currentWorkspaceName`, `src/shared/desktop-workspace.ts`).

**CLI마다 아는 것이 다르다**

- Claude Code: HTTP 훅이 시킨 말, 도구, 파일, 명령의 성공 여부, 끝을 알린다. Esc로 멈추면 `Stop`이 오지 않으므로 창 제목과 화면으로 안다. 쉬는 상태로 20초가 지나면 끝난 것으로 본다. 그 전에 다음 말이 오면 차례 이름으로 안다(아래). 상태는 "작업 중"인데 화면에 일하는 줄이 없으면(사용자가 위로 올려 읽는 중) 10분까지 기다린다(`UNSEEN_MS`). 끝난 것으로 본 뒤에 같은 차례의 `Stop`이 오면 그것을 따른다.
- Codex: 훅은 시킨 말과 끝만 알린다. 파일과 검사는 저장된 대화에서 읽는다.
- agy: 차례의 시작과 끝만 안다. 시킨 말은 저장된 대화에서 읽고, 60초 동안 출력이 없으면 끝난 것으로 본다. 이 PC의 agy는 기록에 도구 이름만 남아 바뀐 파일을 알 수 없다. 읽지 못한 칸은 비워 둔다.
- 이 PC가 잠든 동안은 이 PC의 대화가 일한 시간으로 세지 않는다. 서버의 대화는 센다.

**차례 이름 (2.4.0).** Claude는 모든 훅에 `prompt_id`를, Codex는 `turn_id`를 보낸다. 일하는 중에 덧붙인 말은 이름이 같고, Esc 뒤의 새 말은 다르다. `DayLog.prompt`와 노트의 끝내기 전 확인(`Notes.turn`)이 이 이름으로 차례를 가린다. 일하는 중에 적어 둔 말을 Esc 뒤에 Claude가 스스로 시작할 때는 새 이름이 `PostToolUse`·`Stop`에만 있다. 끝에 덧붙인 말로 다음 차례를 시작할 때도 그렇다. 그래서 `DayLog.end`는 제 `Stop`으로 끝난 차례의 이름을 지운다. 이름을 보내지 않는 CLI는 차례가 열려 있는지(`during`)로 판단한다.

**결과 한 줄**은 노트 도구 `harbor_notes_result`나 서버의 `notes.py result`로 온다. 형식과 길이는 `resultSchema`가 검사하고, 너무 길면 잘라 넣지 않고 거절해 다시 쓰게 한다. 적지 않고 끝내려 하면 노트의 끝내기 전 확인이 한 번 묻는다. 노트에는 남지 않는다.

**Claude의 질문(`AskUserQuestion`)**은 `PermissionRequest` 훅으로 온다. `claudeQuestion()`이 질문마다 Harbor 요청(`native: true`)을 만들고, 답을 `updatedInput.answers`로 돌려준다. 터미널의 질문 창도 동시에 떠 있다. 터미널에서 답하면 Claude는 훅 연결을 닫지 않고 `PostToolUse`만 보내므로 `claudeAnswered()`가 그 요청을 닫는다. 훅 시간 제한은 12시간이다(`CLAUDE_ANSWER_SECONDS`). `ExitPlanMode`는 터미널에 맡긴다.

**지킬 것**

- 기록과 일지를 지우는 코드를 넣지 않는다. 사용자가 계속 쌓이기를 원한다.
- 기록에 없는 숫자나 파일을 싣지 않는다. 모르는 칸은 비운다.
- 대화 내용은 AI에게 주는 글에서 명령으로 읽히지 않게 표시하고, 비밀번호나 키로 보이는 글은 가린다(`maskNoteSecrets`).
- 일정은 데스크톱 앱이 기본 데이터 폴더로 실행될 때만 돈다(`HARBOR_CLI_UPDATES=1`). 일정이 돌지 않으면 화면을 열어도(`seen()`) 쓰지 않는다. 시험용 Harbor가 사용자의 사용량을 쓰지 않게 하려는 것이다.

**확인:** 화면은 `journal.browser.test.ts`(지어낸 일지 `src/test/journal-fixture.ts`), `day.browser.test.ts`(실제 `DayLog`), `mobile-day.browser.test.ts`(휴대폰)로 본다.

### 프로젝트 노트 (2.1.0)

**전체 구조와 순서.** 노트는 여러 AI가 오래 일하는 구조의 첫 단계다. 뒤의 단계는 모두 이 노트를 읽고 쓴다.

1. 기억·게시판·작업 현황(이번 버전).
2. 할 일 목록과 반복 실행: 한도, 멈춤과 이어 하기, 결과 자동 채점. 채점은 시도 기록의 `metrics`와 근거 파일을 쓴다. 아직 없다.
3. 역할 나누기(아이디어·검토·실험)와 아침 보고. 아직 없다.

**구성**

- `src/shared/notes.ts`: 타입과 길이 제한. 글자는 코드 포인트로 센다. 이모지도 한 글자다.
- `src/server/note-store.ts`: 노트 원본. 프로젝트마다 `<데이터 폴더>/notes/` 아래 JSON 파일 하나. 모든 변경은 `change`를 지나 변경 이력(300개)과 되돌리기를 남긴다. 쓰기는 `replace-file.ts`로 통째로 바꾼다. Windows에서 파일이 잠깐 잠기면 다시 시도한다. 바로 앞 내용은 한 시간에 한 번까지 `backup/`에 둔다. 손상된 파일은 백업으로 되돌리고 `<파일>.unreadable-<시각>`으로 남긴다. 읽을 수 없거나 더 새로운 Harbor가 쓴 파일은 옮기거나 덮어쓰지 않고 노트 화면에 알린다. 그 파일이 공통 노트나 서버 노트일 수 있는 동안에는 같은 노트를 새로 만들지 않는다.
- `src/server/notes.ts`: 대화와 프로젝트 연결, 읽기 시점, 끝내기 전 확인, MCP 도구, 화면 상태. 훅이 바꾼 것은 `sweep()`이 3초마다 `state.json`에 쓴다. `state.json`은 프로젝트마다 연결된 폴더도 기억한다. 안쪽 프로젝트의 파일을 읽지 못할 때 그 대화가 바깥 프로젝트에 적지 않게 하려는 것이다.
- `src/server/note-render.ts`: AI와 사본에 주는 글. 시작 글 7,000자, 바뀐 것 2,500자.
- `src/server/notes-sync.ts`·`note-script.ts`: 서버 사본. `src/server/notes-tidy.ts`: 밤 정리. `src/server/notes-router.ts`: `/api/notes`.
- 화면: `src/client/Notes.tsx`, `TerminalProject.tsx`, `notes-context.ts`, `notes.css`.

**CLI마다 다른 전달 방법**

- Claude: HTTP 훅. `UserPromptSubmit`에서 노트를 주고, `PostToolUse`에서 바뀐 것을 5분 이상 간격으로 준다. 하위 에이전트에는 주지 않는다. `Stop`은 `{decision:"block"}`으로 한 번만 잇는다. Claude Code는 10,000자가 넘는 훅 글을 파일로 돌리므로 주석과 다른 대화의 메시지를 먼저 싣고 남은 자리만 노트에 준다. 자리가 모자라면 노트는 다음 입력에서 준다. 시작 글은 4,500자보다 짧게 자르지 않고, 못 준 시작 글은 다음 도구 뒤에라도 준다. 짧게 잘린 글도 읽은 것으로 치면 실패한 시도와 고정 조건을 모른 채 일하기 때문이다.
- Codex: `annotation-hook.ts`의 `SessionStart`·`UserPromptSubmit`·`Stop` 훅. 훅 글자가 하나라도 바뀌면 신뢰 해시가 달라지므로 `annotationHookTrustConfig`를 함께 확인한다. `Stop` 훅은 차례가 끝날 때마다 프로세스를 하나 더 띄운다(이 PC에서 약 0.5초). 전에는 프로젝트가 있을 때만 넣었지만, 그 차례의 마지막 말이 다른 세션에 줄 답이 되므로 2.10.0부터 언제나 넣는다. 대화 번호는 첫 메시지를 보낸 뒤에 생긴다. Windows에서는 `SessionStart`·`Stop` 명령이 짧다. 실제 스크립트는 터미널 환경 변수 `HARBOR_HOOK_SCRIPT`에 두고 명령은 그것을 실행만 한다. npm의 `codex.cmd`는 `cmd.exe`를 거치므로 전체 명령이 8,191자를 넘으면 시작하지 못하기 때문이다. `UserPromptSubmit`과 `PermissionRequest` 명령은 그대로다.
- 서버의 agy: 임시 폴더 훅(`antigravity-approval.ts`의 `agyNotesScript`). `PreInvocation`의 `injectSteps`와 `Stop`의 `{"decision":"continue"}`를 쓴다. 대화 내용은 보내지 않고, 그 말을 Harbor가 넣었는지만 알린다. `PreInvocation`은 프로젝트가 하나라도 있을 때 만든 터미널에만 넣고, `Stop`은 언제나 넣는다(2.10.0). 한 번의 요청은 모두 합쳐 3초까지만 기다린다.
- 이 PC의 agy: `desktop/antigravity.cjs`가 요청 뒤에 `<harbor-notes>` 블록을 붙인다. 기록에는 남기지 않는다.
- 어느 경로든 Harbor가 답하지 않으면 몇 초 안에 노트 없이 진행한다. 서버의 agy 훅은 한 번 실패하면 2분 동안 다시 묻지 않는다(`harbor-notes.quiet`). 그다음 요청은 `missed`를 함께 보내고, Harbor는 그 대화에 노트를 처음부터 다시 준다. `harbor_notes_*` 도구가 없는 SSH 대화는 `python3 ~/.harbor/notes.py`로 읽고 쓴다.

**지킬 것**

- 프로젝트가 없는 폴더의 대화에는 아무것도 전하지 않는다. 서버 노트와 공통 노트도 프로젝트가 있는 대화만 읽는다. 노트가 실패해도 훅·토론·공동 작업·앱 상태는 그대로 동작해야 한다.
- 원본은 이 PC만 고친다. 서버 사본은 읽기 전용(0400)이고, 서버의 AI는 `inbox/*.json`에만 쓴다. 여러 Harbor가 같은 홈 폴더를 쓸 수 있으므로 목록 파일은 호스트마다 따로 둔다(`index-<키>.json`). 마지막 교환 번호는 `index-<키>.last`에 두며, 서버가 늦게 처리한 예전 교환은 이 번호로 걸러 아무것도 되살리지 않는다. 같은 홈의 다른 목록 파일이 아직 가리키는 프로젝트 사본은 지우지 않는다. `notes.py`에는 Harbor 버전이 들어 있어, 두 PC의 버전이 다르면 새 버전이 쓴 것을 남긴다. 계정이 읽을 수 없는 `inbox` 파일은 그대로 두며, 아직 화면에 알리지 않는다.
- Harbor에서 지운 서버의 사본과 남은 줄은 주소·포트·계정이 같은 서버, 또는 그 목록 파일이 자기 홈 폴더에 있다고 답한 서버만 이어받는다. 다른 서버에는 그 프로젝트의 번호도 보내지 않는다.
- 서버에서 온 줄은 한 줄씩 합치고 사이마다 화면에 차례를 준다. 근거 파일은 모두 합친 뒤 하나씩 찾아본다. 서버가 한꺼번에 받는 명령 수가 적기 때문이다.
- 목표와 고정 조건은 AI 도구로 바꿀 수 없다. 사용자가 적은 줄도 밤 정리가 건드리지 않는다.
- 밤 정리는 한 번에 6줄까지 더하고, 현재 줄의 25%까지만 옮긴다. 합친 글에서 숫자가 사라지면 받지 않는다. 일정은 일지와 함께 돈다(`night.ts`).
- `notes.sweep()`은 터미널을 다시 연 뒤에 시작한다. 먼저 돌면 이어질 대화의 작업 표시를 끝난 것으로 지운다.

**확인:** 서버 쪽 Python 테스트는 Windows에서 `HARBOR_TEST_PYTHON`에 Python 경로를 줘야 실행된다. 실제 SSH 서버의 왕복 시간은 아직 재지 않았다.

### 실행 중 차례의 화면 (2.0.103)

원칙은 하나다. **글마다 자리는 하나뿐이다.** 저장된 것은 저장된 기록에서 그리고, 터미널 줄은 기록에 아직 없는 것만 보여 준다. 같은 글이 두 곳을 오가거나, 저장 전과 후의 모습이 다르면 깜빡인다.

- **무엇이 새것인가 (`terminal-live-tail.ts`):** `liveTail`이 CLI 영역 위의 줄(최근 200줄)을 실행 중 차례의 저장 기록(`turnOutline`: 질문·글의 순서와 도구 호출 수)과 대조한다.
  - 글자와 숫자만 비교한다. 줄바꿈·목록 기호·표 선·강조는 CLI 화면과 저장된 Markdown이 다르다.
  - `●`의 위치로 짐작하지 않는다. Claude는 실행 중인 도구의 `●`를 깜빡이고, 예약된 답변 행에는 `●`가 없다. 도구인지 글인지는 줄 모양과 첫 글자의 색·굵기(`RowMark`, `terminal-native-flow.ts`의 `rowMarks`)로 정한다.
  - 결과는 `start`(보여 줄 첫 줄), `hidden`(기록에 이미 있는 줄), `texts`(새 글), `tools`(새 도구), `place`(무엇 다음에 나왔는지)다.
- **쓰고 있는 글 (`terminal-live-text.ts`):** `LiveTexts`가 화면의 줄을 Markdown으로 되돌려 조판한다. 이어진 줄, 굵은 글씨, 코드, 제목, 목록, 인용, 표를 다룬다. 알아볼 수 없는 것은 원래 글자로 둔다.
  - Codex는 글자 단위로 쓰고 화면에 스크롤백이 없다. 위로 밀려난 줄은 이전 프레임에서 이어 붙인다.
  - Codex는 가끔 줄 하나가 빠진 프레임을 그린다. 글이 줄어들면 120ms(`incompleteMs`) 동안 앞의 모습을 유지한다.
- **Claude가 쓰고 있는 글 (2.6.1):** Claude Code는 Windows에서 글을 다 쓴 뒤에야 그린다(공식 변경 이력 2.1.81). 켜는 설정은 없다. 그래서 `harbor-rich` 모드가 `turn.step`의 `text` 조각을 읽어 `/bridge/live`로 보낸다. 모델의 스트림은 그대로 흘려보내고 기다리게 하지 않는다.
  - 요청은 한 번에 하나이고 90ms(`LIVE_MS`) 간격이다. 그동안 온 글은 다음 요청에 함께 간다. Harbor는 글마다 가진 길이(`have`)로 답하고, 모드는 거기서부터 보낸다. 404면 그 대화에서는 그만둔다(예전 Harbor). 하위 에이전트의 글과 생각은 보내지 않는다.
  - 글의 id는 `차례:단계:시도:블록`이다. 끊긴 응답을 다시 쓰면 앞 시도의 글을 `gone`으로 거둔다.
  - `live-answers.ts`는 메모리에만 둔다. `/ws`의 `terminal-live` 이벤트로 그 터미널을 보는 창에만 보내고, 도중에 연 창에는 처음부터 준다. 휴대폰에는 `/mobile-ws`의 `writing` 이벤트로 같은 조각을 보낸다(2.7.1). 그 터미널을 보는 기기에만, 화면 스냅숏 뒤에 보낸다. 호출 한도는 조판 요청과 따로 센다(`drawingLimit`).
  - 화면은 `live-drafts.ts`다. `draftBlocks`는 열린 강조와 코드를 닫고, 덜 온 표와 수식은 잠시 뺀다. `draftPlaces`가 글마다 자리를 하나로 정한다. 저장된 기록에 있으면 빼고, CLI 화면에 있으면 그 자리에 그리고, 아무 데도 없으면 맨 아래에 그린다.
  - 그려지지도 저장되지도 않는 글(Esc로 멈춘 답)은 CLI가 쉬면 4초 뒤 지운다. 저장 기록의 차례가 끝났는지로 판단하지 않는다. 멈춘 차례는 끝나지 않은 채 남기 때문이다.
  - 모드 파일은 `claude`를 실행할 때 만들어지므로 이미 열린 대화에는 적용되지 않는다. Claude가 `· summary`로 줄여 보여 주는 글에는 `text` 조각이 없다.
- **휴대폰의 쓰고 있는 글 (2.7.1):** `mobile/live-writing.ts`다. 휴대폰은 저장 기록을 3초마다 읽으므로, 기록에 없는 글을 두 곳에서 얻는다.
  - Claude의 글은 `writing` 이벤트를 `LiveDrafts`에 모은 것이다. Codex의 글과 모드가 없는 Claude의 글은 휴대폰의 xterm 사본에서 읽는다. `WritingScreen.read`가 PC와 같은 `liveTranscriptLayout`과 `LiveTexts`를 쓴다. agy의 화면은 읽지 않는다.
  - `unsavedWriting`이 글마다 자리를 하나로 정한다. `MobileConversation`이 저장된 글과 **같은 렌더**에서 부르므로, 기록이 오는 순간 두 번 보이거나 비지 않는다. 화면에서 읽은 글은 그때 알던 기록의 id(`known`)를 함께 갖는다. 그 뒤에 저장된 같은 글만 그것의 기록이다.
  - 도구 출력에 밀려 화면에서 사라진 글은 4초(`heldMs`) 동안 둔다. 기록을 읽는 간격보다 길어야 한다.
  - 저장된 글은 쓰이던 글의 `data-message-key`를 이어받는다(`takenPlaces`). 위로 올려 읽는 사람의 자리가 그것으로 유지된다. 손가락이나 관성으로 움직이는 동안(`moving`)에는 글을 늘리지 않는다. iOS에서 스크롤이 멈추기 때문이다.
  - 휴대폰이 화면을 따라가지 못하면 글의 끝이 빠진 프레임에 오래 머문다. 그래서 짧아진 글은 600ms(`missingMs`)까지 앞의 모습을 유지한다. PC는 120ms다.
  - 글이 중간 보고인지 마지막 답인지는 저장된 뒤에야 안다. 그래서 둘은 색만 다르고 크기와 여백은 같아야 한다(`data-phase="commentary"`).
  - 확인은 `mobile-writing.test.ts`와 `mobile-writing.browser.test.ts`다.
- **휴대폰이 밀리지 않게 하기 (2.9.0):** 2.7.1 뒤에도 답이 끝나야 한꺼번에 보이는 일이 있었다. 원인은 둘이었다.
  - Codex 0.180은 답을 쓰는 동안 1초에 100~180번 조금씩 그린다. 휴대폰이 그것을 하나씩 기다리며 xterm에 쓰니 몇 초씩 밀렸다. 이제 서버가 터미널마다 30ms(`gatherMs`, `mobile-gateway.ts`) 동안의 출력을 한 번에 보내고, 휴대폰은 밀린 것을 모아 한 번에 쓴다(`mobile/output-queue.ts`). 순서를 지켜야 하는 것(크기, 스냅숏, 답)은 모은 출력을 먼저 내보낸 뒤 보낸다.
  - Codex 0.180은 글을 쓰는 동안 "Working (…)" 줄을 지우고 맨 아랫줄에 `esc to interrupt`만 남긴다. 상태를 알려 주지 않는 Codex(함께 쓰는 연결, 훅을 허용하지 않은 곳)를 그때마다 쉬는 것으로 잘못 읽어, 글을 읽는 일도 멈췄다. `codexWorkingFooter`가 이 줄도 작업 중으로 본다.
  - 긴 대화는 끝에서부터 나눠 그린다(`drawnAtOnce`, `MobileConversation.tsx`). 스크롤이 아래에서 위로 자라는 구조(`column-reverse`)라 위에 더해도 읽던 자리가 움직이지 않는다. 다 그리기 전에는 이전 대화를 더 불러오지 않는다.
  - 빠르기는 녹화가 아니라 새로 띄운 진짜 CLI로 잰다. 2.7.1은 예전 Codex의 녹화로만 확인해서 이 문제를 놓쳤다.
- **답 끝의 시각 (2.9.0):** `AnswerTime`이 끝난 차례의 마지막 글 아래에 다 쓴 때를 보여 준다. 어느 글인지는 `answerEnd`(`conversation-turns.ts`)가 정한다.
  - 시각은 기록을 `times: true`로 읽을 때만 온다. Claude와 agy는 줄마다 시각이 있고, Codex는 차례의 `completedAt`뿐이다. 도는 중인 Codex 차례는 여기서 `interrupted`로 보이지만 `completedAt`이 없으므로 시각도 없다.
  - IDE의 새 대화는 기록을 다시 읽지 않는다. 차례가 끝날 때 Codex는 `hub.ts`의 `turn/completed`가, Claude는 `ide-chat.ts`가 그 차례의 글에 시각을 붙인다.
- **수식 (2.6.2):** PC(`RichMarkdown.tsx`)와 휴대폰(`mobile/MobileMarkdown.tsx`)은 같은 `normalizeMath`(`src/shared/math.ts`)와 `katexOptions`를 쓴다. 한쪽에만 고치지 않는다. 왼쪽부터 읽으며 코드는 그대로 두고, 수식은 줄 안이면 `$x$`, 따로 놓이면 제 줄의 `$$`로 바꾼다. 목록과 인용의 들여쓰기를 지키고, 표 안의 `|`는 `\vert`로 바꾸며, 금액의 `$`는 수식이 되지 않게 막는다. 확인은 `math.test.ts`와 `mobile-paste.browser.test.ts`다.
- **화면 맨 위에 걸린 줄:** 글자가 없는 줄(표의 선, 닫는 괄호)은 어느 글의 것인지 알려 주지 않는다. `fragmentAnchor`는 그런 줄을 건너뛰고 찾고, 도구 출력으로 보려면 그 아래가 CLI의 다음 블록이어야 한다(2.6.1).
- **Claude의 완성된 글:** `runningTurns`·`unsavedAnswers`(`conversation-turns.ts`)가 `harbor-rich`에서 받은 조판 블록을 기록보다 먼저 차례에 넣는다. 블록의 `requestId`는 저장 기록의 `id`와 같으므로 나중에 바뀌는 것이 없다.
  - 그림과 글처럼 여러 부분으로 된 말을 보낸 뒤에는 다르다. Claude의 화면이 그 뒤에 나오는 모든 글의 id 끝 12자리를 부분 번호(`000000000000`)로 바꾼다. 그래서 두 id는 `answerKey`로 비교한다(2.4.0).
  - 크기를 바꾸거나 다시 그리면 옛 답변의 블록도 다시 온다. 처음 받은 순서(`receivedAt`)로 새 답변만 고른다. 30초 안에 저장되지 않으면 뺀다.
  - Claude는 글을 한 번에 그린 직후 블록을 보낸다. 그 사이 원문 줄을 150ms(`typesetGraceMs`)까지 보여 주지 않는다.
- **질문:** `unsavedQuestion`이 마지막 답 아래의 제출된 질문 상자를 읽고 `askedTurn`으로 차례를 만든다. 저장된 질문이 오면 그것으로 바뀐다. Esc로 되돌린 질문은 화면에서 없어지면 5초 안에 지운다.
  - 사용자가 중단한 차례(`stoppedTurn`)는 끝나지 않은 채 남는다. 그 뒤에 받은 글은 이 차례에 넣지 않는다. 다음 질문은 CLI의 중단 안내 줄 아래에서 찾는다.
  - 질문에는 사용자가 쓴 `•`나 붙여넣은 도구 줄이 있을 수 있다. `plainQuestions`가 색이 채워진 질문 줄의 기호를 보통 목록 기호로 바꿔 읽는다. 그러지 않으면 새 답변으로 보고 한 번 더 그린다.
- **일하는 중에 보낸 말 (2.4.0):** 저장되는 모양이 CLI마다 다르다.
  - Claude는 `user`가 아니라 `attachment`(`queued_command`)로 저장한다. `claudeUserRow`(`claude-history-items.ts`)가 보통 말의 모양으로 바꾸고 `midTurn`을 단다. 백그라운드 작업의 알림과 다른 AI의 말도 같은 형식이라 `origin`과 `commandMode`로 가린다. Codex는 같은 차례의 둘째부터의 `userMessage`가 여기에 해당한다(`history.ts`).
  - 질문 창에서 한 답(`toolUseResult.answers`)과 거절하면서 적은 말(`… the user said:`)은 그 도구의 결과에만 저장된다. `dialogReply`가 꺼내서 `dialog`를 단다. 화면에는 질문 줄로 나오지 않으므로 `turnOutline`이 화면과 비교할 때 뺀다. 자리를 비워 저절로 넘어간 창(`afkTimeoutMs`)과 건너뛴 질문(`unanswered`)은 사용자의 말이 아니다. 허락하면서 적은 말은 도구 결과 옆에 글로 저장되고 화면에도 질문 줄로 나온다.
  - `midTurn`인 말은 새 차례를 시작하지 않는다. `transcriptSections`가 그 앞에서 작업 묶음을 나눈다. Esc로 멈춘 차례의 말은 Claude가 한 번 더 저장하므로 `mergeTimeline`이 앞의 것을 뺀다.
  - 저장되기 전에는 `liveTail`이 화면에서 찾는다(`LiveQuestion`). Claude는 기다리는 말을 실행 중인 도구 아래에 그리고 마지막 말 아래에 `⎿  Queued · …`를 단다. 색이 채워진 줄만 말로 본다. 선택지(`❯ 1. Yes`)도 같은 기호로 시작한다. `UnsavedQuestion`이 저장된 말과 같은 모양으로 그린다. CLI가 스스로 넣은 말(`generatedPrompt`)은 내 말로 그리지 않는다.
  - 이 표시(`queuedNote`)는 창이 39칸보다 좁으면 `ctrl+x ctrl+s to send now`만 남고 더 좁으면 `…`로 잘린다. Claude가 묻는 창을 띄우면 아예 없으므로 그때는 도구 아래의 말을 모두 기다리는 것으로 본다(`dialog`). 마지막에 기다리는 것이 `!` 명령이면 표시는 그 아래에 있다.
  - 기다리는 말이 저장된 말과 똑같을 수 있다("계속해 줘"를 두 번). `saidAgain`이 바로 아래에 기다리는 말이 있는 줄만 살펴본다. 저장된 말 뒤에 이미 글이 있거나, 같은 말이 화면 더 위에도 있으면 새로 보낸 말이다. 그 밖에는 저장된 말이다.
  - 작은 창에는 기다리는 말 가운데 마지막 몇 개만 들어간다. 그 위의 말은 기록의 목록(`HistoryDetail.waiting`)에서 읽어 그린다(`waitingAbove`). 화면에 기다리는 말이 하나도 없으면 목록이 오래된 것일 수 있으므로 그리지 않는다. 다만 화면이 직접 말해 줄 때는 그린다(2.4.1, `messagesWait`). 승인 창이나 질문 창이 열려 있거나(답하기 전에는 AI가 아무 말도 읽지 않는다), 빈 입력칸에 "Press up to edit queued messages"가 있을 때다. 훅의 `waiting`으로 판단하면 안 된다. 창이 열리기 직전에 보낸 말이나 뒤에서 도는 에이전트의 도구가 그 상태를 풀고, 승인한 뒤에는 명령이 끝날 때까지 남아 있다. 서버의 상태는 창 제목이 ✳인 동안 `waiting`을 유지한다(`terminals.ts`의 `mayWork`). 기다리는 `!` 명령은 목록에 `!` 없이 남으므로 화면의 `!` 줄과 비교해 뺀다. 새로 기다리는 말이 보이면 `noteUnsaved`가 기록을 다시 읽는다.
  - 차례가 없을 때도 말이 기다린다(`/compact`, 훅). `waitingQuestions`가 찾는다. `unsavedQuestion`은 그 말로 차례를 만들지 않는다.
  - AI가 말을 읽으면 표시가 사라진다. `noteUnsaved`가 그때 바로 기록을 읽고, `takenAt` 뒤에 받은 답은 기록이 올 때까지 말 아래의 터미널 줄에 둔다. Claude는 이 순간 말을 잠깐 지웠다 그리므로 150ms(`missingQuestionMs`) 동안 앞의 모습을 유지한다.
  - 화면에서 읽을 수 있는데 기록에 없는 질문 줄은 이 차례의 질문이 아니라 새 말이다. 그림이나 붙여넣기 표시만 있는 줄은 비교할 수 없으므로 차례의 질문으로 본다(`unreadable`).
  - 긴 말은 10줄 뒤에 `… +20 lines`로 잘린다(`cutRows`). 백그라운드로 보낼 수 있는 명령이 실행 중이면 기다리는 말은 그 아래, 상태 줄 위에 있다(`liveTranscriptLayout`).
  - 새 질문이나 새 말이 보이면 앞 화면을 350ms 붙잡아 두지 않는다(`asked`, `begins`).
  - 슬래시 명령으로 시작한 차례는 `turnOutline`이 명령 줄을 질문으로 찾는다. 그러지 않으면 첫 글까지 차례 전체가 두 번 보인다.
  - Claude의 시작 화면(로고 줄)은 어느 답에도 속하지 않는다(`firstRow`). 새 대화의 첫 질문을 답이 나오기 전에 Esc로 멈추면 말은 입력칸으로 돌아가고 화면에는 그것만 남는다. 셸 명령이나 다른 AI의 말로 시작한 대화에는 질문 줄이 없으므로, 로고 아래 첫 글이나 도구 줄부터 읽는다. 멈춘 글 아래의 `∷ Interrupted` 줄도 답의 일부가 아니다(`turnEnd`).
  - Codex의 대기 목록과 agy의 `▸` 줄은 CLI 영역에 그대로 둔다. agy는 넘긴 말을 늦게 저장하므로, 입력칸이 비어 있으면 기록이 바뀔 때까지 그 줄을 유지한다(`streamingOutput`).
- **CLI가 물을 때:** 답하는 창이 항상 온전히 보여야 한다. 창을 놓치면 사용자는 보이지 않는 곳에 답을 적게 된다.
  - Codex의 창(질문, 실행 승인)은 `codexPanelStart`(`terminal-native-chrome.ts`)가 찾는다. 화면 끝의 색칠된 한 덩어리이고 마지막 줄이 키 이름으로 시작한다(`panelKeyRow`). `›`로 찾지 않는다. 화살표를 누를 때마다 자리가 바뀌고 입력칸에는 없다. 색이 없는 테마에서는 `Queued follow-up inputs` 제목 아래를 창으로 본다.
  - Claude의 창은 위쪽 구분선으로 찾는다. 선택지(`selectedChoiceRow`)가 있으면 화면 높이만큼, 없으면 30줄까지만 올라간다. 창에 밀려 질문과 앞 글이 화면에서 사라져도 진행 중인 차례는 기록에서 그린다.
  - 창이 열리면 앞 상태 줄을 350ms 붙잡아 두지 않는다(`asks`). 입력이 `❯`로 시작하지 않으면 창이다. `1. …`로 시작하는 초안은 창이 아니다.
  - `codexStart`는 입력란·창 위로 대기 목록(`codexQueueRow`)과 상태 줄까지 올라간다. 대기 목록은 답변이 아니다. Codex는 터미널의 배경색을 알면 입력칸을 칠하고, 모르면 가로줄 두 개로 감싼다(0.180.0에서 확인). 두 모양을 모두 입력칸으로 본다(2.8.0).
  - Codex가 물어본 내용은 화면에 `? 질문`과 강조색 `•` 목록으로 나오고 저장 기록에는 글 하나다. `codexQuestions`(`terminal-live-tail.ts`)가 줄 모양을 맞춘다. 보낸 답은 화면에 `↪ Re: 질문`으로, 기록에 `<send_user_message_question_reply>` JSON으로 남는다. `codexQuestionReply`(`user-message-origin.ts`)가 화면과 같은 글로 바꾼다.
  - 입력 영역을 잃으면(`defer: "lost"`) 앞 화면을 1.5초(`lostInputMs`)까지만 유지하고 화면의 줄을 그대로 보여 준다. 무한정 유지하면 모르는 창이 영영 보이지 않는다.
  - 위로 스크롤한 화면은 글자뿐 아니라 화살표(수정키 포함)를 눌러도 맨 아래로 돌아온다.
- **휴대폰에서 답하기 (2.8.0):** `mobile/MobileQuestions.tsx`다. 입력칸 위의 한 줄이고, 펼치면 질문과 선택지가 나온다. AI를 멈춰 세운 질문·승인(`HarborRequest`)과 Codex가 일하면서 던진 질문을 한곳에 모은다.
  - Codex의 질문은 화면이 아니라 기록에서 읽는다. Codex는 다른 말을 하나라도 받으면 답하지 않은 질문까지 목록에서 지우기 때문이다. 기록의 `agentMessage`에 `delivery: "async"`와 `questions`가 있다(`askedQuestions`, `session.ts`).
  - 아직 답하지 않은 질문은 `openQuestions`(`mobile/ai-questions.ts`)가 고른다. `Re: 질문` 줄이 있는 말이 답이다. 같은 차례에 한 다른 말은 질문을 닫지 않고, 새 차례를 시작한 말은 닫는다.
  - 답은 `Re: 질문` + 빈 줄 + 답을 이어 붙인 보통 말로 보낸다(`answerMessage`). Ctrl+↑ 창을 대신 조작하지 않는다.
  - PC에 그 창이 열려 있으면 붙여넣은 글이 창의 답이 된다. `submitMessage`가 먼저 Shift+→로 창을 닫고, 닫히지 않으면 아무것도 보내지 않는다(`answering`).
  - 화면에 떠 있는 질문 수는 백엔드가 센다(`codexQueue`, `src/shared/codex-queue.ts`). 세션 목록의 **답할 것 N**과 알림에만 쓴다. 반쯤 그린 화면에는 목록이 없을 수 있어, 줄어든 수는 1초 뒤에도 같을 때만 받아들인다.
  - Codex가 아직 읽지 않은 말도 같은 함수가 읽어 휴대폰의 말풍선으로 그린다. PC에서 보낸 말도 보인다.
- **작업 묶음:** `WorkView`는 `closed`·`newest`·`lines`·`full`이다. 실행 중에는 `newest`로 최근 3개(`newestSteps`)를 한 줄(`compact`)씩 그린다. 기록에 없는 도구는 `LiveSteps`가 같은 모양으로 그린다. 저장 전후의 높이가 같아야 한다.
  - 묶음은 다음 글이 시작될 때(`writing`) 접는다. 글이 저장된 뒤에 접으면 화면이 두 번 움직인다. 사용자가 단계를 펼쳤으면(`onOpened`) 묶음도 직접 고른 것으로 보고 접지 않는다.
  - 실행 중인 도구는 한 곳에만 보인다. 먼저 보인 쪽(화면 또는 기록, `recordedCalls`)이 끝날 때까지 맡는다. Claude가 도구를 실행하기 직전에 잠깐 지우면 600ms(`missingToolMs`)까지 붙잡아 둔다.
- **입력란의 자리:** Codex는 글을 쓰는 동안 상태 줄(Working)을 지운다. 그 높이만큼 빈 자리(`room`)를 남긴다. CLI가 덜 찬 화면의 맨 아래에 입력란을 두면서 생긴 빈 줄은 `spareRows`가 한 줄로 줄인다.
- **알림 띠:** `TerminalPane`의 `notice`를 `.terminal-attentions`가 터미널 위에 겹쳐 그린다. 띠가 자리를 차지하면 PTY 크기가 바뀌고 CLI가 화면 전체를 다시 그린다.
- **글꼴:** xterm은 `fontFamily` 값이 바뀔 때만 칸을 다시 잰다. `measuredFontFamily(font, loaded)`는 글꼴을 받기 전과 후의 값을 다르게 준다.
- **새 Claude 대화:** `ClaudeHistory.read`는 훅이 알려 준 파일(`noteTranscript`)을 10초 목록 캐시보다 먼저 쓴다. SSH 서버도 같다. 파일이 아직 없으면 목록에서 한 번 찾아보고(다른 폴더에서 이어 연 대화), 거기에도 없으면 오류 대신 빈 대화를 돌려준다. 자동으로 반복되는 읽기는 성공할 때까지 오류 안내를 지우지 않는다.
- **붙여넣은 글:** Claude 2.1.35x는 붙여넣은 글을 `<pasted_content id="…">`로 감싸 저장한다. `withoutPasteMarks`(`user-message-origin.ts`)가 화면과 제목에서 표시만 뺀다.
- **agy:** 대화 보기는 저장된 글만 그리고 입력란만 화면에서 가져온다. 실행 중에도 모든 단계를 한 줄씩(`lines`) 보여 준다. 최근 3개만 보이면 추론 단계가 섞여 명령이 한두 개만 남고, 차례가 끝날 때 묶음이 크게 늘어난다.
- **휴대폰의 작업 카드:** `liveActivityLines(lines, max, answers)`는 예약된 답변의 여러 행을 그 답변의 첫 줄 하나로 바꾼다. 깜빡이는 `●`와 회전 기호는 한 모양으로 둔다.
  - Claude는 작업 종료를 알린 뒤 0.1~0.4초 지나 마지막 답을 저장한다. 그래서 `MobileConversation`은 보내기·종료 뒤 첫 읽기 다음에 1.5초 만에 한 번 더 읽는다. `MobileChatView`의 `ending`은 새 글이 올 때까지(최대 2.5초) 카드를 남긴다.
- **테스트:** `terminal-live-tail`, `terminal-live-text`, `live-drafts`, `live-answers`, `claude-rich-mod`, `terminal-transcript-boundary`, `conversation-turns`, `mobile-live-activity`, `mobile-writing` 단위 테스트. 브라우저 테스트는 `terminal-live-answer`(글·질문·도구가 프레임마다 한 번만, 같은 자리에 있는지, 답하는 창이 계속 보이는지), `terminal-attention`(알림 띠가 크기를 바꾸지 않는지), `terminal-conversation*`, `mobile-chat`이다.
- **CLI 화면이 바뀌면:** 실제 CLI를 격리된 폴더·포트에서 실행해 PTY 출력, 저장 기록, 조판 블록을 시각과 함께 녹화한다. 그 녹화를 새 화면 코드로 다시 재생하며 프레임마다 글이 있는지, 조판됐는지, 높이가 얼마인지 비교한다. 녹화에는 개인 경로가 있으므로 저장소에 넣지 않는다. 필요한 화면만 합성해서 테스트로 옮긴다. 녹화하는 Claude에는 `DISABLE_AUTOUPDATER=1`을 준다. 빼면 테스트 중에 설치본이 바뀐다.

### 밤사이 AI CLI 자동 업데이트 (2.0.101)

- **구성:**
  - `src/server/cli-updates.ts`: `CliUpdates`(일정·판단·기록)와 이 PC의 `CliSystem`(설치 확인, 배포 확인, 설치, 프로세스 목록)으로 나뉜다. 테스트는 둘 다 가짜로 바꾼다.
  - 상태는 `.data/cli-updates.json`에 둔다: 설정, 직전 버전, 되돌린 버전, Harbor가 설치한 시각, 마지막 밤의 결과.
  - 공유 타입과 시간대 계산은 `src/shared/cli-updates.ts`, 입력창 판정은 `src/shared/cli-prompt-input.ts`에 있다.
  - 설정 화면은 `CliUpdateSettings.tsx`이고, "이 컴퓨터" 카드에만 보인다. API는 `GET/PUT /api/cli-updates`와 `POST /api/cli-updates/:kind/rollback`이다.
- **실행 조건:**
  - `desktop/main.cjs`는 데이터 폴더가 기본 위치일 때만 `HARBOR_CLI_UPDATES=1`을 넘긴다. 앱 안 업데이트로 다시 시작할 때는 같은 폴더를 명시하므로 켜진다.
  - 백엔드는 이 값일 때만 `start()`한다. 개발 서버와 테스트·스모크 검사(임시 데이터 폴더)는 일정도, Claude 환경 변수도 쓰지 않는다. 화면에는 "이 실행에서는 동작하지 않음"이 보인다.
  - (2.0.102) 백엔드는 지난 실행의 터미널을 다시 열기 전에 `activate()`로 켠다. 그래야 그 터미널의 Claude도 `DISABLE_AUTOUPDATER=1`을 받는다. 일정(`start()`)은 터미널을 다 연 뒤에 시작한다. 2.0.101은 켜기 전에 다시 열어서, 그 Claude가 이미 설치된 같은 버전을 30분마다 다시 설치했다.
  - 일정은 10분마다 돈다. 시작 5초 뒤 한 번 확인하고, 시간대 밖에서는 아무것도 하지 않는다.
- **설치 확인:** PowerShell 래퍼와 같은 `Get-Command -CommandType Application` 순서(PATH, PATHEXT)로 찾는다.
  - Codex: 실제 경로가 `CODEX_HOME\packages\standalone\releases\<버전>-<대상>` 아래면 standalone이다. 보이는 `bin`은 junction이다. 버전은 `--version`으로 읽는다.
  - npm 셸 스크립트(`.cmd`) 옆에 `node_modules/<패키지>/package.json`이 있으면 npm이다. Claude의 실제 실행 파일은 `bin/claude.exe`다.
  - agy와 그 밖의 `.exe`는 self(스스로 업데이트)다.
  - 도착 시각은 실행 파일(npm은 `package.json`)의 생성·수정 시각 중 늦은 쪽이다.
    - 압축 해제는 수정 시각을 빌드 시각으로 남기므로 생성 시각이 필요하다.
    - agy는 교체할 때 파일 터널링으로 생성 시각이 예전 값으로 남을 수 있어 수정 시각이 필요하다.
    - Harbor가 설치한 버전은 설치 완료 시각도 함께 본다. 예전 폴더를 다시 고르면 폴더 시각이 오래된 값이기 때문이다.
- **배포 확인:**
  - Codex: `https://releases.openai.com/codex/channels/latest`의 `tag_name`과 `Last-Modified`. 공식 설치 스크립트가 쓰는 채널이다. GitHub API는 공용 IP에서 호출 제한에 걸린다.
  - npm: 레지스트리 문서의 `time`과 `dist-tags.latest`. `latest`를 넘지 않는 일반 버전 중 24시간이 지난 가장 새 버전을 고른다.
  - 확인 결과는 하룻밤 동안 기억한다.
- **설치:**
  - npm: `cmd.exe /d /c npm install -g --prefix <셸 스크립트 폴더> <패키지>@<버전>`.
  - standalone: `codex update`와 같은 `irm https://chatgpt.com/codex/install.ps1 | iex`에 `CODEX_NON_INTERACTIVE=1`, `CODEX_RELEASE=<버전>`을 준다. 비대화 모드는 다른 설치본을 지우거나 질문하지 않는다.
  - 설치 뒤 다시 확인한 버전이 목표와 다르면 실패로 기록한다.
- **npm 설치를 할 수 있는 조건:**
  - 실행 중인 프로세스 중 그 실행 파일을 쓰는 것을 모두 찾는다. 각각이 어느 터미널의 `monitorPid`(pty-worker) 아래에 있는지 부모를 따라 올라가 확인한다. 부모가 자식보다 늦게 시작했으면 재사용된 pid로 본다.
  - Harbor 탭이 아닌 프로세스가 하나라도 있으면 미룬다. Harbor 안의 IDE 채팅도 여기에 해당한다.
  - 모두 쉬고 있으면 전부 닫는다. 프로세스가 모두 끝난 것을 확인한 뒤 설치하고, 결과와 관계없이 다시 연다.
- **다시 열기:**
  - `Terminals.suspendLocal`은 프로세스를 빈 자리 표시로 바꾸고 기존 PTY를 닫는다. 이전 프로세스의 마지막 출력과 종료 이벤트는 `attachLocal`이 버리므로 화면에 `terminal-exit`가 가지 않는다.
  - `resumeLocal`은 `localSessionRecord`(Harbor 재시작 복원과 같은 계획)로 `spawnTerminal`을 다시 부르고, 마지막 크기로 띄운다. `create()`도 같은 `spawnTerminal`을 쓴다.
  - 닫는 사이에 사용자가 탭을 닫았으면 다시 열지 않는다. 다시 열기에 실패하면 탭은 종료 상태로 남는다.
  - 닫을 때 대체 화면·마우스·괄호 붙여넣기·kitty 키보드 모드를 끄는 시퀀스와 안내 한 줄을 화면에 넣는다.
- **쉬는 대화 판단(`ready`):** `agentState`와 `screenWorking`, `jobs`(Claude의 백그라운드 명령·모니터, 스스로 다시 시작할 시각, 2.4.0), 공동 작업 사용 여부, `lastInput`(15분)·`lastOutput`(10분), `promptInput`을 본다.
  - `promptInput`은 글이 있는 마지막 줄부터 위로 24줄 안에서(`promptRow`) 가로줄 바로 아래의 `›`(Codex)·`❯`(Claude)·`>`(agy) 줄을 찾는다.
  - 기호 뒤에 흐린 글씨(SGR 2)가 아닌 글자가 있으면 draft로 본다. 그런 줄이 없으면 unknown이다.
  - Codex 0.179와 Claude Code 2.1.353은 안내 문구를 흐린 글씨로 그린다(격리 실행으로 확인). agy의 안내 문구 모양은 확인하지 못했다. 흐린 글씨가 아니면 다시 열지 않는다.
- **알림:**
  - `TerminalNotices.cliUpdate`가 밤마다 한 건을 만든다. 새 결과가 생기면 다시 안 읽음으로 표시한다.
  - 알림에는 다시 연 탭(없으면 이 PC의 아무 탭)의 id를 붙인다. `/api/notices/read`가 터미널 id만 받기 때문이다.
  - 미룸만 있는 확인은 알리지 않는다.

### Windows 터미널의 Codex 붙여넣기 (2.0.100)

- **Codex가 붙여넣기를 받는 두 경로:**
  - Codex(0.179 기준)는 Windows에서 콘솔을 키 레코드 모드로 둔다. 시작할 때 crossterm의 `prepare_windows_framed_paste`(250ms)로 DECRQM `?2004$p`와 `?9001$p`를 묻는다. 둘 다 인식된다는 답이 오면 `?9001h`를 쓰고 VT 입력으로 바꾼다(`negotiate_framed_paste`). 이때만 괄호 붙여넣기가 `Event::Paste` 하나로 온다.
  - 협상이 안 되면 붙여넣기는 키 이벤트로 온다. Codex는 키 간격으로 붙여넣기를 짐작한다(`paste_burst.rs`, Windows는 활성 상태에서 60ms). 이 짐작이 끊기면 1,000자를 넘는 글도 조각마다 따로 들어가서 `[Pasted Content N chars]`가 되지 않는다. 0.179에서는 Enter(CR)가 섞인 붙여넣기가 특히 쉽게 끊긴다.
- **Harbor 쪽 원인:**
  - xterm.js는 `?9001$p`에 `;0`(인식 못 함)으로 답한다.
  - ConPTY는 시작할 때 DA1(`ESC [ c`)을 보낸다. Harbor가 시작하며 다시 연 로컬 터미널에는 화면이 아직 없어서 이 질의에 아무도 답하지 않았고, Codex의 질의도 답을 못 받았다.
- **대응:** `src/server/terminal-queries.ts`의 `ConsoleQueryResponder`를 둔다. `host.kind === "local"`이고 `process.platform === "win32"`인 터미널에만 붙인다. `TerminalColorResponder` 다음 단계에서 라이브 출력에만 적용한다(다시 보내는 화면 기록에는 적용하지 않는다).
  - DA1(`ESC [ c`, `ESC [ 0 c`)에는 `ESC [ ? 1 ; 2 c`로 답한다. xterm.js와 같은 답이다.
  - `?2004$p`에는 프로그램이 보낸 `?…2004h/l`을 따라 `;1` 또는 `;2`로 답한다.
  - `?9001$p`에는 `;2`(인식함, 꺼짐)로 답한다. Windows Terminal과 같다. Codex가 이어서 `?9001h`를 보내도 xterm.js는 무시하고 키를 그대로 보낸다. Shift+Enter가 일반 Enter와 구별되지 않는 것은 전과 같다.
  - 답한 질의는 출력에서 지운다. 화면이 열려 있어도 xterm.js가 다시 답하지 않는다. 다른 CSI 질의(`>c`, `>0q`, `?u`, 다른 DECRQM 등)와 OSC·DCS·APC·PM·SOS 내용은 그대로 넘긴다.
- **영향 범위:**
  - Claude Code는 시작할 때 DA1(ConPTY), `>0q`, `?u`만 보낸다. DA1 답은 전과 같다.
  - agy 실행 파일에는 9001 질의가 없다.
  - SSH 터미널(tmux·일반)은 이 응답기를 쓰지 않는다. 원격 Linux의 Codex는 괄호 붙여넣기를 그대로 받는다.
- **확인 방법:** 격리된 `CODEX_HOME`(가짜 `auth.json`, `[windows] sandbox = "elevated"`)으로 `Terminals.create(..., { program: "codex" })`를 띄운다. 출력에 `?9001h`가 두 번 나오면 협상된 것이다. 한 번은 ConPTY, 한 번은 Codex가 보낸다.

### 엑셀·워드 미리보기 (2.0.99)

- **분류:** 서버 `files.preview`는 확장자만 보고 판단한다. `.xlsx/.xlsm/.xltx/.xltm`은 `spreadsheet`, `.docx/.docm/.dotx/.dotm`은 `document`이다. 내용은 미리보기 창이 다운로드 경로(`fileUrl`)로 받아 브라우저에서 푼다. 로컬과 SSH 파일이 같은 경로를 탄다.
- **의존성:** npm 패키지를 추가하지 않았다. ZIP은 PowerPoint 미리보기의 `pptx/zip.ts`(DecompressionStream), XML은 DOMParser를 쓴다. 공통 부분은 `src/client/office/ooxml.ts`의 `OfficePackage`이다. 관계, 부품 경로, 그림 blob URL, `dispose`를 맡는다.
- **엑셀 읽기:** `office/xlsx.ts`가 통합 문서, 테마, 스타일, 공유 문자열을 먼저 읽는다. 시트는 탭을 고를 때 읽고 결과를 캐시한다(`read(index)`).
  - 시트 XML에서 `sheetData`를 떼어 나머지만 먼저 파싱한다. 행은 약 512K자 단위로 잘라 파싱하고, 조각 사이에 `setTimeout(0)`으로 양보한다. 미리보기 창이 Harbor 창과 렌더러를 같이 쓸 수 있어서 한 번에 오래 막지 않기 위해서다.
  - 시트 XML이 64MB를 넘거나 파일이 100MB를 넘으면 다운로드를 안내한다.
- **표시 형식:** `office/number-format.ts`가 맡는다.
  - 기본 형식 번호(한국어 날짜 27–36, 50–58 포함)를 안다.
  - 구역(양수;음수;0;글자)과 조건 구역을 처리한다. 색·로캘 태그는 지우고 통화 기호는 남긴다.
  - 날짜는 1900 윤년 버그와 1904 날짜 체계를 따르고, 경과 시간 `[h]`를 처리한다.
  - 숫자는 천 단위 쉼표, 끝 쉼표의 1/1000 배율, `?` 자리 맞춤, 분수, 지수를 처리한다.
  - 형식 문자열은 한 번만 파싱하고 캐시한다.
- **수식:** 계산하지 않는다. 셀에는 파일에 저장된 `<v>` 값을 보이고, 수식 입력줄에 `=수식`을 보인다. 저장된 값 없이 수식만 있는 파일(일부 생성 도구가 만든 것)은 빈칸으로 보인다.
- **시트 그리기:** `SpreadsheetPreview.tsx`는 행 단위로 `memo`한 `SheetRow`를 쓴다. 셀 선택과 더 보기는 바뀐 행만 다시 그린다.
  - 처음 500행을 그리고 이후 2,000행씩 더한다. 열은 256개(IV)까지다.
  - 셀에 `position: relative`를 두지 않는다. 행이 많을 때 스타일 재계산 비용이 커지기 때문이다. 선택한 셀과 고정 셀만 위치를 지정한다.
- **워드 읽기:** `office/docx.ts`가 블록 목록(문단, 제목, 표, 상자, 쪽 나누기)과 각주·미주를 만든다.
  - 서식은 docDefaults → 기본 문단 스타일 → basedOn 체인 → 직접 서식 순으로 쌓는다.
  - 번호 매기기는 카운터와 형식(decimal, roman, letter, ganada, chosung, 원 숫자, 한국어 숫자)을 처리한다. Symbol·Wingdings의 사설 영역 글머리는 일반 문자로 바꾼다.
  - 필드는 결과 부분만 쓴다. `w:del`은 버리고 `w:ins`와 `moveTo`는 본문으로 넣는다.
  - 쪽 매김, 머리글·바닥글, 떠 있는 개체의 배치는 재현하지 않는다.
- **안전:**
  - 글자는 React 텍스트 노드로만 넣는다.
  - 링크는 `http:`·`https:`·`mailto:`만 연다. `target=_blank`, `rel=noreferrer noopener`이다.
  - 그림은 패키지 안의 부품을 blob URL로만 쓴다. 외부 관계(`TargetMode="External"`)의 그림은 그리지 않는다.
  - 글꼴 이름과 색은 정리한 값만 style에 넣는다.
- **링크 인식:** `src/shared/links.ts`의 파일 이름 단독 패턴에 `xlsx|xlsm|docx|docm`을 더했다.
- **테스트:** `office/test-office.ts`의 합성 파일을 쓴다. `pptx/test-deck.ts`의 `zip()`을 재사용한다.

### 휴대폰 AI 남은 한도 (2.0.98)

- 휴대폰은 PC용 `/api/` 경로를 쓸 수 없다(PC 기기 등록 전용). 그래서 `MobileGateway`에 `GET /mobile-api/quota/:kind`(`accounts` | `antigravity`)를 두었다. 등록한 기기의 쿠키가 필요하다. `?refresh=1`은 강제 조회다.
- `MobileOperations.quota`는 `index.ts`에서 `hub.host("local")`만 읽는다. `accounts`는 `HostInsights.quota`(Codex·Claude)를, `antigravity`는 `antigravityQuota.read`를 부른다. PC 패널과 캐시·최소 간격(Codex·Claude 강제 15초, agy 강제 60초·기본 10분)을 같이 쓴다. 응답에서 `account`(이메일)는 뺀다.
- 화면은 `src/client/mobile/MobileQuota.tsx`이다. 세션 목록 탭일 때만 읽는다(`active`). 숨겨진 페이지에서는 읽지 않는다. 화면에 돌아오면 `visibilitychange`에서 기한이 지난 것만 다시 읽는다. 실패하면 30초 뒤 다시 시도한다. agy 조회는 18초 넘게 걸릴 수 있으므로 요청 제한 시간은 45초이다. 15초 제한인 공통 `api()`를 쓰지 않는다.
- 타일의 숫자는 남은 비율이 가장 낮은 한도이다. 색 기준(30% 미만 주황, 10% 미만 빨강)은 PC 패널과 같다. 폴링 상태는 이 컴포넌트 안에만 있어서 세션 목록과 입력창을 다시 그리지 않는다.

### 대화 보기의 따라가기 복귀 (2.0.97)

- `TerminalConversation`은 여전히 위로 읽는 의도(위쪽 휠, 터치, 스크롤바 누름, PageUp·Home·↑, 선택 중 끌기)가 있을 때만 따라가기를 푼다. 풀린 동안에는 기록 갱신을 `pending`에 두고 `TerminalNativeFlow`를 `frozen`으로 둔다.
- 복귀 조건은 `atEnd`(남은 거리 4px 이하)이다. scroll 이벤트에서 아래로 움직여 끝에 닿았거나, 이미 끝에서 아래쪽 휠 또는 End·PageDown·↓를 눌렀거나, 끝에서 선택이 풀렸으면 `resumeFollowing`을 부른다. 예전에는 아래쪽 휠 뒤 1초 안의 scroll만 인정해서 스크롤바·터치로 돌아오면 멈춘 채 남았다. 125%·150% 배율에서는 끝에서도 거리가 1px 안팎으로 남는다.
- 풀린 동안 들어온 CLI 출력은 `onFrozenFrame`에서 `unread`로 표시하고, 버튼은 **새 출력 · 맨 아래로**가 된다. Codex·agy의 선택 창 확인(`revealInsetDialog`)은 같은 콜백에서 그대로 한다.
- 실시간 영역의 `frozen`에서 `selected`를 뺐다. `TerminalNativeFlow`는 선택의 시작·끝이 자기 줄이나 작업 영역 안에 있으면 스스로 갱신을 미룬다. 앞선 기록 답변에만 있는 선택은 아래 실시간 줄을 멈추지 않는다. 기록 DOM 교체(`apply`)는 전처럼 선택이 있으면 미룬다.

### 등록 서버 삭제 (2.0.96)

- `DELETE /api/hosts/:id`는 다른 변경 요청처럼 UI 토큰이 필요하다. `terminals.list()`에 그 서버의 터미널이 하나라도 있으면(끝난 탭 포함) 거절한다. 그다음 `hub.removeHost`, 기록 읽기·파일 연결 캐시 정리, `credentials.remove` 순서로 처리한다.
- `Hub.removeHost`는 `local`과 마지막 서버를 거절한다. 앱 연결이 있으면 `disconnect`를 거쳐서, 실행 중인 작업이 있으면 그 오류로 멈춘다. `state.json`의 `hosts`와 그 서버의 `sessions`를 함께 빼고, 저장에 실패하면 둘 다 되돌린다. 원격 서버에는 접속하지 않는다.
- 활동·전송·토론 기록은 지난 기록으로 남긴다. 공동 작업·IDE 대화가 지운 서버를 다시 찾으면 기존 `서버를 찾을 수 없습니다` 오류가 난다.
- 화면은 `HostEditor`의 `.host-delete` 영역이다. 두 번 눌러야 요청하며 `local`과 하나 남은 서버에는 버튼이 없다.

### 휴대폰 터미널 보기의 스크롤과 기록 (2.0.95)

- 터미널 보기(`MobileTerminalRich`)는 더 이상 `MobileConversation`을 기록 맨 위에 넣지 않는다(`renderHistory` 제거). Claude처럼 정상 버퍼에 대화가 남는 CLI에서는 같은 턴이 두 번 보였고, 비동기로 도착하는 기록 페이지마다 스크립트 위치 보정이 필요했다. `MobileConversation`의 embedded 모드는 컴포넌트와 `history-notice.browser.test.ts`에 남아 있다.
- **터미널 보기의 끝 따라가기 (2.9.0):** CLI가 화면을 지우고 다시 그리면 내용이 잠깐 짧아지고, 브라우저가 스스로 위로 옮긴다. 그 scroll 이벤트는 내용이 다시 길어진 뒤에 오므로 전에는 사람이 올린 것으로 읽혀 화면이 멈췄다. 이제 그릴 때마다 그 자리에서 끝에 다시 붙인다(`keepEnd`; React가 그린 직후의 `onDrawn`과 `ResizeObserver`). 규칙은 `mobile-terminal-end.browser.test.ts`가 지킨다.
- 위쪽 400줄 추가(`setLimit`)는 scroll 이벤트가 160ms 멈추고 touch가 없을 때만 한다. iOS는 끄는 중이나 관성 중에 바꾼 `scrollTop`을 지키지 않아, 보정이 사라지면 새 맨 위에서 다시 불러오기가 이어졌다. 대화 보기처럼 column-reverse로 바꾸지 않은 것은 `terminal-viewport.ts`의 따라가기·xterm 위치 계산과 기존 테스트가 위→아래 좌표를 쓰기 때문이다.
- 입력창 `onChange`는 `viewportRef.current.latest()`를 부르지 않는다. 전송 수신 처리만 최신으로 옮긴다.
- 대화 카드의 **터미널에서 보기**는 `terminalPeek`(그 터미널 id)만 바꾼다. `harbor.mobile.view`에 저장하는 것은 위쪽 전환(`chooseView`)뿐이다.

### 대화 보기의 Codex 입력란 위 간격 (2.0.94)

- 쉬는 Codex 화면에서 `nativeChrome`은 입력 줄(`›`)을 시작으로 돌려주고, `liveTranscriptLayout`은 저장된 답 아래 빈 행을 건너뛴다. 그래서 `TerminalNativeFlow`가 받는 범위는 `start === split === 입력 줄`이다.
- `TerminalNativeFlow`는 이때(Codex, 기록 탐색 아님) `codexComposerTop`으로 시작을 위 여백 행(글자 없음) 또는 가로줄과 그 위 빈 행 하나까지 올린다. 글자 있는 행과 `baseY` 위 행은 가져오지 않는다.
- `nativeChrome`의 결과는 바꾸지 않는다. `codexScreenText`(기록 대조)와 `liveTranscriptLayout`의 대조 범위가 이 값을 쓴다.

### 대화 보기의 터미널 줄 폭 맞춤 (2.0.93)

- CLI는 xterm 열 수에 맞춰 줄을 그리지만, 대화 보기(`terminal-conversation-body`)는 좌우 여백 10px과 스크롤바만큼 좁다. 대체 글꼴로 그려지는 기호는 한 칸보다 넓을 수도 있다.
- `useNativeRowSpacing`(`native-row-spacing.ts`)은 `TerminalNativeFlow`의 두 줄 영역(입력란 쪽, 작업 기록 쪽)마다 영역 폭과 그 영역 줄들의 캔버스 측정 폭으로 `--native-row-spacing`을 정한다. `.terminal-native-row`가 이 값을 `letter-spacing`으로 쓰고, 배경 채움 층도 같은 값을 물려받는다.
- 줄이기만 하고 한 글자 폭의 12%까지만 줄인다. 그보다 넓은 줄은 크기 변경 중의 오래된 화면으로 보고 줄바꿈에 맡긴다. 캔버스와 DOM의 소수점 배치 차이 때문에 1px 여유를 둔다.
- 열 수(`fit`)는 대화 보기 폭에 맞추지 않는다. 맞추면 화면 모드를 바꿀 때마다 PTY 크기가 바뀌고 CLI가 다시 그린다.

### 연결할 수 없는 서버 터미널 지우기 (2.0.92)

- `Terminals.close(id)`는 서버 터미널이면 서버에 접속해 tmux 세션을 끝낸 뒤에만 목록에서 지운다(`closeDurable`). 이 원칙은 그대로다.
- `close(id, { abandon: true })`(`POST /api/terminals/:id/close` 본문 `{ "abandon": true }`)는 사용자가 닫기 실패 뒤 고른 경우에만 쓴다. `abandonDurable`은 서버에 접속하지 않고, 다시 연결 시도를 멈추고, 레지스트리에서 지운다. 진단 기록 분류는 `user-abandon`이다.
- 연결된 터미널에 `abandon`이 오면 `closeDurable`로 넘겨 실제로 끝낸다. "목록에서만 지우기"가 작업 종료를 건너뛰는 지름길이 되지 않게 하기 위해서다.
- 화면에서는 `CloseTerminalDialog`가 서버 터미널 닫기 실패를 창 안에 보여 주고, 그때만 "목록에서만 지우기" 버튼을 낸다.

### Codex 모델 목록과 기본 모델 (2.0.91)

- 토론·연구의 Codex 모델 목록은 그 서버 Codex CLI의 `model/list`에서 받는다. 새 모델은 CLI가 지원하는 버전이어야 목록에 나온다(GPT-6.3 Astra는 0.177.1 이상). Harbor에 모델 이름을 따로 넣지 않는다.
- `model/list`의 `isDefault`는 계정에 추천하는 모델이다. CLI가 `-m` 없이 실행하는 모델은 `config.toml`의 `model`(사용 중인 프로필이 있으면 그 프로필의 `model`)이다. `History.models`는 `config/read`로 이 값을 읽어 기본 모델 표시를 바꾼다(`configuredModel`, `configuredDefault`). 읽지 못하면 목록의 기본값을 그대로 둔다.
- 추론 노력은 `researchEfforts`에 있는 값만 목록에 남긴다. GPT-6.3 Astra의 `persistent`는 일부러 넣지 않았다. 넣으려면 토론 차례 시간 제한부터 정해야 한다.
- API 환산 비용표(`codex-usage-history.ts`)는 OpenAI 모델 페이지에서 확인한 날짜와 함께 고친다.

### Claude 진행 메모(thinking "updates") (2.0.90)

- Claude Code 2.1.325부터 작업 중 진행 메모를 `thinking` 블록으로 저장하고, 그 기록에 `thinkingDisplay: "updates"`를 붙인다. 숨겨진 추론은 같은 표시 아래 빈 `thinking`과 서명으로만 남는다.
- `claudeProgressUpdates(row)`(`claude-history-items.ts`)가 이 기록을 판별한다. `messageText`는 이 기록에서 내용이 있는 `thinking`만 글로 읽는다.
- `projectClaudeRecord`는 `thinking`만 있는 이런 기록을 `commentary`로 둔다. `stop_reason`이 `end_turn`이어도 최종 답이나 차례 완료로 보지 않는다.
- 다른 `thinkingDisplay` 값이나 표시가 없는 `thinking`은 계속 숨긴다. 표시 조건을 넓히지 않는다.

### 이전 연결이 잡고 있는 Harbor 포트 (2.0.89)

- 서버 유지 터미널을 다시 연결할 때는 `durable.record.remotePort`와 같은 포트로 `forwardIn`을 요청한다. 서버의 CLI가 그 포트를 알고 있기 때문이다.
- PC 전원이 갑자기 꺼지면 서버의 이전 `sshd` 연결이 포트를 잡은 채 남는다. 이때 `Terminals.releaseStaleForward`가 다음 순서로 처리한다.
  1. `staleForwardHolders`(`durable-ssh.ts`)가 `sh -s`로 `staleForwardScript`를 실행한다.
  2. 스크립트는 `ss -ltnp`로 포트를 잡은 pid를 찾는다. 그중 `comm`이 `sshd*`이고, 직계 자식의 `cmdline`에 이 터미널의 tmux 소켓 이름(`harbor-` + 32자리)이 들어 있는 pid만 `stale PID`로 출력한다.
  3. tmux 클라이언트는 프로세스 이름을 `tmux: client (소켓 경로)`로 바꿀 수 있으므로, `attach-session` 같은 인자 대신 소켓 이름으로 맞춘다.
  4. 찾은 pid에만 `endStaleForward`로 `kill -TERM`을 보낸 뒤, 0.2·0.4·0.8·1.6·3초 간격으로 같은 포트를 다시 요청한다.
- 다른 프로세스가 포트를 잡았거나 스크립트가 실패하면 아무것도 끝내지 않고 기존 `forwarding` 오류와 재시도로 돌아간다. 판별 조건을 느슨하게 하지 않는다.
- 끝낸 경우 진단 기록(`terminal-disconnects.jsonl`)에 `stale-forward`를 남긴다.

### 휴대폰 보내기의 Enter 분리와 확인 (2.0.88, 2.1.1)

- `MobileGateway`의 `/mobile-api/input`은 `submit`이 켜진 텍스트를 모든 호스트·CLI에서 붙여넣기와 Enter로 나눠 쓴다. 순서는 `submit-message.ts`가 맡는다.
  1. 붙여넣기 방식은 백엔드 화면(`TerminalScreen.messageScreen`)의 2004 모드로 정한다. 휴대폰이 보낸 `bracketed`는 화면이 모를 때만 쓴다. 휴대폰 화면은 원본 출력의 뒷부분만으로 복원될 수 있어 이 모드를 놓친다.
  2. 붙여넣기 뒤 최소 200ms, 최대 2.5초 동안 글이 입력창에 나타나기를 기다린다.
  3. Enter 뒤에 입력창(`promptView`)이 비었는지 두 번 연속 확인한다. 글이 남아 있을 때만 권한을 다시 확인하고 Enter를 다시 쓴다. 최대 3번이고 글은 다시 쓰지 않는다. 그래도 남으면 응답에 `left: true`를 넣는다.
- Claude Code와 Codex는 메시지를 받으면 훅이 느리거나 답변 중이어도 입력창을 바로 비운다. 이 확인은 여기에 기댄다. CLI를 올린 뒤 이 동작이 바뀌면 거짓 "아직 전송되지 않았습니다"가 나온다.
- 입력창이 `unknown`(승인·질문 창, 다른 프로그램)이면 Enter를 다시 쓰지 않는다. 이 조건을 없애면 승인을 대신 누를 수 있다.
- Claude Code의 입력창 안내("Press up to edit queued messages")는 흐린 글자가 아니라 `❯`와 같은 회색이다. `promptView`가 색으로 구분한다.
- 휴대폰은 화면이 꺼지면 제어권을 바로 반납한다. `TerminalControl.pin`은 보내는 중의 반납을 끝까지 미룬다. 다른 기기의 인계와 기기 해제는 미루지 않는다.
- SSH 터미널은 원격 tmux 안에서 CLI를 실행한다. tmux는 붙여넣기 끝 표시와 Enter를 한 번에 넘기므로, Enter가 붙여넣기에 포함되어 제출되지 않을 수 있다. 붙여넣기와 Enter를 다시 한 번의 write로 합치지 않는다.
- IDE의 터미널 제출(`ide-conversation.ts`)은 아직 한 번의 write로 보낸다. 같은 증상이 보고되면 같은 방식으로 나눈다.

### 업로드 관리와 터미널 크기 반영 (2.0.87)

- 파일 화면(`FilesBrowser`)과 사이드바 탐색기(`DirectoryTree`)의 업로드는 `src/client/upload-jobs.ts`가 맡는다. 화면은 `startUpload`로 시작하고, `useUploadJob(origin)`으로 자기 업로드를 읽고, `cancelUpload`·`dismissUpload`로 조작한다.
  - 화면이 닫혀도 업로드를 중단하지 않는다. 화면의 unmount에서 업로드를 abort하면 안 된다.
  - origin(`files`·`explorer`)마다 한 번에 하나만 실행한다. 새 업로드는 같은 origin의 끝난 결과를 대신한다.
  - 진행 중 상태는 관리자 안에서 바로 고치고, 0.1초마다 한 번 복사본을 알린다. 10만 개 파일도 진행마다 목록 전체를 복사하지 않기 위해서다.
  - 화면은 `useUploadView(origin)`으로 자기가 떠 있음을 알린다. 그 origin의 화면이 하나도 없을 때만 `DownloadTray`가 업로드 카드를 그린다. 영역 이름은 "파일 전송"이다.
  - 끝난 뒤의 목록 다시 읽기는 `onUploadFinished`로, 인증 오류와 준비 실패 표시는 `onUploadProblem`으로 받는다. 받는 쪽은 같은 서버를 보고 있을 때만 반영한다.
  - 업로드가 하나라도 실행 중이면 관리자가 `beforeunload` 확인을 건다.
- 터미널(`TerminalPane`, `TerminalSideShell`)의 ResizeObserver는 `settledResize`를 거친다. 관찰된 크기 변화는 `RESIZE_SETTLE_MS`(150ms) 동안 다른 변화가 없을 때 `resize()`를 한 번 부른다.
  - 탭 표시, 글꼴 변경, 제어권을 가져올 때의 명시적 호출은 지금처럼 즉시 `resize()`를 부른다.
  - 배율이 다른 모니터 사이를 지날 때 창 크기가 잠깐 바뀌었다 돌아오는 경우가 있다. 이때 크기를 CLI에 보내지 않기 위해서다. 150%와 175% 모니터 사이로 프로그램이 창을 옮긴 시험에서, 배율 전환 직후 창의 CSS 크기가 17% 바뀌었다.

### 옆 대화 창의 스크롤과 크기 (2.0.86)

- 답변 중에는 목록을 1초마다 다시 읽어 `selected`가 매번 새 객체가 된다. 그래서 로그 위치는 그 변화마다 정하되, 맨 아래로 내리는 경우는 세 가지뿐이다.
  - 처음 보이는 대화일 때다(`placed`가 `key`와 다름). 옆창 열기, 목록에서 돌아오기, 다른 대화 고르기가 여기에 든다.
  - 보낸 직후다(`toBottom`).
  - 직전에 본 내용의 맨 아래에 있었을 때다(`scrollTop + clientHeight >= seen - 24`).
- `seen`은 지난번 위치를 정할 때의 `scrollHeight`다. 스크롤 이벤트는 화면 갱신 때 전달되므로, 숨긴 창이나 바쁜 창에서는 새 내용보다 늦게 올 수 있다. 그래서 스크롤 이벤트로 따라가기 여부를 정하지 않는다.
- 크기는 `--side-chat-width`·`--side-chat-height` 변수로 주고, CSS가 `min(…, calc(100% - …))`로 터미널 안에 가둔다.
  - 끄는 동안에는 이 변수를 DOM에 바로 쓰고, 놓을 때 한 번만 상태와 `localStorage`에 반영한다. 끄는 동안 대화 전체를 다시 그리지 않기 위해서다.
  - 크기를 바꾸기 전에 맨 아래였으면 `hold`로 표시하고, `useLayoutEffect`가 바뀐 뒤 다시 맨 아래로 맞춘다. 이때 `seen`도 새 높이로 바꾼다.
- 창은 오른쪽 아래에 고정되어 있으므로 손잡이는 위쪽 테두리, 왼쪽 테두리, 왼쪽 위 모서리에 있다. 키보드 조작은 모서리(`role="separator"`)에만 있다.

### 작업 중 차례의 보고와 접힘 (2.0.85)

- `TerminalConversation`은 차례마다 `transcriptSections`를 한 번 계산하고, 뒤에서부터 훑어 각 작업 묶음 뒤에 보고가 있는지(`reported`) 정한다. 보고는 `final_answer`가 아닌 assistant 항목이다. 차례 상태가 `live`이고 보고가 뒤따르는 묶음은 기본으로 접히고, `WorkGroup`이 이름을 "작업 과정"으로 바꾸고 작업 중 표시를 뺀다.
- 일하는 중에 보낸 말(`midTurn`)도 보고처럼 앞의 묶음을 접는다(2.4.0).
- `workViews` 키는 `차례:상태:묶음`이다. 사용자가 고른 열림 상태는 보고가 와도 유지된다.
- 진행 중 묶음은 최근 단계만 한 줄씩 보여 준다(2.0.103, 위 "실행 중 차례의 화면"). `WorkStep`은 묶음의 기본값을 따르고, 사용자가 누른 뒤에는 그 선택(`chosen`)을 따른다.
- Claude 기록은 차례가 끝나야 중간 글에 `commentary`를 붙인다(`claude-history-items.ts`). 그래서 작업 중에는 phase 없는 assistant 항목도 보고로 본다. 최종 답도 차례가 끝났다고 알려지기 전까지는 앞의 묶음을 접는다(2.0.103).

### 진행 중 사회자와 따로 대화·바로잡기 (2.0.84)

- `POST /api/debates/:id/aside`가 `Debates.aside`를 부른다. 사회자가 있고 토론이 진행 중이거나 멈춰 있으며(`running`/`paused`), 정리 단계가 아니고, 앞서 보낸 글의 답을 기다리지 않을 때만 받는다.
- 메시지 구분:
  - 사용자의 글과 사회자의 답은 `stage: "aside"`다. `discussionFor`와 서기는 stage가 있는 메시지를 빼므로 참여자에게 가지 않는다. `userInRound`도 `!m.stage`를 확인한다. 이 확인이 빠지면 사적인 글이 참여자에게 "사용자가 끼어들었다"로 새어 나간다.
  - 사회자가 답 끝에 쓴 `[참여자에게]…[/참여자에게]` 블록은 `debateRelay`가 떼어 내고, `kind: "moderator", relay: true`(stage 없음, `to` 없음) 메시지로 넣는다. 참여자는 `relayedSince`로 자기 마지막 답 뒤의 전달을 안내받는다.
  - `spoke`, 진행 판단(decision) 조회, 클라이언트 사회자 카드의 마지막 노트는 `relay`를 뺀다. `to`가 없어 과제 배정·발언 순서·테이블 화살표에도 끼지 않는다.
- 실행:
  - 사적인 답은 진행 루프 밖에서 `turn(…, "aside")`으로 돈다. `alive()`는 토론 상태와 상관없이 방이 있고 취소되지 않았는지만 본다. 그래서 멈춘 뒤에도 답을 받는다.
  - 사회자의 모든 차례(주제 다듬기, 시작, 노트, 정리)와 사적인 답은 `chair()` 프로미스 사슬로 한 번에 하나씩 돈다.
  - 사적인 답은 `status.job`을 쓰지 않고 새 job id를 쓰며, 끝나도 `status.job`을 지우지 않는다. 재시작 뒤 이어 받는 사회자 차례와 섞이지 않게 하기 위해서다. `status.aside`가 있는 동안 `stop()`은 사회자 상태를 idle로 바꾸지 않는다.
  - 재시작 때 답을 기다리던 글이 있으면 `stage: "aside"` 안내를 넣고 `status.aside`를 지운다. 사적인 답은 이어 받지 않는다.
- 프롬프트: `asidePrompt`(지금 단계·토론·사적인 대화), `moderatorPrompt`와 `resultsPrompt`의 `privateTalk`. 노트 형식마다 `setRight()`의 **바로잡기** 항목이 들어가고, 역할 카드 원칙 7이 기준이다. 아이디어를 내는 라운드에서는 질문 이탈과 밝히지 않은 조건 변경만 짚는다.
- 화면: `DebateRoom`의 `chairable`(진행 중·사회자 있음·정리 아님)일 때 `.debate-target` 라디오 그룹이 나온다. `AsideMessage`가 사적인 대화를 그리고, `asideWait`이면 1초 간격으로 다시 읽는다.

### Codex 작업 줄의 머리말 (2.0.84)

- `codexWorkingFooter`는 `esc to interrupt`가 붙은 줄을 머리말과 상관없이 작업 줄로 본다. Codex는 머리말을 추론 요약 제목이나 `Compacting context`로 바꾼다. 안내가 없는 줄은 정해진 머리말 목록만 인정한다.
- 머리말은 괄호 없이 1~120자이고 공백이나 괄호로 시작하지 않는다. 그래서 `(2m 06s • esc to interrupt)`만 있는 줄은 작업 줄이 아니다.

### Codex 작업 표시 줄의 뒤 안내 (2.0.83)

- `codexWorkingFooter`는 `Working (…)` 괄호 뒤에 `·`로 나뉜 안내 조각(최대 80자, 괄호 없음)이 이어지는 줄도 인정한다. 새 Codex는 백그라운드 터미널이 있으면 `· 1 background terminal running · /ps to view · /stop to close`를 붙인다.
- 이 함수는 서버의 탭·휴대폰 상태와 브라우저의 대화 찾기가 같이 쓴다. Codex가 작업 줄 형식을 바꾸면 이 파일과 `terminal-activity.test.ts`의 예시를 함께 고친다.

### 연결되지 않은 Codex 표시와 Claude 화면 상태 (2.0.82)

- `Terminals.checkScreen`은 출력 200ms 뒤 화면을 읽는다. 읽는 동안 출력이 더 오면 `recheckScreen`으로 한 번 더 읽는다.
- 터미널에 `agentKind`가 없으면 `watchScreenAgent`가 `TerminalScreen.codexScreen()`을 쓴다. 이 함수는 대체 화면 여부, 상태 줄 여부, 작업 표시 여부를 돌려준다.
  - 상태 줄이 보이면 `screenAgent = "codex"`가 된다. 대체 화면을 떠나면 지운다.
  - 작업 중이면 `workingConversation = ""`가 된다. 연결되지 않은 터미널은 대화 ID가 없기 때문이다.
- `activityList()`는 `agentKind`가 없을 때만 `screenAgent`를 넣는다. `mobileList()`는 연결된 Codex에만 화면 작업 상태를 `agentState`에 쓴다. Claude는 훅 상태를 그대로 두고 `screenWorking`을 따로 보낸다(2.4.0). 휴대폰 답변 완료 알림(`MobileCompletions`)이 `Stop` 뒤 상태가 `idle`인지 보기 때문이다. 휴대폰 화면은 둘을 함께 보는 `agentWorks`·`agentWaits`(`session-activity.ts`)로 판단한다.
- Claude는 답한 뒤 1분 동안 입력이 없으면 `Notification`(`notification_type: "idle_prompt"`)을 보낸다. 승인 요청이 아니므로 `idle`로 둔다(2.4.0). 그전에는 이때 PC에 "승인 대기", 휴대폰에 "입력이나 승인을 기다리고 있습니다."가 나왔고 IDE 대화가 보내기를 거절했다.
- `GET /api/terminals/:id/usage`는 `agentKind ?? screenAgent`로 판단한다. 대화 ID는 브라우저가 화면에서 찾은 값(`useTerminalHistorySession`)이다.
- 상태 줄 규칙(`codexStatusTitle`, `codexFooterRow`)은 `src/shared/codex-status-line.ts`에 있다. Codex 상태 줄 형식이 바뀌면 이 파일만 고친다.
- Claude 터미널도 `checkScreen`이 `TerminalScreen.claudeWorking()`(`claudeWorkingFooter`)으로 화면을 읽는다.
  - 읽는 범위는 커서 14행 위부터 화면 끝까지다. 결과는 `working`(스피너 타이머 또는 안내 줄)과 `prompt`(입력칸 아래 안내 줄의 `esc to interrupt`)다.
  - `screenWorking`은 Claude에 대해 `prompt`이거나 훅 상태가 `waiting`이 아니면 참이다. 승인 창이 열려 있는 동안 빨간색이 되지 않게 하기 위해서다.
  - **Esc (2.4.0).** Claude는 Esc로 멈추거나 질문 창을 닫을 때 훅을 보내지 않는다(2.1.355에서 확인). 그전에는 다음 말을 보낼 때까지 "작업 중"이나 "승인 대기"가 남았다. `rest`는 입력칸이 화면에 있고 도는 차례가 없다는 뜻이다. `Terminals.watchRest`가 2초 뒤에도 그대로면 `idle`로 바꾼다. 훅이 오면 다시 센다.
    - 창 제목을 먼저 본다(`TerminalScreen.title`). `✳ 주제`는 쉬거나 물어보는 중이고, `◐ 주제`(예전 버전은 `⠂ 주제`)는 차례나 백그라운드 에이전트가 도는 중이다. `… claude agents`는 에이전트 목록 화면이라 판단하지 않는다. Esc를 누르면 0.1초 안에 `✳`가 된다.
    - 줄만 보면 틀리는 때가 있다. 입력칸에 초안이 있으면 `esc to interrupt` 안내가 없어지고, 위로 올려 읽거나 창이 좁거나 API를 다시 시도하는 중이면 회전 줄도 안 보인다.
    - 제목이 없으면(`CLAUDE_CODE_DISABLE_TERMINAL_TITLE`, Harbor를 다시 켠 직후) 확실한 것만 믿는다. 입력칸이 비어 있고 일하는 표시가 없거나, 바로 위 줄이 `Interrupted`일 때다.
    - 백그라운드 에이전트의 도구 훅(`agent_id`)은 Claude가 이미 쉬고 있으면 제목이 도는 동안에만 `working`으로 바꾼다. 제목이 없으면 에이전트가 끝난 것을 알 수 없다.
    - `idle`로 바꾸면서 `rest` 이벤트를 보낸다. `AgentBridge.claudeRests`가 AI 사이의 상태(`peers.runtime`)도 `idle`로 맞춘다. 공동 작업은 그 상태를 보고 다음 일을 보낸다.
  - `jobs`는 입력칸 아래 줄의 `1 shell`, `2 monitors` 같은 표시다(2.4.0). Claude는 쉬지만 그 일은 돌고 있고, CLI를 닫으면 함께 끝난다. 밤 업데이트만 이것을 본다. `/loop`가 쓰는 `ScheduleWakeup`은 화면에 표시가 없으므로 훅의 `delaySeconds`로 안다(`wakesAt`). `CronCreate`의 예약은 대화를 다시 열어도 남아서 보지 않는다(2.1.355에서 확인).
- `SessionStart`의 `source: "compact"`는 `Terminals.markClaudeEvent`와 `AgentBridge`의 피어 상태 모두에서 이전 상태를 유지한다. 훅 스키마의 `source`는 선택 값이며, 형식이 맞지 않으면 버리고 훅 자체는 거절하지 않는다.

### 터미널 탭의 작업 상태 점 (2.0.81)

- `tabActivity(info)`(`terminal-activity.ts`): 종료·연결 끊김 → `offline`, `agentState === "working"` 또는 `screenWorking` → `working`(빨강, `--red`; 화면에 질문이 떠 있으면(`screenAsks`) 아니다), `awaitsPeer` → `talking`(빨강, 2.10.2), `agentKind`가 있으면 `ready`(초록, `--success`; 승인 대기 포함), 그 밖에는 `shell`(빈 원). 탭의 `.tab-activity-dot[data-activity]`로 그린다.
- `screenWorking`은 저장하지 않고 상태를 보낼 때만 붙인다. `Terminals.activityList()`가 Codex 화면의 작업 표시줄이 지금 열린 대화(`agentSessionId` 또는 `resumeThreadId`)에 대한 것일 때만 붙인다. 승인 대기 중에는 붙이지 않는다. 휴대폰의 `mobileList()`는 같은 조건으로 `agentState`를 `working`으로 바꿔 보낸다. 데스크톱은 `agentState`를 그대로 두어 대화 화면의 판단에 영향을 주지 않는다.
- Codex 화면 검사(`codexWorking`, 출력 후 200ms)가 바뀌면 `mobileActivity`가 나고, 데스크톱도 `broadcastState`로 상태를 다시 보낸다.

### 크기 제한 없는 업로드와 이어받는 다운로드 (2.0.80)

- **업로드 세션**(`Files`, 메모리): `startUpload(host, dir, name, size, { owner, mode, hosts })`가 이름을 검사하고, 대상이 없으면 `<dir>/.harbor-upload-<id>.part`를 `wx`로 만든다. `writeUpload(host, id, owner, offset, input)`는 `offset === received`일 때만 `r+`·`start: offset`로 쓴다. 한 요청은 `UPLOAD_CHUNK_BYTES`(64MB)와 남은 크기를 넘을 수 없다(413). 실패한 조각은 `received`를 바꾸지 않는다. 동시 쓰기와 위치 불일치는 409, 없는 세션·다른 owner는 404다.
- **완료**: `finishUpload`가 대상 이름을 다시 확인하고 옮긴다. 로컬은 `link` 뒤 `unlink`(하드 링크가 없는 파일 시스템은 존재 확인 뒤 `rename`), SFTP는 존재 확인 뒤 `rename`이다(SFTP v3 rename은 대상을 바꾸지 않는다). 실패하면 임시 파일만 지운다.
- **정리**: `cancelUpload`, 그리고 10분마다 6시간 멈춘 세션(`sweepUploads`). 세션은 메모리에만 있어 백엔드를 다시 시작하면 사라지고, 남은 `.part` 파일은 지우지 않는다(어느 요청이 만든 것인지 확인할 수 없다).
- **owner**: 앱은 `app:<desktop device id 또는 host>`, 휴대폰은 `mobile:<device id>:<terminal id>`. 다른 기기는 이어 쓸 수 없다.
- **API**: 시작은 `POST /api/hosts/:id/files/uploads`(`{path,name,size}`)·`POST /api/terminals/:id/attachments/uploads`(`{name,size}`, 0600). 이어서 `GET /api/uploads/:id`(받은 위치), `PUT /api/uploads/:id?offset=N`(본문은 조각), `POST /api/uploads/:id/complete`, `DELETE /api/uploads/:id`. 기존 한 번에 보내는 `PUT …/files/upload`·`PUT …/attachments`는 이전 화면용으로 남겼고 크기 검사를 없앴다(요청 시간 제한은 그대로 받는다).
- **휴대폰**: 게이트웨이의 `/mobile-api/terminals/:id/attachment/uploads`(+`/:upload`, `/:upload/complete`). 조각은 `express.raw` 16MB로 받아 64KB마다 기기·세션 바인딩·입력 권한을 다시 확인한다(기존 첨부와 같은 방식, 동시 2건). 클라이언트는 8MB 조각을 보낸다.
- **클라이언트**(`chunked-upload.ts`): 첫 조각 4MB, 이후 `속도×8초`(256KB~64MB, 직전의 두 배까지). 실패하면 조각을 반으로 줄이고 1·2·4·8·15초 기다린 뒤 `GET`으로 받은 위치를 확인해 이어 보낸다. 재시도는 네트워크 오류·408·409·429·5xx만, 한 조각에 8번까지다. 90초 동안 전송량이 없으면 그 요청을 끊고 재시도한다. 완료 응답을 잃고 다시 보낸 완료가 404면 이미 완료된 것으로 본다. 실패·취소하면 `DELETE`를 `keepalive`로 보낸다.
- **조각 크기 기준**: 다른 PC는 게이트웨이(`requestTimeout` 45초)를 거친다. 호스트 서버는 Node 기본값(300초)이다. 조각을 8초 정도로 맞춘다. 아주 느린 연결에서 첫 4MB 조각이 45초를 넘기면 실패할 때마다 반으로 줄여 256KB까지 내려간다(약 6KB/s 이상이면 통과).
- **목록 제한**: `UPLOAD_ENTRY_LIMIT` 100,000개, `UPLOAD_MANIFEST_BYTES` 24MB(전역 `express.json` 30MB 아래). 터미널 한 번에 `TERMINAL_UPLOAD_COUNT` 100개.
- **다운로드**: `GET /files/download`는 `sendDownloadFile`(`file-media.ts`)로 보낸다. `Accept-Ranges`, 강한 `ETag`(`"<크기 16진>-<mtime ms 16진>"`), `Last-Modified`, `Cache-Control: private, no-store, no-transform`. `If-Range`가 ETag나 Last-Modified와 같을 때만 206을 보내고, 다르면 200 전체를 보낸다. 데스크톱 셸(`downloads.cjs`)은 `interrupted`이고 `canResume()`이면 1·2·4·8·16초 뒤 `item.resume()`을 부르고 `resuming`(1~5)을 보고한다. 받은 양이 늘면 횟수를 0으로 되돌린다. Chromium은 보통 스스로 먼저 이어받는다. 폴더 압축은 `canResume()`이 거짓이라 실패로 끝낸다.
- **테스트**: `files-chunked-upload.test.ts`, `file-media.test.ts`, `desktop/downloads.test.cjs`, `desktop/downloads.browser.test.cjs`(600MB 업로드, `page.route`로 두 번째 조각을 `connectionreset`; 약 1.2GB 디스크를 잠시 쓴다).

### 데스크톱 다운로드 표시 (2.0.79)

- **허용 경로**: `desktop/downloads.cjs`의 `DOWNLOAD_PATH`(`download`·`download-folder`·`pdf`). 새 다운로드 경로를 만들면 여기에 넣는다. 빠지면 `will-download`가 조용히 취소한다(2.0.50~2.0.78의 폴더 압축이 그랬다).
- **거절**: 서버의 `refuseDownload`(`index.ts`)와 오류 처리기는 다운로드 경로의 오류에 `X-Harbor-Error`(URI 인코딩, 500자)를 붙인다. 데스크톱은 `onHeadersReceived`에서 `DesktopDownloads.headers`로 기록하고(60초), 같은 URL의 `will-download`를 취소해 실패로 보고한다.
- **끊김**: Chromium은 끊긴 다운로드를 `updated: interrupted`로 두고 `done`을 내지 않는다. `item.cancel()`로 끝내고 실패로 보고한다.
- **보고**: `harbor:download` 이벤트(`id, url, name, state, received, total, savePath?, error?`)를 시작한 webContents에만 보낸다. `state`는 `choosing`(저장 경로 없음)·`progressing`·`completed`·`cancelled`·`failed`이다.
- **IPC**: `harbor:download-show`·`harbor:download-cancel`은 `trustedWindow`와 같은 webContents의 항목만 받는다. show는 완료된 파일이 있을 때 `shell.showItemInFolder`만 부른다.
- **화면**: `trackDownload`(`host-download.ts`)가 요청 즉시 `preparing` 카드를 만들고, 셸의 이벤트를 절대 URL로 짝짓는다. 다른 링크(`<a download>`)의 다운로드는 첫 이벤트로 카드가 생긴다. 브라우저 접속(다른 PC)에는 `onDownload`가 없어 카드를 만들지 않는다.
- **테스트**: `node --test desktop/downloads.test.cjs`, `node --test desktop/downloads.browser.test.cjs`(`npm run build` 필요). 실제 셸 테스트는 `will-download`에서 `setSavePath`로 저장 대화 상자를 건너뛰고 `shell.showItemInFolder`를 가로챈다. 탐색기는 시작할 때 첫 터미널 선택과 로컬 호스트 상태 변화로 처음 경로로 돌아가므로, 테스트가 폴더가 유지될 때까지 다시 이동한다.

### 아이디어 발산·검증 토론 (2.0.78)

토론 목표 `ideate`가 새 방의 기본이다(`create()`의 `goal: "ideate"`, `maxRounds: 5`). `explore`·`decide`는 그대로이고 저장된 방은 저장된 목표를 쓴다.
- **단계**: `debateDivergentRounds(max)`(`src/shared/debate.ts`)가 아이디어 라운드 수다. max가 2 이하면 1, 아니면 `min(3, max - 1)`이다. `debateIdeaStage(max, round)`는 `invent`·`build`·`twist`·`widen`(아이디어 라운드가 2개일 때의 2라운드)·`verify`를 돌려준다. 화면 이름은 `debateIdeaStageLabel`이다.
- **역할**(`debate-roles.ts`): `ideating`, `seekingIdeas`(explore 또는 ideate), `divergent(d, round)`.
  - 참여자 카드는 `ideateRules`를 받는다.
  - 허점 찾기 카드는 아이디어 라운드에서 함께 아이디어를 내고 첫 검증 라운드부터 먼저 말한다고 적는다.
  - 사회자 카드의 원칙 3은 아이디어 라운드와 검증 라운드를 나눠 적는다.
- **진행**(`debates.ts`):
  - `open()`은 ideate면 `opening` 없이 `answer`로 시작한다.
  - `divergent` 라운드에서는 `reviewersIn`이 빈 배열이라 허점 찾기가 앞에 서지 않고, `questionTargets`도 빈 배열이며, 답의 입장을 읽지 않는다.
  - `generating(d)`(아이디어 라운드이면서 마지막 라운드가 아님) 동안 사회자의 `[진행: 정리]`와 사회자 없는 합의 정리는 무시하고 `continue`로 바꾼다. 사용자가 누른 **정리**(`summaryRequested`)는 따른다.
- **프롬프트**:
  - 1라운드는 `ideaLenses`의 각도를 참여자 순서대로 준다.
  - 2라운드부터의 아이디어 라운드는 `generateTask`(`ideaMoves`)다.
  - 사회자 노트는 `ideaNote`가 아이디어 풀, 선별(마지막 아이디어 라운드 뒤), 검증 보드를 고른다.
  - 정리는 `ideaSummaryHeadings`·`ideaSummaryRules`를 쓴다. 정리 담당에게는 한 문단으로, 사회자에게는 목록으로 준다.
  - 주제 다듬기·결과 이야기의 주제안 넷째 항목은 `lastHeading(d)`로, ideate에서는 "이미 나온 것"이다.
- **화면**: `DebateRoom.tsx`.
  - 구분선은 `debateIdeaStageLabel`을 쓰고, 그 밖의 설명은 붙이지 않는다(2.9.0).
  - `moderatorTask`는 마지막 아이디어 라운드 뒤에 "검증할 후보 고르는 중", 그 밖에는 "N라운드 정리 중"이다.
  - 진행 설정에는 파일 권한 설명 한 줄만 둔다. 목표별 설명과 처음 안내(`IdeateSteps`)는 2.9.0에서 뺐다.
- **참고**: 브레인라이팅과 디즈니 방식 비교(ICML 2026 워크숍), 멀티 에이전트 다양성 붕괴, Meincke 등의 다양성 프롬프트, Si 등의 LLM 아이디어 평가, AI co-scientist의 쌍 비교·진화. 효과는 Harbor에서 아직 재지 않았다.
- **테스트**: `debates.test.ts`에는 단계, 사회자 흐름, 사회자 없는 흐름 테스트가 있다. 기본 목표에 기대는 옛 테스트는 `goal: "explore"`로 고정했다. `debate-room.browser.test.ts`는 기본 목표와 선택지를 확인한 뒤 explore로 바꿔 진행한다.

### 오른쪽 패널의 서버 셸 (2.0.77)

AI 터미널 옆 Harbor 패널의 **셸** 보기는 같은 서버·폴더의 일반 셸이다.
- **서버**: `SideShells`(`src/server/side-shells.ts`)가 별도 `Terminals`를 갖는다. `directory` 없이 만들어 `DurableRegistry`·`historyRoot`가 없고 `configureBridge`를 부르지 않는다. 그래서 목록·상태·휴대폰·로컬 세션 기록에 나오지 않고 재시작 뒤 복원되지 않는다.
  - 부모(AI 터미널)마다 셸 하나. `opening`이 동시 요청을 합치고, 여는 중 부모가 닫히면 새 셸을 닫는다. `retain`을 `terminals`의 `change`마다 불러 없어졌거나 종료된 부모의 셸을 닫는다. `shutdown`은 `preserveRemote: false`.
  - 호스트 사본의 `cliApprovalMode`를 `native`로 둔다(전체 권한 설정은 일반 셸을 막는다). SSH는 `sshSessionMode: "direct"`.
  - 시작 폴더: 로컬은 `resumeCwd`, SSH는 `TerminalOptions.startIn`(`remoteStartFolder`: 절대 경로나 `~`, 제어 문자 없음, 4096자 이하). `remoteTerminalCommand`의 shell은 `~`가 아니면 `cd X 2>/dev/null || { 안내; cd; }; exec "${SHELL:-/bin/sh}" -l`이다(일반 SSH 셸에도 적용).
- **index.ts**: `ptyOf(id)`가 웹소켓 `bufferSnapshot`·`write`·`resize`·`setColors`를 그 id의 관리자로 보낸다. `authorityOf(id)`로 제어권은 부모 id로 확인한다. 셸 관리자의 `data`·`resize`·`exit`는 구독한 소켓에만 보낸다(notices·mobile·state 없음). 라우트는 `GET/POST/DELETE /api/terminals/:id/shell`이고, 다른 PC의 POST·DELETE는 `/api/terminals/:id` 가드가 부모의 lease를 요구한다.
- **화면**: `TerminalSideShell.tsx`·`terminal-side-shell.css`. `TerminalUsageBar`의 `view`(`status`|`shell`). 셸은 한 번 고른 뒤 `hidden`으로 계속 마운트해 화면·소켓을 유지한다. `TerminalPanelResize`에 `storageKey`·`defaultWidth`(셸: `harbor.usagePanelWidth.shell`, 460)를 넘기고 `key={view}`로 다시 읽는다.
  - 다른 PC에서 보내는 메시지의 `controlToken`은 부모의 lease(`desktopLease(parentId)`)다.
  - 키보드는 셸 보기를 직접 고를 때만 가져간다. 터미널 탭을 다시 골랐을 때는 가져가지 않는다.
  - 재연결 전에 `GET …/shell`로 같은 셸이 살아 있는지 확인하고, 없으면 "셸 연결이 끝났습니다"로 바꾼다.
- **알려진 점**: 패널 위 파일 드롭은 `TerminalPane`의 드롭 처리가 받아 AI 터미널 첨부가 된다.
- **테스트**: `side-shells.test.ts`, `side-shell-backend.test.ts`(`dist/server.mjs` 필요), `terminal-side-shell.browser.test.ts`.

### 로컬 세션 복구와 휴대폰 대화 보기 (2.0.52)

**로컬 세션 복구.** `LocalSessions`(`local-sessions.ts`)가 터미널 변경마다(400ms 지연) 열린 로컬 터미널을 데이터 폴더의 `local-terminals.json`에 기록한다. 항목은 id·hostId·제목·cwd·복구 program·대화 ID다. program은 Claude 대화가 있으면 `claude-resume`, Codex는 `resume`, agy는 `antigravity-cli`/`antigravity`이고, 그 밖에는 `shell`이다. 종료한 것, 공동 작업, 미사용 시작 터미널은 제외한다.
- `shutdown()`이 먼저 `stop()`을 불러 백엔드와 함께 끝나는 터미널이 목록에서 지워지지 않게 한다. 비정상 종료는 마지막 기록이 남는다. 사용자가 닫으면 다음 기록에서 빠진다.
- 백엔드 시작 시 `terminals.restore()` 다음, listen 전에 같은 id(`TerminalOptions.id`, 로컬 전용·서버 내부 전용)로 `create`한다. 그래서 창 탭(`window-tabs.json`)이 그대로 붙고 클라이언트는 시작 터미널을 따로 만들지 않는다.
- 로컬 `create`는 `resumeCwd`가 존재하는 절대 폴더면 그 폴더에서 PTY를 시작한다. 로컬 `antigravity-cli`는 `resumeThreadId`를 `--conversation`으로 넘긴다.
- 격리된 데이터·포트로 실제 백엔드를 정상 종료·강제 종료·사용자 닫기 순서로 재시작해 확인했다.

**휴대폰 대화 보기.** AI 대화가 연결된 세션(`agentKind`와 세션 ID가 있음)은 `MobileChatView`가 기본이다.
- 비내장 모드 `MobileConversation`이 저장 기록을 채팅으로 그리고, 작업 중에는 3초, 평소에는 10초마다 다시 읽는다. 보내기와 상태 변화 때는 바로 읽는다.
- 터미널 미러(xterm·`MobileTerminalRich`)는 숨긴 채 계속 받는다. 그 화면에서 `liveActivityLines`(입력칸·하단 줄 제외 최근 줄)와 `nativeChoiceDialog`로 작업 카드와 선택 안내 카드를 만든다.
- 보기 선택은 localStorage `harbor.mobile.view`에 두고, `?view=terminal|chat`로 지정할 수 있다. 기존 휴대폰 브라우저 테스트는 터미널 보기로 시작한다.
- 글자는 `clamp(15px, 3.9vw, 17.5px)`에 A−/A+ 차이(`--mobile-font-offset`)를 더한다.
- 검증: `mobile-chat.browser.test.ts`(390px 폭, 가로 넘침 없음, 회전, 작업·선택 카드)와 `mobile-live-activity.test.ts`.
- **스크롤 (2.0.53).** `.chat-scroll`은 `flex-direction: column-reverse`다(scrollTop 0이 맨 아래, 위로 갈수록 음수).
  - 맨 아래 따라가기와 이전 페이지 추가에 스크립트가 필요 없다. iOS Safari에는 scroll anchoring이 없고, 스크립트로 바꾼 scrollTop은 관성 스크롤과 충돌한다.
  - 위로 읽는 중에 아래가 자라면 `MobileChatView`의 ResizeObserver가 첫 보이는 메시지를 기준으로 되돌린다.
  - `MobileConversation`의 비내장 모드는 스크롤을 건드리지 않는다. 이전 페이지는 위에서 `max(180px, 화면 1.5배)` 안에 들면 읽는다. 새 페이지에 바뀐 것이 없으면 `mergeConversation`이 같은 배열을 돌려준다. 진행 표시는 첫 읽기와 이전 페이지에만 쓴다.
  - 세션별 마지막 상태는 모듈 메모리(최대 6개)에만 둔다.
  - 아래가 자랄 때의 보정은 `MobileConversation`의 `onRendered`(layout effect)와 작업 카드의 layout effect에서 같은 단계로 한다. ResizeObserver만 쓰면 WebKit이 밀린 프레임을 한 번 그린다(측정 484px → 1px).
  - 휴대폰 `Markdown`은 표를 `.table-scroll`로 감싼다. 표는 `width: max-content`이고 칸 내용(`.cell`)은 최대 16em에서 단어 사이로만 줄을 바꾼다. WebKit은 좁은 칸에서 keep-all이어도 "1,024개"의 쉼표 뒤에서 줄을 바꾸므로, 칸을 좁히지 않고 옆으로 민다.
  - iPhone 엔진 측정 도구는 `.cache/iphone-probe/`(공개 안 함)에 있다. Playwright WebKit과 iPhone 13 설정을 쓰며, 프레임마다 맨 아래까지 거리와 첫 보이는 메시지 위치를 기록한다.
- **보낸 말 (2.4.0).** CLI는 일하는 중에 받은 말을 읽을 때에야 기록에 적는다. 그때까지는 휴대폰이 스스로 보여 준다.
  - `sent-messages.ts`가 이 휴대폰에서 보낸 말을 기억한다. 기록에 같은 말이 나타나면 지운다(`stillWaiting`). 그림 경로는 기록에서 `[Image #1]`이 되므로 빼고 비교한다.
  - Claude는 기다리는 말을 `queue-operation` 줄에 남긴다. `claudeWaiting`(`claude-history-items.ts`)이 읽고, 최근 쪽을 읽을 때 `HistoryDetail.waiting`으로 준다. PC에서 보낸 말, 새로 연 화면, 다른 휴대폰에서도 보이는 까닭이다. AI가 쉰 지 12초가 지나면 감춘다. Claude를 닫아 잃은 말도 이 줄에 남기 때문이다.
  - 최근 쪽에 아는 말이 하나도 없으면 앞쪽을 세 쪽까지 더 읽어 잇는다(`JOIN_PAGES`). 그래도 없으면 새로 시작한다. 빈 최근 쪽은 화면을 비우지 않는다.
- **휴대폰 앱 버전 (2.0.53).** `src/shared/version.ts`의 `HARBOR_VERSION`(set-version이 갱신)을 휴대폰 번들과 `MobileState.version`에 함께 싣는다.
  - `sw.js`는 activate 때 이전 `harbor-mobile-shell-*` 캐시가 있었으면 열린 `/mobile/` 창을 `client.navigate()`로 다시 연다. 이 경로는 버전 검사가 없는 예전 화면에도 통한다.
  - 휴대폰은 버전이 다르면 초안이 비었을 때 `registration.update()`를 하고, 다른 버전의 셸 캐시를 지운 뒤 한 번 새로고침한다. 그 표시는 sessionStorage `harbor.mobile.reloadedFor`에 남긴다.
  - fixture는 `state.version`을 바꿔 다른 백엔드를 흉내 낸다. `stateFor`가 버전을 상태보다 먼저 넣기 때문이다.

### agy(Antigravity) SSH tmux 연결

`checkDurableSession`은 tmux pane의 전경 명령(`pane_current_command`, argv[0] 기준)이 `agy`이거나 이미 연결된 터미널일 때 `agyPresenceProbe`를 실행한다. 이 Python 검사는 pane PID의 같은 UID 자손만 확인하며, agy 프로세스가 `~/.gemini/antigravity-cli/presence/<UUID>.lock` 하나를 열고 있을 때만 그 UUID를 반환한다. 트리를 끝까지 확인하지 못하면 `unknown`(기존 연결 유지), agy가 없으면 `absent`(연결 해제)다. agy는 실행 중 스스로 업데이트하면서 실행 파일을 `agy.<ns>.old`로 바꾸므로, 프로세스는 `/proc/<pid>/exe` 이름(`agy`, `agy.<ns>.old`, ` (deleted)` 제거)과 exec 시점 이름인 `/proc/<pid>/comm`으로 함께 식별한다(2.0.42). 감시 주기는 15초다. `native-agy-probe.test.ts`는 Linux에서 합성 /proc 트리로 이 판정을 검사한다.

AgY 기본 보기의 하단 상태줄(`agyStatusFooter`)은 모드 앞의 안내 문구를 가리지 않는다(`esc to cancel`, `? for shortcuts`, `Press up to edit queued messages` 등). 상태줄을 놓치면 그 행과 커서가 머무는 빈 행이 입력 영역에 섞여, 출력이 스크롤될 때마다 입력칸 높이가 한 줄씩 바뀌고 문서가 흔들린다. 작업 중 보낸 프롬프트는 편집기 위에 `▸ … (alt+m to send immediately)` 줄로 대기하며, `agyQueuedStart`가 그 줄부터 입력 영역으로 보여 준다. `transcript_full.jsonl`은 완료된 단계만 한 줄씩 덧붙이며, 대기 프롬프트는 실제로 시작될 때 `USER_INPUT`으로 기록된다(2.0.44).

허용을 먼저 묻는 기본 모드에서는 하단 줄에 모드 표시가 없다(`esc to cancel      Gemini 4 Carbon · high`). `agyStatusFooter`는 이 형태도 받되, 넓은 간격 뒤 `모델 · 강도`이고 강도가 low·minimal·medium·high·xhigh·max일 때만 인정한다. `agyComposerStart`도 이 하단 줄로 편집기를 찾는다. agy가 명령 실행 허용 등을 물으면 편집기 자리를 `Command` 가로줄, `Requesting permission for:`, `Run this command?`, 번호 선택지, `↑/↓ Navigate · tab Amend · ctrl+g edit/expand command`로 바꾼다. 이전에는 `dialogControlRow`가 `ctrl+g edit/expand command`를 몰라 선택 창으로 인식하지 못했다. 그래서 편집기를 찾지 못한 기본 보기가 직전 화면(빈 편집기)을 유지해 질문을 가렸다. 이제 `revealInsetDialog`가 agy의 `nativeChoiceDialog`를 Codex 선택 창처럼 처리해, 기본 보기를 숨기고 원래 터미널로 답하게 한다. 편집기가 돌아오면 기본 보기로 복귀한다(2.0.48). 실제 agy 1.5.20 화면으로 검증했다. 녹화 중 선택지 목록은 끝에서 처음으로 돌아가니 취소는 Esc나 정확한 횟수로 고른다.

agy 자체 선택 창(`/model`의 모델 목록과 강도 막대 등)은 편집기를 바꾸지 않고 그 아래, 하단 상태줄 위에 열린다. 번호 선택지가 없고 마지막 줄은 `Keyboard: ↑/↓ Navigate  ←/→ Effort  enter Select  esc Go Back` 같은 키 안내다. agy의 메뉴 감지는 입력한 `/`로만 켜지는데(`requestedMenu`), `/model` 뒤 Enter가 이를 끄므로 선택 창이 떠도 기본 보기는 편집기를 유지해 창을 가렸다. 이제 `agyPickerPanel`이 마지막 비어 있지 않은 네 줄에서 `Keyboard:`로 시작하고 `↑/↓ Navigate`와 `esc Go Back`(또는 Back·Cancel·Close)이 있는 줄을 찾으면, `revealInsetDialog`가 허용 창과 같은 방식으로 원래 터미널을 보여 준다. 휴대폰 대화 보기의 선택 안내 카드도 같은 판정을 쓴다(2.0.54). 로컬 agy 1.5.21 화면으로 확인했고, 녹화 때는 선택 창을 Esc로만 닫았다.

### 터미널 원문 보기와 rows-v2 예약

`harbor-rich` 모드는 Claude 답변 행을 `~HBR:<id>:<row>~` 표식으로 예약하며 PTY에 답변 원문을 그리지 않는다. 원문 보기(`TerminalRich`의 `raw`)는 조판 층을 숨기지 않고 각 구간에 답변 원문을 터미널 글꼴·셀 높이로 그린다(`.terminal-rich-terminal-source`). 레이아웃 재요청이나 CLI 재그리기는 일으키지 않는다. 복사는 `richSelectedText`가 원문을 읽고, 드래그 없는 클릭은 터미널에 포커스를 돌려준다. Codex 카드와 그림 대체 표시는 원문 보기에서 숨긴다. `terminal-rich-raw.browser.test.ts`가 표식 행 덮기·행 높이·복사·포커스·보기 전환 시 재할당 없음을 검사한다.

기본 보기의 리더가 CLI 메뉴를 위해 물러나면(`data-native-menu`) 실제 터미널이 다시 보인다. `TerminalReader`(`TerminalReader.tsx`)는 이때 `TerminalRich`의 `covered`를 풀어, 조판 층이 표식 행 위에서 다시 그려지고 CLI 재그리기를 따라가게 한다(2.0.56). 이전에는 CSS가 조판 층을 숨겨 예약 표식이 그대로 드러났다. 메뉴 중에는 `nativeMenu`로 Codex 카드와 그림 대체 표시만 숨긴다. 메뉴 판정(`nativeMenuVisible`)은 첫 낱말에 `/`가 더 있는 입력(붙여 넣은 절대 경로)을 슬래시 명령으로 보지 않는다. `terminal-reader-menu.browser.test.ts`가 이 동작을 검사한다.

### 슬라이드 보기와 탭 이름 (2.0.57)

**PowerPoint 보기.** `files.preview`가 `.pptx/.ppsx/.potx/.pptm`에 `kind: "slides"`를 돌려주고, `ResourcePreview`가 지연 로드한 `SlidesPreview`가 다운로드 경로(`fileUrl(..., "download")`)로 파일 전체를 받아 그린다. 외부 라이브러리는 쓰지 않는다(`pptx-preview` 추가는 검토 뒤 보류했다).
- `src/client/pptx/zip.ts`: 중앙 디렉터리만 믿는 읽기 전용 ZIP 리더다. 압축은 `DecompressionStream("deflate-raw")`로 풀고, 선언 크기+1KB를 넘으면 중단해 압축 폭탄을 막는다. ZIP64는 거절한다.
- `src/client/pptx/render.ts`: `openDeck(bytes)` → `Deck{width,height,slides,render(i),dispose}`. 슬라이드→레이아웃→마스터→테마 관계를 따라 clrMap·테마 색(lumMod/lumOff/tint/shade/alpha)·테마 글꼴(`+mj-lt` 등)·자리 표시자 위치와 txStyles를 이어받는다. 도형은 SVG(프리셋 일부와 custGeom), 그림은 blob: URL, 표는 HTML table로 그린다. 차트·SmartArt·OLE는 자리 표시만 한다.
- 보안: 문서 글자는 모두 `textContent`로 넣고, 스타일 값은 계산한 숫자나 따옴표를 걸러 낸 글꼴 이름만 쓴다. External 관계(연결 그림)는 불러오지 않는다. SVG 그림도 `<img>`/SVG `image`로만 쓰여 스크립트가 실행되지 않는다. 데스크톱·휴대폰 CSP의 `img-src blob:`에 맞는다.
- `SlidesPreview`는 슬라이드가 보일 즈음(IntersectionObserver, 800px 여유) 그린다. 150MB 초과 파일은 받지 않는다.
- `slides-preview.browser.test.ts`가 `pptx/test-deck.ts`로 만든 합성 문서(마스터·레이아웃 상속, 표, 그룹, 차트 자리, HTML처럼 보이는 글자, 숨긴 슬라이드)로 터미널 Ctrl+클릭부터 그리기까지 검사한다.

**공백 있는 문서 경로.** `plainFileMatches(text)`(`shared/links.ts`)가 터미널 링크(`terminalLinks.ts`)와 기본 보기 클릭(`terminal-native-flow.ts`)의 경로 찾기를 맡는다. 절대 경로의 마지막 이름에만 공백을 허용하고, 문서 확장자(pptx 계열·pdf·docx·xlsx)로 끝날 때만 이어 붙인다. 앞이 공백·따옴표·괄호일 때만 시작하고 URL 안은 제외한다. 기존 `plainFilePattern` 일치는 이와 겹치면 버린다.

**탭 이름.** `TerminalTitleEditor`(`TerminalWorkspace.tsx`)가 탭(더블클릭·F2)과 분할 창 머리글(더블클릭)에서 기존 `/api/terminals/:id/rename`을 부른다. 서버의 새 이름이 목록에 올 때까지(최대 3초) 입력칸을 읽기 전용으로 남겨 옛 이름이 깜박이지 않게 한다. 편집 중에는 탭 끌기를 끄고 키 입력이 터미널로 가지 않게 막는다. `terminal-tab-rename.browser.test.ts`가 검사한다.
- (2.0.58) 탭 클릭은 App의 `activateTerminalInput`이 다음 프레임에 xterm 입력으로 포커스를 옮긴다. 그래서 탭 버튼은 `event.detail > 1`(더블클릭의 두 번째 클릭)이면 `onFocus`를 부르지 않는다. 이름 칸은 칸 밖 `pointerdown`(문서 capture)·Tab·Enter일 때만 저장한다. 그 밖의 blur는 `setTimeout(0)` 뒤 활성 요소가 칸이 아니면 포커스를 되찾는다(창 전환은 칸이 활성 요소로 남는다). rAF는 숨긴 창에서 돌지 않으므로 쓰지 않는다.
- 숨긴 Electron 창(`show:false`)에서는 rAF가 돌지 않아 포커스 경쟁이 재현되지 않는다. 테스트 fixture는 `onFocus`에서 App처럼 rAF로 xterm 입력에 포커스를 주고 `backgroundThrottling:false`를 쓴다. 실제 확인은 화면 밖에 띄운 창(`showInactive`)에서 했다.

### 여러 AI 토론방 (2.0.55)

토론은 PTY와 무관한 일회성 CLI 실행으로 진행한다. 공용 실행은 `side-question.ts`의 `cliTextReply(host, password, {provider, cwd}, {model, effort}, prompt, signal, access)`다(옆 대화도 같은 함수를 쓴다). `access`(`CliAccess`)는 `none`·`read`·`edit`·`full`이다(2.0.60).
- **Claude**: `claude --print --output-format stream-json --verbose --strict-mcp-config --no-session-persistence`에 권한 인자를 더한다. none은 `--tools ""`, read는 `--tools "Read,Grep,Glob"`, edit는 `--tools "Read,Grep,Glob,Edit,Write" --permission-mode acceptEdits`, full은 `--permission-mode bypassPermissions`(기본 도구 전부)다. root로 실행하는 원격 서버에서는 Claude가 bypassPermissions를 거부할 수 있고, 그 오류가 그대로 표시된다. effort는 `--effort`로 넘긴다.
- **Codex**: `codex exec --json --ephemeral --sandbox <모드> -c approval_policy="never"`이다. none·read는 `read-only`, edit는 `workspace-write`(명령은 돌지만 쓰기는 폴더 안으로 제한), full은 `danger-full-access`다. effort는 `-c model_reasoning_effort=...`로 넘기며, 모델마다 목록이 달라(max·ultra) 형식만 검사한다.
- **agy**: `side-antigravity.ts`의 `withAcp`가 빈 임시 폴더와 도구 없는 agent 정의로 `agy acp --stdio`를 연다. `readAcpAnswer`가 모델을 정한 뒤 `session/set_config_option`으로 `thought_level`을 그 세션에만 적용하고, 적용된 값을 확인한다. 거부(-32602)나 생각 수준이 없는 모델은 분명한 오류로 끝낸다. settings 파일은 건드리지 않는다. edit·full은 임시 폴더 대신 토론 폴더에서 `agy acp --stdio --dangerously-skip-permissions`(edit는 `--sandbox` 추가)로 agy 자체 도구를 쓰고, 남은 `session/request_permission`은 `permissionGrant`로 allow_once를 고른다. agy는 사용 한도가 차면 "⚠ Individual quota reached…"를 답으로 보내므로 `antigravityLimit`가 실패로 바꾼다. 모델 목록은 `antigravityCatalog`가 `session/new`의 `configOptions`와 `models.availableModels`(`<모델>-<수준>`)로 모델별 effort를 만든다.

진행은 `src/server/debates.ts`의 `Debates`가 맡고, 데이터 폴더의 `debates.json`에 원자적으로 저장한다(최대 60개, 토론마다 메시지 600개).
- **라운드 순서**: 1라운드는 다른 참여자의 1라운드 답을 프롬프트에서 빼고 동시에 실행한다. 이후는 차례(질문받은 참여자 먼저) 또는 동시 실행이다. 이미 답한 참여자는 건너뛰므로, 멈춘 뒤 이어가기는 남은 참여자부터 한다.
- **2라운드부터 참여 (2.0.63)**: 참여자의 `afterOpening`이 true면 1라운드를 쉰다. 값이 없으면 `debateCriticStance`(역할에 허점·반박·비판·반대 입장 등)를 따른다. `debateOpeningSpeakers`가 1라운드 발언자를 정하며, 라운드가 1개거나 남는 사람이 없으면 모두가 답한다. `round`가 1라운드에 이 목록만 부르고, `debatePrompt`는 명단에 "joins from round 2"를 붙인다. 그 주제에서 첫 답인 2라운드 이상 차례에는 첫 답을 읽고 역할대로 답하라는 문장을 더한다.
- **입력칸 높이 (2.0.63)**: `ComposerGrip`(role=separator)을 위로 끌면 textarea 높이가 커진다. 최대는 `.debate-main` 높이의 66%이고 `harbor.debateComposerHeight`에 저장한다. 두 번 누르거나 Home을 누르면 기본 76px로, ↑↓는 20px(Shift 80px)씩 바뀐다.
- **Claude의 여러 result (2.0.64)**: Claude가 백그라운드 작업을 남긴 채 답하면, print 모드는 첫 `result`(답) 뒤에 작업이 끝날 때 `system task_notification`과 새 `init`으로 한 차례를 더 돌고 두 번째 `result`("작업이 끝났습니다" 같은 한 줄)를 낸다. `CliStream`은 성공한 result를 순서대로 모두 두고 `answer(prefer)`가 고른다. prefer가 받아들이는 마지막 것을 먼저 쓰고(토론은 `[입장: …]` 줄이 있는 답), 없으면 첫 result를 쓴다. 다만 뒤의 것이 두 배 이상 길면 그쪽을 쓴다. 모든 권한의 토론 규칙은 명령을 포그라운드로 실행하고 답할 때 백그라운드 작업·모니터를 남기지 말라고 한다.
- **질문할 수 있는 상대 (2.0.65)**: `questionTargets(d, p, at)`가 지금 질문에 답할 수 있는 참여자를 정한다. 1라운드에는 아무도 없고, 중간 라운드에는 모두다. 마지막 라운드(`round >= maxRounds`)에는 차례로 발언할 때 이 라운드에 아직 답하지 않은 참여자뿐이고, 동시에 발언하면 아무도 없다. `debatePrompt`는 이것으로 질문 규칙과 `[입장: 질문]` 선택지를 바꾸고, 1라운드에는 질문·입장 줄을 넣지 않게 한다. `turn`은 `to`를 이 목록으로 거르고, 1라운드에는 position을 두지 않는다. 마지막 라운드에서 거른 뒤 질문 상대가 없는 "질문"은 "이견"으로 둔다.
- **토론 태도 (2.0.66)**: 2라운드부터의 규칙은 공동 문제 해결을 요구한다. 지적은 맞는지 먼저 밝히고, 맞으면 받아들여 제안을 고치고, 틀리면 근거로 한 번만 반박한다. 지적에는 대안이나 판가름할 근거를 붙인다. 새 근거 없이 반복되는 이견은 한 문장으로 남기고 넘어간다. 모든 답은 "현재 제안:" 한 줄로 끝나고(1라운드는 답 끝, 이후는 입장 줄 바로 앞), 정리 프롬프트는 각자의 마지막 "현재 제안"을 바탕으로 결론을 쓴다. `debateCriticStance`인 역할에는 허점마다 고칠 방법을 쓰고 해결된 허점은 다시 꺼내지 말라고 더한다.
- **사회자 (2.0.67)**: `Debate.moderator`(`id·provider·model·effort`)는 참여자 목록 밖에 두고, 상태는 `participantStatus[moderator.id]`에 참여자와 함께 둔다(`turn`·job 재개·건너뛰기를 그대로 쓴다). 이름은 `DEBATE_MODERATOR_NAME`("사회자")이고, 사회자·서기는 `debateReservedNames`라 참여자 이름으로 못 쓴다. 클라이언트 `createDebate`가 새 방에 Claude 사회자를 넣고, API 기본값은 사회자 없음이다.
  - **단계**: `phase`는 `opening`·`answer`·`moderate`·`summary`다(2.0.69에 주제 다듬기의 `framing`). 사회자가 있으면 `post`가 새 주제를 `opening`으로 연다. 사회자의 시작 발언은 kind `moderator`, round 0 메시지다. 라운드가 끝나고 마지막 라운드가 아니면 `moderate`로 가서 round r의 `moderator` 메시지를 쓴다. 마지막 라운드 뒤에는 바로 `summary`로 간다. step 진행은 사회자 노트 뒤에 멈춘다. `spoke`가 이미 쓴 노트를 확인해 재개할 때 다시 묻지 않는다.
  - **판단**: 노트 끝 `[진행: 계속|정리]`는 `debateDecision`이 떼어 `decision`에 둔다. 정리면 summary로, 계속이면 다음 라운드로 간다. 판단이 없으면(실패·건너뜀·줄 누락) 사회자 없을 때처럼 `settled`로 정한다. 계속일 때 노트의 `@이름:` 줄이 `to`가 되고, `round`가 다음 라운드에서 사회자 과제 대상, 참여자 질문 대상 순으로 먼저 부른다.
  - **정리**: `summary`는 사회자를 먼저 부르고, 실패(state failed)하면 notice를 남기고 `summarizerId` 참여자가 정리한다. 사회자의 접근은 `moderatorAccess`로 files가 none이면 none, 아니면 read다.
  - **프롬프트**: `moderatorPrompt(d, at)`가 시작·노트·정리 과제를 만든다. `discussionRows`는 답의 입장을 `position`(합의·이견·질문)으로 넣어 사회자와 참여자가 읽는다. `debatePrompt`는 사회자 노트에서 과제를 받은 참여자에게 "First do the task the moderator gave you"를 더한다.
- **주제 다듬기 (2.0.69)**: status·phase `framing`이다. `frame(id, text)`는 사회자가 있고 running·paused가 아닐 때 `stage: "framing"`, topic `d.topic + 1`, round 0인 user 메시지를 넣고 driver를 띄운다. 사회자가 답하는 중이면 409다. `drive`는 framing이면 사회자의 framing 차례 하나만 돈다. 차례 프롬프트는 `framingPrompt(d)`(명단·목표·권한, 지난 framing 대화 JSON, 질문 최대 3개와 `[주제안]…[/주제안]` 지시)다.
  - **결과 이야기 (2.0.75)**: 첫 주제가 열린 뒤(`d.topic >= 1`)의 framing은 다음 주제를 다듬는 일이 아니라 끝난 토론의 결과를 이야기하는 일이다. 저장 형식은 같다(`stage: "framing"`, topic `d.topic + 1`). `framingPrompt`는 이때 `resultsPrompt`를 돌려준다. `discussionFor`로 질문 원문·참여자 답·노트·정리를 모두 주고, 이야기 대화 JSON을 더한다. 근거를 대며 답하고, 사용자가 더 토론하길 원하거나 새 주제를 꺼낼 때만 `[주제안]`을 쓰게 한다. 그래서 `brief` 없는 사회자 답이 정상이다. `next`는 framing이어도 `d.topic`이 있으면(사회자가 답하는 중이 아닐 때) `endFraming` 뒤 done으로 돌려 한 라운드를 더 연다. 화면은 `m.topic > 1`인 framing을 "결과 이야기"로 표시하고, framing 메시지는 다음 주제 구분선을 만들지 않는다(구분선은 그 주제의 질문에서 나온다). `debateStatusText`가 목록·제목 칩을, `DebateTable`의 `centre`가 테이블 가운데를 바꾼다.
  - 답은 `debateBrief`가 `[주제안]` 블록을 떼어 `brief`에 둔다. framing 메시지(`stage`)는 `discussionFor`·`scribePrompt`·라운드 질문 목록·`spoke`·사회자 판단 찾기에서 모두 빠진다. framing 사회자 답도 round 0이라, `spoke`가 이를 시작 발언으로 보면 시작 발언을 건너뛰었다(테스트로 막음).
  - `begin(id, brief)`(`POST /api/debates/:id/begin`)은 주제안, `DEBATE_BRIEF_ORIGINAL`, 사용자 framing 메시지들(가로줄로 구분)을 이어 60,000자까지 `framed: true` 질문으로 연다. `post`는 framing 중이면 `endFraming`으로 사회자를 멈추고 그 글로 바로 연다. `stop`은 framing 중이면 사회자 답만 멈추고 framing 상태를 둔다. `next`·`summarize`는 framing에서 409다. 재시작 때 job이 남은 framing 사회자는 이어 받는다.
  - 클라이언트는 사회자가 있고 진행 중이 아니면 Enter를 `/frame`, **바로 토론 시작**을 `/messages`로 보낸다. 마지막 framing 메시지가 user면 1초 간격으로 읽는다.
- **목표 (2.0.69)**: `settings.goal`은 `explore`·`decide`이고 새 방은 explore다. 값이 없는 예전 방은 decide로 동작한다(`exploring(d)`). explore는 참여자 카드의 "How to explore" 규칙(이름표, 아이디어별 형식, 결합·좁히기, 반론에는 고칠 방법이나 확인), 시작 발언의 `@이름: 방향`(`to`를 1라운드 발언자로 거름), 1라운드 "Propose 2 or 3 distinct candidate ideas", 노트의 아이디어 보드 표, 순위형 정리 제목을 쓴다. full 권한에는 짧은 확인을 먼저 하라는 문장과 GPU를 쓰면 서버·번호를 밝히라는 문장을 더한다.
- **질문 전문 (2.0.69)**: `discussionFor`는 그 주제의 user 질문을 맨 앞에 `<<<…>>>`로 한 번만 넣고(최대 `USER_PROMPT_CHARACTERS` 60,000자), 나머지 대화 JSON에서는 뺀다. `discussionRows`는 user 메시지를 60,000자 아래로 자르지 않는다. 2.0.68까지는 모든 메시지를 `MESSAGE_PROMPT_CHARACTERS`(당시 6,000)로 잘라 긴 질문의 뒷부분이 빠졌다.
- **비판자 먼저 (2.0.69)**: `criticsOf(d)`는 차례로 발언할 때의 `debateCriticStance` 참여자다. `round`가 2라운드부터 이들을 맨 앞에 부르고, 그 뒤에 사회자 과제·질문 대상·나머지 순이다. 라운드 중 질문으로 순서를 바꿀 때도 앞의 비판자 뒤에 넣는다. 비판자 프롬프트는 "You speak first in this round…", 나머지는 "X reviewed the ideas first in this round; deal with its points on yours"를 받는다.
- **GPU 표시 (2.0.69)**: `src/server/gpu-usage.ts`. `CliProgress.command`(메모리에만, 저장 안 함)로 차례가 실행한 명령을 받는다. Claude는 Bash/PowerShell tool_use, Codex는 `command_execution` 시작(없으면 완료) 때 한 번이다.
  - `sshTargets`가 ssh 대상(user·host·port, `ssh://`, 값 있는 옵션 건너뜀, rsync `-e "ssh …"`처럼 따옴표가 닫히면 중단)을 읽고, `hostsInCommand`가 Harbor SSH 서버의 주소·이름(대소문자 무시), 주어지면 port·user와 맞춘다.
  - `Debates`의 `gpu` 의존성(`hosts(command)`, `probe(hostId)`, `interval`)으로 answer 차례를 따라간다. 토론 서버는 처음부터, ssh로 닿은 서버는 그때부터 본다. 15초 타이머(`unref`)와 ssh 접촉 뒤 5초 안의 한 번 확인이 있다.
  - `index.ts`는 SSH 서버에만 `files.researchCommand`로 `python3 -c` 탐침(`gpuProbeScript`, ASCII 전용)을 돌린다. 결과는 8초 캐시다. 탐침은 `nvidia-smi --query-compute-apps`와 `/proc`에서 내 uid의 프로세스와 시작 시각(btime + stat[19]/CLK_TCK)을 내고, 프로그램은 파일 이름만 낸다.
  - `attributeGpu`는 서버 시계 차이를 `probe.now`로 보정한다. 차례 시작 3초 전 이후에 시작한 프로세스만 후보로 두고, 그 서버에 마지막으로 닿은 시각이 프로세스 시작 + 5초 이전인 차례 중 가장 최근 차례에 붙인다. live는 `status.gpu`, 차례에 쓴 GPU별 최대 메모리는 `message.gpu`다.
- **화면 (2.0.69)**: `DebateTable.tsx`는 SVG 테이블이다. 사회자는 위, 참여자는 타원 둘레에 앉고, 가운데에 단계·라운드 점을 둔다.
  - 화살표는 사회자 `to`(round r 노트는 r+1 라운드 과제)와 답의 `to`다. **이번 라운드**·**주제 전체**를 고른다. 받는 쪽이 그 뒤에 답하지 않았으면 pending(점 흐름·배지)이고, 처음 본 뒤 2.5초 안의 메시지는 그려지는 애니메이션이다.
  - `data-motion`과 reduced-motion이면 멈춘다. 760px 이하나 640px 이하 창에서는 숨기고, 높이 760px 이상이면 패널 위에 sticky로 둔다.
  - 대화는 `data-side`로 배치한다. 참여자는 left, 비판자는 right, user·사회자·정리는 center이고, framing 대화는 user right·사회자 left다. 참여자 카드는 `CrewCharacter miniature` 가로 배치다.
- **역할 카드 (2.0.67)**: `src/server/debate-roles.ts`의 `debaterRole(d, p)`·`moderatorRole(d)`가 토론 내내 같은 규칙(정체성, 사회자 유무, 역할, 토론 원칙, 형식, 도구 권한)을 만든다. `DebateRunInput.system`으로 넘기고 `cliTextReply`의 `settings.instructions`가 받는다.
  - 전달 방식은 `cardDelivery(provider, hostKind, instructions, prompt)`가 정한다. 로컬 Claude는 `--append-system-prompt`, Codex는 `-c developer_instructions=<JSON 문자열>`(한 줄이라 SSH에서도 쓴다. TOML 기본 문자열로 읽히고 사용자의 같은 설정을 그 차례에만 덮는다), agy는 메시지 앞에 붙인다. 제어 문자는 지운다.
  - SSH의 Claude도 메시지 앞에 붙인다(2.0.68). 원격 명령 줄은 `remoteCodexCommand`가 로그인 셸용으로 한 번 더 감싸고 `shellQuote`가 줄바꿈을 거부하므로, 여러 줄 카드를 인자로 넘기면 "경로에 줄바꿈을 사용할 수 없습니다"로 바로 실패했다. 메시지는 작업 폴더의 prompt 파일이나 stdin으로 가므로 줄바꿈이 안전하다.
  - 차례 메시지(`debatePrompt`)에는 라운드 규칙(1라운드 독립, 질문 대상, 현재 제안 줄, 입장 줄), 대화 JSON, 과제만 남는다. 2.0.66의 태도 규칙과 권한 문장은 카드로 옮겼다.
  - 참고한 연구: Multi-Agents-Debate(EMNLP 2024, 토론을 관리·종료하는 진행자), ChatEval(라운드 요약을 참여자에게 돌려줌), ChatArena ModeratedConversation(진행자가 상태와 종료를 정함), Stay Focused: Problem Drift(EACL 2026 Findings, 이탈을 되돌리는 피드백), 토론의 아첨·동조 연구(다수에 따라 정답을 버림 → 근거로만 입장 변경, 성급한 합의 경계).
  - `index.ts`의 `prefer`는 `[입장]` 줄이나 `[진행]` 줄이 있는 Claude result를 답으로 고른다.
- **답의 형식**: 답 끝의 `[입장: 합의|이견|질문]`은 `debatePosition`이 떼어 낸다. `@이름:` 줄은 `debateAddressees`가 읽는다(`src/shared/debate.ts`). 2라운드부터 모두 합의하면 정리 단계로 간다.
- **실패와 재시작**: 실패는 그 참여자만 표시한다. 재시작하면 running은 stopped가 된다.
- **참여자 권한 (2.0.60)**: `settings.files`가 `full`·`read`·`none`이고 새 토론은 `full`이다. 역할 카드의 도구 줄(2.0.67부터 `debaterRole`)이 권한에 맞춰 바뀐다. full은 같은 폴더의 다른 참여자 변경을 되돌리지 말고 바꾼 파일·실행한 명령을 밝히라고 한다. `DebateRunInput`은 `{hostId, cwd, agent, access, system, prompt, job}`다(2.0.67에 system).
- **서기 (2.0.60)**: `Debate.scribe`(`provider·model·effort·file`)와 `scribeStatus`(`recorded` = 기록에 들어간 메시지 수)를 저장한다.
  - **기록 시점**: `drive`가 라운드를 마칠 때와 토론이 done이 될 때 `scribe(d)`를 부르고 기다리지 않는다. 실행 중이면 `again`만 세워 끝난 뒤 한 번 더 돈다. 토론 멈춤은 서기를 멈추지 않으며, 토론방 삭제와 서기 빼기는 멈춘다.
  - **실행**: `scribePrompt`는 `recorded` 이후의 새 메시지(notice 제외)와 기록 파일 전체 경로를 주고, 파일을 읽어 제자리에서 고치게 한다. access는 `edit`다. 파일이 비어 있으면 첫 기록 때 `debateRecordFile(title)`(`debates/YYYY-MM-DD-제목.md`)로 정한다. 사용자가 고른 경로는 `debateRecordFileValid`(폴더 안 상대 경로, `..` 없음, .md)로 검사한다.
  - **결과**: 성공은 `recorded`·`recordedAt`·마지막 줄 `note`만 남기고 대화에는 아무것도 넣지 않는다. 실패는 "서기가 기록하지 못했습니다" notice다. `skipScribe`는 이번 기록과 대기 중인 한 번을 멈추고, 다음 라운드나 `record`(지금 기록)가 빠진 내용까지 기록한다. 재시작하면 working은 idle이 된다.
- **시간 제한 없음과 진행 표시 (2.0.59)**: 차례에 시간 제한이 없다(예전 6분 `AbortSignal.timeout`은 최대 effort 답을 버렸다).
  - **끝나는 경우**: CLI 종료, CLI가 알린 치명적 오류, SSH keepalive 끊김(15초×3), 사용자의 건너뛰기다.
  - **진행 읽기**: `cliTextReply`의 마지막 인자 `progress`를 주면 출력을 줄 단위로 `src/server/cli-progress.ts`의 `CliStream`이 읽어 `{activity, warning}`을 넘긴다. 최종 답만 남기므로 출력 크기 제한이 없고, 한 줄만 16MB로 제한한다.
  - **Claude**: `--output-format stream-json --verbose`이고, progress가 있으면 `--include-partial-messages`를 더해 생각하는 동안에도 출력이 이어진다. 옆 대화도 같은 stream-json을 쓴다.
  - **Codex**: `turn.failed`는 즉시 실패시키고 프로세스를 끝낸다. 최상위 `error`는 재연결 알림에도 쓰이므로 경고로만 보이고, `turn.completed`와 답이 있으면 성공이다.
  - **agy**: `acpProgress`가 ACP `session/update`를 읽는다.
  - **오류 메시지**: stderr는 끝 4000자를 `outputTail`로 남긴다. 비정상 종료 때는 CLI가 알린 이유나 stderr 마지막 두 줄을 종료 코드와 함께 보여 준다.
  - **저장하지 않는 상태**: `Debates.turn`은 progress를 `participantStatus`의 `activityAt`·`activity`·`warning`에 메모리로만 적고 저장하지 않는다(방은 1초마다 다시 읽는다). 차례가 끝나면 지운다.
  - **건너뛰기**: 차례마다 `AbortController`를 두고 `skip(id, participantId)`로 그 차례만 취소한다. 실패가 아닌 notice로 남는다.
  - **화면**: 카드에 현재 동작과 "경고: …"를 보여 준다. 새 출력이 60초 넘게 없으면 조용한 시간을 알리고, ⏩ 버튼으로 건너뛴다.
- **Harbor와 따로 실행 (2.0.61)**: `cliTextReply`의 마지막 인자 `job: {id, root}`를 주면 Claude·Codex를 `src/server/cli-jobs.ts`의 작업으로 실행한다. 같은 id로 다시 부르면 실행 중이거나 끝난 작업을 이어서 읽는다(`attached`).
  - **이 PC**: `localJob`이 `<데이터>/debate-turns/<id>/`에 prompt.txt·job.json(명령·인자·폴더만, 환경 변수는 넣지 않음)·runner.mjs를 쓰고, `process.execPath`로 runner를 `detached`로 띄운다. runner는 CLI를 파이프로 실행해(Windows에서 숨긴 콘솔) out.jsonl·err.log에 덧붙이고, 끝나면 exit 파일을 마지막에 쓴다. 5초마다 alive를 갱신하며, exit 없이 30초 넘게 갱신이 없으면 끝난 것으로 본다. 중지는 Windows `taskkill /T /F`, 그 밖은 프로세스 그룹 SIGTERM이다.
  - **SSH**: `remoteJob`이 `/tmp/harbor-turn-<id>/`에 prompt·run.sh를 쓰고 `setsid sh run.sh`(없으면 nohup)로 띄운다. `remoteFollowScript`가 오프셋부터 새 출력을 보내고 끝나면 stderr에 `HARBOR-EXIT:<code>` 또는 `HARBOR-GONE`과 err 끝부분을 보낸다. 연결이 끊기면 다시 연결해 받은 바이트 수부터 읽는다.
  - **토론**: `turn`과 서기의 `writeRecord`는 실행마다 `status.job`(UUID)을 저장하고 끝나면 지운다. 시작할 때 running 토론에 job을 가진 working 참여자가 있으면 멈추지 않고 `start`로 이어서 같은 job을 읽으며, 시작 시각을 유지한다. 서기도 같다. agy는 ACP라 job을 쓰지 않아 처음부터 다시 답한다.
  - **종료**: 서버 `shutdown`은 토론을 취소하지 않는다. 작업을 끝내는 것은 `signal` 취소(멈춤·건너뛰기·삭제)뿐이며, 성공·실패 뒤에는 작업 폴더를 지운다.
- **API**: `/api/debates`(목록·생성), `/api/debates/:id`(GET·PATCH·DELETE, PATCH의 `scribe`는 객체 또는 null), `/messages`·`/next`·`/summary`·`/stop`, `/api/debates/:id/participants/:participant/skip`, `/api/debates/:id/scribe`(지금 기록)·`/scribe/skip`, `/api/hosts/:id/debate-models?provider=`(10분 캐시)가 있다.
- **화면**: `src/client/DebateRoom.tsx`·`debate-room.css`가 그린다. 오른쪽 참여자 카드는 `CrewCharacter`를 쓴다. 휴대폰 화면에는 넣지 않는다.
  - **터미널 옆 탭 (2.0.62)**: App이 창마다 `harbor.roomTabs[.<workspace>]`에 열린 팀과 토론(`team:<id>`, `debate:<id>`, 종류마다 최대 8개, `src/client/room-tabs.ts`)을 두고 `TerminalWorkspace`에 `rooms`·`roomFocus`·`renderRoom`으로 넘긴다. 2.5.0까지 쓰던 `harbor.debateTabs`는 처음 한 번 옮겨 온다. 분할 트리의 잎도 같은 이름이라서 `terminal-tree.ts`는 그대로 쓰고 `reconcileTree`의 available에 토론 잎을 더한다. 잎이 available에서 빠지면 트리에서 지워지므로 IDE 단일 터미널 보기에서도 토론 잎은 available에 남긴다(탭·창만 숨김).
  - 팀이나 토론에 포커스가 있으면 `focusId`가 그 이름이고 App의 `activeId`(터미널)는 그대로다. 터미널을 고르면 `focus`가 `roomFocus`를 비운다.
  - 탭 끌기는 `application/x-harbor-room-pane`만 쓰고 `data-terminal-tab`을 달지 않아 데스크톱 탭 분리 IPC를 타지 않는다. 카드는 `.terminal-card.debate-card`이며 `container-type: inline-size`라 창 너비에 맞춰 `@container`로 참여자 열을 줄이거나 아래로 내린다. 아래로 내릴 때 행은 `fit-content(40%)`로 제한한다(그리드 행을 잴 때는 % max-height가 걸리지 않는다).
  - 목록 요약은 `useDebateSummaries`가 4초마다 읽고, 다른 곳에서 지운 토론의 탭은 닫는다(방금 연 탭은 15초 유예). IDE 보기와 터미널이 하나인 창에는 탭이 없어서 page `teams`에서 연다.
  - **다시 그리기 비용 (2.0.73)**: `renderRoom`의 `DebateRoom`은 숨어 있어도 App이 다시 그릴 때마다(AI 작업 중 초당 약 5번) 함께 그려진다. 그래서 받은 토론은 `keepDebate`(`debate-keep.ts`)로 같은 메시지·참여자·사회자 객체를 유지하고, `Transcript`는 memo이며 `byId`·`onBegin`이 안정적이다. 메시지는 바뀐 것만 다시 그린다. 2.0.72에서는 숨은 토론방 하나가 메시지 55개를 초당 약 5번 다시 파싱해 화면 스레드가 70~100% 바빴고 한글 입력이 사라졌다. `debate-render.browser.test.ts`가 react-markdown 호출 수를 센다. 모든 화면의 `Markdown`(`RichMarkdown.tsx`)도 글·`hostId`·`cwd`·미리보기 함수·앵커 처리 여부가 같으면 만든 문서를 `useMemo`로 그대로 쓴다. `onFileLink`·`onAnchor`는 클릭할 때 ref로 읽으므로 호출하는 쪽이 매번 새 함수·새 `location` 객체를 넘겨도 다시 파싱하지 않는다.
- **테스트**: `debates.test.ts`, `side-antigravity.test.ts`, `cli-progress.test.ts`(가짜 Codex 스크립트로 빠른 실패·프로세스 종료·나뉜 UTF-8), `debate-room.browser.test.ts`·`debate-turn-progress.browser.test.ts`·`debate-scribe.browser.test.ts`(실제 `Debates`와 가짜 CLI), `debate-pane.browser.test.ts`(탭·분할 끌어 놓기·좁은 창·새로 고침 뒤 배치·탭 닫기), `cli-jobs.test.ts`(시작한 프로세스가 끝나도 이어지는 로컬 작업, 중지, 이 PC의 `sh`로 원격 스크립트의 끊김·재연결)가 있다. 실제 CLI 확인은 격리 데이터 폴더·포트의 서버로 낮은 effort에서 했다.

### 2.0.20 이후 주요 모듈

- 옆 대화: 질문 실행은 `src/server/side-question.ts`, 보관은 `src/server/side-chats.ts`(데이터 폴더의 `side-chats.json`, 터미널별 여러 대화), 화면은 `src/client/TerminalSideChat.tsx`. 답변은 서버가 백그라운드로 받아 저장하고 화면은 목록을 다시 읽는다. 질문마다 터미널의 현재 연결 정보(`sideBinding`)를 서버가 정하며, 터미널을 닫을 때(`Terminals`의 `closed` 이벤트)와 시작 시 없는 터미널의 기록을 지운다. 백엔드 종료는 `closed`를 내지 않으므로 기록을 지우지 않는다. 재시작 때 진행 중이던 질문은 다시 보낼 수 있는 실패로 되돌린다.
- Linux 재부팅 뒤 대화 재개: `durable-ssh.ts`의 `readLinuxBootId`, `terminals.ts`의 `rebootPending`·`shutdownConversation`.
- Antigravity 남은 한도: `src/server/antigravity-quota.ts`, `HostInsights.tsx`의 `AccountUsagePanel`.
- SSH agy 기록: `native-agy-transcript.ts`, `files.ts`의 `nativeAgyPage`.

## 1.18.36 중간 보고

`transcriptSections`는 호출·결과를 먼저 연결한 뒤 연속된 도구 기록과 메시지를 나눈다. Claude의 phase 없는 assistant 메시지와 Codex commentary 모두 작업 그룹 밖에서 Markdown으로 표시한다. 그룹 키는 첫 도구의 ID를 사용하므로 뒤에 보고·결과가 추가되어도 사용자가 접은 상태를 유지한다. native 출력 포털은 그룹 바깥의 고정 노드에 두어 저장 전 중간 보고도 접기에 숨지 않는다. 진행 중 도구를 한 곳에만 보여 주는 방법은 2.0.103에서 바뀌었다(위 "실행 중 차례의 화면").

격리 브라우저 테스트는 양쪽 제공자의 작업 중 보고·Markdown·접은 상태에서 새 보고 갱신, 완료 후 보고 유지, 기존 diff 재그리기·입력·승인·복사 동작을 함께 검증한다.

## 1.18.32 수동 업데이트

데스크톱 IPC만 업데이트 확인·설치·재시작을 제공한다. preload는 사용자 클릭을 확인하고 main은 메인 프레임·로컬 앱 URL을 검증한다. 시작 시에는 상태만 조회하며 네트워크 폴링은 없다. `desktop/updater.cjs`는 고정된 공개 저장소 main SHA의 package/CHANGELOG를 읽고 같은 SHA 아카이브를 `.runtime/updates`에 준비한다. 원본 체크아웃이나 실행 중 node_modules는 덮어쓰지 않는다.

`Setup-Harbor.ps1 -NoLaunch -SkipShortcut`으로 새 소스만 빌드한다. 준비가 끝나면 모든 앱 창의 beforeunload 검사를 통과한 경우에만 재시작 도우미를 실행한다. `desktop/update-restart.cjs`는 기존 메인 PID가 종료될 때까지 기다리고 `desktop-update.json`을 원자적으로 선택한 뒤 새 Electron을 실행한다. 데이터·프로필·포트를 보존하고 실행 실패 시 이전 선택으로 복원한다. 기존 바로가기는 `Start-Harbor-Desktop.ps1`을 통해 새 선택을 읽는다. 원본이 아닌 관리되는 이전 업데이트 복사본만 정리하며 실행 중 복사본은 건드리지 않는다.

검증: `node --test desktop/updater.test.cjs`, `tsx --test src/client/desktop-update.browser.test.ts`. 재시작 검증은 격리된 프로세스·포트·데이터로 수행하며 실제 사용자의 Harbor나 터미널을 종료하지 않는다.

## 1.18.24 상단 제어 상태

각 `TerminalPane`의 제어권 관리 인스턴스는 유지하고 `TerminalControlToolbar`의 대상 DOM으로 상태 UI만 포털 렌더링합니다. 선택한 터미널 ID에 해당하는 표시 하나만 터미널/IDE 전환 옆에 보이며, 분할·IDE 이동이 제어권 해제나 새 터미널 연결을 만들지 않습니다. 좁은 화면의 기기 이름은 상태 표시의 툴팁으로 제공합니다.

## 1.18.23 보기 전용 상태와 화면 크기 변경

`TerminalControl`의 변경 콜백에서 공통 WebSocket의 `terminal-control` 이벤트를 게시합니다. 구독 시작 때도 현재 상태를 보내며, 스냅샷 진행 중에는 기존 FIFO에 추가합니다. 클라이언트는 비활성 터미널도 제어 상태를 즉시 적용하므로 다음 `terminal-resize`를 무시하지 않습니다. HTTP 조회·갱신은 구백엔드 호환과 임대 갱신을 위해 유지하되, 늦게 끝난 조회는 더 최신 이벤트를 덮어쓰지 않습니다. 보기 창의 자동 claim은 제거하고 유효한 기존 제어권은 내부 탭 이동 동안 보존합니다.

`TerminalControlBanner`는 다른 기기가 제어할 때와 오류에만 보이고, 제어 중일 때는 화면 읽기 프로그램용 글만 남깁니다(2.9.0). `TerminalNativeFlow`는 화면 높이가 아닌 셀 높이를 저장하여 `onResize`와 `ResizeObserver` 사이의 프레임에 옛 높이/새 행 수를 혼합하지 않습니다. 8행 이하의 작은 native 영역만 16ms 간격으로 합치고 긴 출력은 40ms 간격을 유지합니다. 사용자 입력의 즉시 경로는 바꾸지 않습니다.

`remote-desktop-view.browser.test.ts`는 격리된 게이트웨이·합성 Claude/Codex 기록에서 조판·상단 상태·고정 줄 높이·보기 중 입력 차단·크기 변경보다 먼저 도착하는 인계·오래된 조회 응답·빈 제어권의 자동 획득 방지를 검증합니다. 새 백엔드는 다음 정상 실행용 설치본으로 준비하며 실행 중 앱을 재시작하지 않습니다.

## 1.18.22 공통 PC 작업 화면

`remote-desktop/main.tsx`는 호스트 `main.tsx`를 사용한다. PC 등록 Gate 뒤에서 동일 App·TerminalPane·TerminalConversation·DesktopIdeView·Crew를 렌더링하며 별도의 원격 조판·IDE 구현은 제거했다. 모바일 엔트리와 기존 모바일 API는 유지한다. 최초 접속은 호스트의 선택 세션·보기와 명시된 화면 설정 키만 복원한다. 이후 탐색은 독립적이며 초안·편집 내용·로그인·인증 쿠키를 복사하지 않는다. 호스트는 값이 바뀌었을 때만 화면 스냅샷을 게시한다.

게이트웨이 `/api`·`/ws`는 같은 서버 핸들러에 연결한다. `DesktopAccess`의 request WeakMap은 인증된 desktop 기기만 등록하며 외부 헤더로 호스트 권한을 흉내낼 수 없다. 호스트 token을 전달하지 않고 쿠키·출처·변경 요청 marker를 검사한다. 연결 설정·기기 관리 API는 호스트 전용이다. 응답 쓰기와 WebSocket 송수신에서 기기 만료·해제를 재확인한다. IDE 저장은 파일 커밋 전에도 권한을 재확인한다. 터미널 입력·크기·색 변경은 client ID와 해당 제어권 token을 확인하고, 호스트와 기기 간 제어 인계를 유지한다. 읽기 창에는 제어 기기의 크기 변경을 전달한다.

모바일의 작은 JSON 파서가 PC 요청을 먼저 소비하지 않도록 공통 API 분기를 모바일 파서 앞에 둔다. 공통 API 자체의 업로드·미디어 한도를 유지한다. PDF worker·CMap·폰트·WASM, blob 이미지와 중앙 탭의 CSP를 실제 브라우저로 검사한다. `desktop-access.test.ts`, `desktop-workbench.test.ts`, `remote-desktop.browser.test.ts`는 격리된 게이트웨이·실제 빌드 서버·합성 PTY 화면으로 권한·제어·연결 해제·화면 복원·IDE DOM 보존·이미지/PDF 탭을 확인한다. 실행 중 사용자 앱은 재시작하지 않으며 새로운 백엔드는 다음 정상 실행용 설치본으로만 준비한다.

## 1.18.21 화면 경계 게시와 PTY 격리

`TerminalConversation`의 경계는 `TerminalNativeFlow`가 native 행과 함께 게시한다. 기록·상태 렌더 중 과거 프레임으로 경계를 다시 계산하지 않는다. 범위 변경은 layout effect에서 반영하며 작업 portal 대상 변경은 reader·유예 상태를 초기화하지 않는다. 최초 기록 조회 중에는 인식한 입력 영역과 로딩 안내를 표시한다.

일반 `waiting`은 승인 창의 근거가 아니다. 화면의 실제 선택 목록을 확인한다. 입력 영역 없는 명령·diff·빈 재그리기 프레임은 마지막 완성 화면을 유지하며, 알 수 없는 새 화면에는 기존 160ms 유예를 적용한다. 셸·선택 창은 명령 재그리기에서 제외한다. 처음부터 인식되지 않는 화면은 원문 경로를 유지한다. 브라우저 회귀는 1초 이상 분할 출력·그 사이 기록 갱신·일반 대기·실제 승인·셸 전환·초기 로딩을 포함한다. 실제 기록 재생 자료는 `.cache`에만 보관한다.

`local-pty.ts`는 터미널마다 `pty-worker` 프로세스를 소유한다. 백엔드는 네이티브 모듈을 직접 로드하지 않고 IPC로 입출력·크기·종료를 전달한다. 출력 채널이 밀리면 PTY 읽기를 일시 정지하며 시작 전 출력과 종료 이벤트를 보존한다. worker 충돌은 그 터미널의 종료로만 처리한다. 테스트의 합성 worker 충돌은 실제 앱 종료 원인의 확정을 뜻하지 않으며, 기존 종료 로그만으로 네이티브 스택 위치를 단정하지 않는다. 시작 시간 초과·명시적 터미널 종료 때만 자신이 만든 worker를 정리한다. 실제 CLI 자동 재개는 하지 않는다.

빌드는 `dist/server.mjs`와 `dist/pty-worker.mjs`를 함께 만든다. 패키지의 worker·node-pty 의존성까지 별도 합성 터미널로 확인한다. 실행 중 백엔드·앱을 교체하거나 재시작하지 않는다. 화면 자산은 다음 화면 로드용으로만 추가하고, 새 백엔드는 다음 정상 실행용 설치본으로 준비하여 적용 상태를 구분한다.

## 1.18.20 Codex 기록 응답 크기

`History.read`는 native `thread/turns/list`의 full 페이지를 4개 턴으로 시작한다. `RpcResponseSizeError`에만 읽기 전용 lease를 교체하며 같은 커서로 2개·1개를 재시도한다. 크기 선택은 호스트 설정·세션에 묶어 최대 256개 보관한다. 일반 연결·권한 오류에는 크기 재시도를 적용하지 않는다. 기존 CLI의 전체 `thread/read` 호환 경로와 native 커서 형식을 유지한다.

한 턴도 한도를 넘으면 native summary view로 저장된 질문·최종 답변·완료 상태를 읽고 notice를 붙인다. 이는 AI 요약이 아니며 원본 파일을 수정하지 않는다. 같은 oversized 턴을 주기적으로 다시 다운로드하지 않고, 해당 페이지의 턴 ID가 바뀌면 full 읽기를 재개한다. 이 상태도 호스트 설정·세션·커서에 묶어 최대 256개만 보관한다. summary view를 지원하지 않는 구형 CLI의 단일 초대형 기록은 기존 오류를 반환한다.

`RpcClient.consume`는 개별 JSONL 프레임의 기존 32Mi 문자 한도를 유지한다. 여러 정상 응답이 한 전송 chunk에 합쳐졌다는 이유로 연결을 닫지 않으며, 실제 초과 시 pending 요청을 식별 가능한 오류로 종료하고 버퍼를 해제한다. `history-large.test.ts`는 별도 fixture 프로세스의 36MiB 응답으로 실패→재연결→작은 페이지→이전 페이지를 검증한다. 실제 세션 진단은 `.cache`에만 저장한다. 배포 시 실행 중인 Harbor/백엔드를 종료하지 않고 다음 정상 실행용 설치본을 준비한다.

## 1.18.19 분할 재그리기와 원문 전환

`TerminalConversation`은 이미 인식한 CLI 입력 영역이 다음 출력에서 사라지면 `NativeFlowRange.defer`를 반환한다. `TerminalNativeFlow`는 마지막으로 게시한 native 행과 대화 경계를 함께 유지하며 최대 160ms 동안 완성 프레임을 기다린다. 후속 출력이 입력 영역을 복원하면 즉시 정상 경로로 돌아가며, 입력 영역 없는 새 화면이 지속되면 타이머로 게시한다. 반복되는 불완전 프레임은 기한을 연장하지 않는다. 따라서 실제 승인·셸 전환은 추가 출력 없이도 표시되며 일반 타이핑 반영에는 유예를 적용하지 않는다.

`terminal-conversation-repaint.browser.test.ts`는 격리 Electron·합성 기록으로 Claude/Codex의 clear→diff→footer 분할 출력을 반복한다. 사용자 입력 없는 기록 갱신 중 작업 DOM·입력 유지와 원문 전환 부재, 승인 창·CLI 종료 표시를 확인한다. 실제 대화 캡처·진단 데이터는 커밋하지 않는다.

## 1.18.18 사람 캐릭터

표시 이름을 `사람`으로 바꾸고 저장된 `human` 값은 유지한다. SVG의 턱선 음영을 제거하고 얼굴·귀·앞머리를 둥글게, 눈썹·코를 가늘게 그린다. 같은 컴포넌트를 쓰는 메인·동료·데모와 기존 왕관·작업·완료 동작에 함께 적용한다. 기존 격리 Crew 브라우저 테스트의 선택 이름과 미리보기를 갱신한다.

## 1.18.17 커뮤니티 스킬과 동료 동작

`shared/skill-sources.ts`는 출처별 고정 커밋·2026-11-11 저장소 별 수를, `community-skills.ts`는 한국어 안내·실제 frontmatter 호출 이름·원본 하위 경로를 관리한다. 별 수는 저장소 전체의 관심도이며 개별 스킬 사용량이나 품질 순위로 설명하지 않는다. 연구 26개를 기본 정렬에서 우선하며 전체 51개 중 50개만 설치 가능하다.

`server/community-skill-sources.json`은 선택한 K-Dense·Orchestra·Superpowers·OpenRig 폴더의 전체 Git blob 메타데이터와 루트 라이선스를 담는다. 기존 Anthropic manifest와 함께 출처별 커밋·해시를 검증하며 루트 라이선스는 `.harbor-origin`에 보존한다. 설치 마커도 출처별로 구분하며 이전 Anthropic 설치와 호환된다. 폴더 경로가 호출 이름과 다른 Orchestra 항목을 주의한다. 외부 스크립트·패키지는 실행하지 않는다.

Graft(현재 Trail-code)는 독립 CLI 연결 안내 카드다. 해당 커밋의 SKILL.md는 테스트 fixture이므로 설치 대상·상태 조회·POST 허용 목록에서 제외한다. OpenRig는 원본 `skills/rigs` 안내만 복사한다. 런타임·팀·훅·tmux 설치나 실행은 하지 않고 필요 환경과 별도 설정 변경을 안내한다. 조사 수집기·스크린샷·원본 검증 다운로드는 `.cache`에만 보관한다.

`TerminalCrew`는 실시간으로 관측한 작업/대기→완료 전환에만 12초 노출 기한을 부여한다. 최초 과거 스냅샷·비활성 복귀·실패는 축하 이벤트가 아니다. 가장 가까운 만료 시점의 타이머 하나만 사용하며 프레임 동작은 SVG/CSS에 둔다. 작은 동료도 작업대와 손을 렌더링하고 완료 상태에서는 웃는 눈·손 흔들기·색종이를 표시한다. 히스토리·비활성·숨김·reduced-motion에서 동작을 멈춘다. 격리 브라우저 테스트는 실제 CSS 움직임·12초 후 이동·실패/기록 구분·부모 렌더와 입력 DOM 보존을 검증한다.

## 1.18.16 서버별 스킬 라이브러리

`shared/skill-catalog.ts`의 한국어 안내와 `server/skill-source.json`의 공개 Git blob 메타데이터를 함께 갱신한다. 2026-11-11 확인 커밋은 `anthropics/skills@2c5958ecac7cee2b583967a2c4981d0f4a75c579`이다. 원본 SKILL.md를 번역·변형하거나 소스 스크립트를 실행하지 않는다. 각 스킬 하위 전체 파일과 루트 THIRD_PARTY_NOTICES를 복사한다. 바이너리 글꼴·이미지를 포함하여 고정 raw URL, 파일 수·크기·경로·모드·Git blob 해시를 확인한다. 임의 저장소·URL·목적 경로를 HTTP 입력으로 받지 않는다.

`SkillLibrary`는 로컬 fs 또는 기존 Files의 SSH/SFTP 연결로 설치한다. 별도 읽기 명령은 로그인 셸의 HOME·CLAUDE_CONFIG_DIR만 확인한다. Codex는 `.agents/skills`, Claude는 설정 폴더의 `skills`이며 CLI 실행·인증 파일 읽기·자격 증명 전송·PTY 입력·재시작은 없다. API는 기존 앱 출처/변경 요청 토큰 검사를 거치는 GET `/api/hosts/:id/skills`, POST `/api/hosts/:id/skills/install`이다. 모바일 게이트웨이와 에이전트 도구에는 설치 경로를 노출하지 않는다.

설치는 사용자 선택 후에만 실행한다. 서버별 동시 설치를 제한하고 mkdir로 스킬 폴더를 독점 생성하여 다른 Harbor 프로세스와의 충돌도 보존한다. 파일은 배타적으로 만들고 리소스·출처 기록이 준비된 뒤 임시 SKILL을 atomic link/SFTP 표준 rename으로 게시한다. posix-rename 덮어쓰기는 사용하지 않는다. 실패 시 이번 요청이 쓴 정확한 파일만 정리하며 디렉터리를 재귀 삭제하지 않는다. 링크 경로는 거부한다. 기존 스킬은 출처와 무관하게 덮어쓰지 않는다. 같은 배치의 성공한 다른 제공자는 유지하고 결과를 각각 반환한다.

라이브러리는 열 때와 사용자 새로고침·설치 완료 후에만 상태를 조회한다. 터미널 상태 스트림·키 입력과 결합하지 않는다. 구백엔드의 404/비JSON 응답에는 정상 재실행 안내를 표시하며 임의 파일 쓰기 API로 우회하지 않는다. 캐릭터 패널과 별개의 스킬 기능이다. CLI 로그인 재사용은 같은 OS/SSH 사용자 환경에 한정되며 Harbor 기기 연결을 다중 사용자 인증 격리로 설명하지 않는다.

`skill-library.test.ts`, `skill-sftp.test.ts`, `skill-library.browser.test.ts`는 격리된 홈·SSH 서버·Electron 프로필에서 양쪽 경로, 바이너리·라이선스 보존, 기존 파일·동시 생성 충돌, 링크/경로 이탈/해시 실패, 부분 성공, 한국어 검색·예시·오류·구백엔드·좁은 화면과 입력 DOM 보존을 검사한다. 실제 사용자 CLI/계정·터미널은 사용하지 않는다.

## 1.18.15 IDE·모바일의 패널 숨김

`App`의 IDE 상태를 `showHarborPanel`로 기존 `TerminalWorkspace`·`TerminalPane`에 전달한다. `TerminalUsageBar`는 숨긴 경우 공간과 Crew/리사이즈 자원을 해제하고 사용량 폴링을 취소하되 캐시·접힘 상태를 유지한다. 기존 터미널 DOM·입력·WebSocket은 그대로 둔다. 모바일 전용 화면은 패널을 만들지 않으며 데스크톱 페이지에서도 760px 이하 또는 hover 없는 주 터치 포인터를 감지해 숨긴다. 터미널 셀 폭 변경은 기존 resize 경로를 따른다. 기존 IDE 전환·패널 브라우저 테스트로 숨김·조회 중단·복귀·입력 보존을 확인한다.

사람 그림을 짧은 머리·눈썹·턱선의 남자 모습으로 수정했다(2.11.0에서 모든 그림을 새로 그렸다). 저장된 `human` 값은 유지하고 선택 이름만 남자로 바꾼다.

## 1.18.14 캐릭터 통일과 작업 제목

`TerminalCrew`에서 결정한 캐릭터를 메인·동료·`CrewDemo`에 전달한다. ID별 캐릭터 해시는 제거했다(2.6.0부터 자동 선택은 `castAgents`가 동료마다 다른 캐릭터를 준다). 동료 제목은 이미 수신한 짧은 `task`를 우선하며 이름·모델은 보조 정보로 표시한다. 추가 CLI 호출이나 AI 요약 요청 없이 적용하며 긴 제목은 두 줄과 tooltip으로 제공한다. 기존 격리 브라우저 테스트에서 일곱 캐릭터의 동료 적용·미리보기의 통일·설정 복원·서로 다른 작업 제목·입력과 부모 렌더 보존을 확인한다.

## 1.18.13 Harbor Crew 상세 정보와 데모

캐릭터에 사람·펭귄·강아지·개구리를 추가하고 미리보기(`CrewDemo`)를 넣었다. 2.11.0부터 미리보기는 고른 캐릭터의 모든 자세를 한 번에 보인다. 실제 에이전트 실행 API를 호출하거나 부모·터미널 입력을 갱신하지 않는다. `crew-demo.browser.test.ts`가 일곱 캐릭터·테마·좁은 화면·키보드·실제 목록 불변·네트워크 0회를 검증한다.

Claude는 네이티브 목록의 짧은 작업 설명과 `tool.call`의 도구 이름을 사용한다. 자식 `turn.step` 응답의 입력/캐시 쓰기/캐시 읽기/출력을 중복 없이 합산하며 모듈 연결 이후의 관측값으로 표시한다. 반환 객체와 스트림을 바꾸지 않고 도구 인자·결과를 저장하지 않는다. `harbor_agent_details: 1`로 상세 정보 지원을 구분하고 최대 32개, UTF-8 **16KiB 이하** 스냅샷을 유지한다. 세션 변경 시 누적과 타이머를 초기화한다. 기존 서버는 인증된 스냅샷 파일로 새 상세 정보를 보완할 수 있다.

Codex는 부모 이벤트로 확인한 자식 ID에 한해 `thread/tokenUsage/updated.total`과 도구 상태를 받는다. 공유 세션은 같은 ID의 읽기 전용 `thread/read(includeTurns:false)`에서 경로를 확인하고 끝 256KiB의 최신 누적 사용량을 읽는다. `CodexAgentTelemetry`는 한 번에 최대 4개를 백그라운드로 읽고 부모 응답을 기다리게 하지 않는다. 대화 32개·자식 32개, 진행 중 5초/기타 30초 캐시, 중복 읽기 병합·호스트 해제 격리를 적용한다. 자식 resume/start·프롬프트 전송은 없다. 작업 설명은 160자로 제한하며 현재 컨텍스트와 누적 사용량을 혼용하지 않는다.

서버별 Claude Mods 설치 UI/API/실행기는 제거했다. 사용자에게는 Harbor 자체 캐릭터 설정과 데모를 제공한다. 내부 `harbor-rich` 연결 모듈과 이미 설치된 외부 패널의 표시 호환은 유지한다. `ide-terminal-switch.browser.test.ts`는 제거된 버튼·호출이 없고 기존 입력·DOM·소켓이 유지되는지도 확인한다.

## 1.18.12 패널 리사이즈와 Harbor 캐릭터

`TerminalPanelResize`는 같은 aside의 CSS 너비만 바꾼다. 드래그 프레임마다 React 상태·전역 상태를 갱신하지 않는다. 선호 너비를 로컬에 저장하고 `ResizeObserver`로 가용 폭에 맞춰 제한한다. 좁아졌다 다시 넓어지는 경우 선호 너비를 보존하며, 최초 자식 layout effect에서 부모 ref가 아직 연결되지 않은 경우도 처리한다. 기존 xterm·입력·소켓은 유지한다.

캐릭터는 [Agent Crew](https://github.com/kimjongjip/agent-crew)의 책상 앞 작업·상태 표현을 참고했으며 원본 소스·그림은 포함하지 않는다. 고양이·로봇·여우와 크기·동작 설정을 `TerminalCrew` 안에서 관리한다. 움직임은 터미널 재렌더를 만들지 않는다(2.11.0부터 그림을 바꿔 움직인다). 비활성 탭·문서 숨김·사용자의 동작 끄기·reduced-motion을 반영한다.

Claude 모듈은 기존 사용량 큐에서 `$.agent.list()`의 ID·짧은 이름·상태만 최대 32개 전송한다(현재는 작업 설명·모델·관측 토큰·도구 활동·작업 시간도 함께 보낸다). 2.5초 간격의 네이티브 상태 확인을 사용하며 세션 변경 시 타이머를 교체하고 종료 시 취소한다. 대화·프롬프트·도구 결과는 포함하지 않고 16KiB 스냅샷 범위를 유지한다. 상태 확인은 `ui.invalidate`를 호출하지 않는다. 실행 중인 구서버도 기존 인증된 파일 읽기로 이 작은 스냅샷을 이용할 수 있다.

Codex `TerminalAgentRoster`는 이미 연결된 부모 대화의 `collabAgentToolCall`·`subAgentActivity`를 처리한다. 작업 도구 완료와 자식 에이전트 완료를 구분하며 다른 대화의 이벤트를 거부한다. 추가 child read/resume/start나 입력 제출은 없다. 연결 종료 시 최근 기록으로 전환하고 세션 변경 시 목록을 초기화한다. 공유 대화는 기존 증분 rollout 읽기에서 같은 메타데이터를 추출한다. UTF-8 이름의 청크 경계를 보존하고 최대 32개의 표시 정보만 유지한다. 사용량 캐시와 분리해 상태 변경이 비용 집계를 기다리지 않는다. 프로토콜 근거: [Codex app-server](https://learn.chatgpt.com/docs/app-server), [공개 item 정의](https://github.com/openai/codex/blob/main/codex-rs/app-server-protocol/src/protocol/v2/item.rs).

검증은 격리된 네이티브 이벤트·타이머·기록 fixture와 숨긴 Electron에서 수행한다. 너비 드래그·키보드·새로고침 복원·테마·좁은 화면·설정 저장·동작 중지·입력 DOM 보존·부모 렌더 수·이전 세션 응답 격리를 확인한다. 실행 중 설치에는 해시된 화면 자산과 index만 안전하게 추가하며 자동 새로고침이나 재시작을 하지 않는다. 새 백엔드는 다음 정상 실행용으로 준비하고 적용 상태를 구분한다.

## 1.18.11 실제 한도·비용 연결

`createBridgeRouter`를 production listener와 훅 통합 테스트에서 함께 사용한다. 기존 `all("/bridge/claude", ...)`는 `/usage` 하위 경로를 받지 못했으므로 `use`로 고쳤다. 이 listener는 UI·bootstrap을 노출하지 않는다. 사용량 payload의 토큰·세션·제공자 검증은 기존 브리지 인증을 유지한다.

`harbor-rich` 모듈은 `session.start`, `session.measure`, `classic.SessionStart`에서 `$.session.usage()`의 `context.tokens`, `context.window`, `cost.usd`를 읽는다. `/clear`·`/resume`도 세션 ID를 다시 확인한다. 응답 전·압축 직후에는 `breakdown: "summary"`의 로컬 추정만 사용하며 모델 API를 호출하지 않는다. 100ms 묶음 처리를 거쳐 훅 밖에서 전송하고 세대가 바뀐 요청을 폐기한다. 출처: [Claude Mods API](https://code.claude.com/docs/en/plugins/mods/reference), [공식 statusLine JSON](https://code.claude.com/docs/en/statusline). 구형 CLI에는 기존 statusLine 경로가 남는다.

숫자·모델·세션 ID·시각만 담은 16KiB 이하 `~/.cache/harbor/usage/claude-<sessionId>.json`을 함께 기록한다. 인증용 비밀값·대화 내용은 저장하지 않는다. 기존 서버의 인증된 Files preview도 이 파일을 읽을 수 있어 새 백엔드 없이 Claude 연결을 확인할 수 있다. 파일 쓰기 중 불완전한 JSON은 마지막 네이티브 값을 유지한다. 이전 실행의 모듈이 갱신을 감지하지 못하면 사용자가 Claude에서 `/reload-plugins`를 실행하거나 다음 정상 실행에서 새 모듈을 읽는다. 테스트나 배포 과정에서 사용자 PTY에 명령을 보내지 않는다.

`CodexUsageHistory`는 기존 읽기 전용 `thread/read`로 찾은 rollout을 256KiB씩 백그라운드에서 읽는다. 현재 컨텍스트는 마지막 256KiB 또는 `thread/tokenUsage/updated`로 먼저 반환한다. 모델별 누적 usage의 증가분만 계산하고 캐시 입력·reasoning 출력을 중복 합산하지 않는다. 진행 중인 비용은 소계로 구분하며 다음 조회는 파일의 추가 부분만 읽는다. 호스트 해제·캐시 퇴출·종료 시 취소하고 최대 32개 세션만 보관한다. 파일 축소 시 장부를 다시 만든다.

API 환산은 2026-11-10 확인한 [공식 표준 단가](https://developers.openai.com/api/docs/pricing)를 사용한다. 등록 모델은 GPT-6 Astra/Sol/Luna, GPT-6.1 Sol/Terra, GPT-5.6 Sol이며 날짜 접미사를 지원한다. 캐시 읽기 할인·입력 272k 초과의 장문 요율·기본 30분 캐시 쓰기 요율을 반영한다. 빠른 처리·도구 요금·계약 할인·별도 캐시 보관 옵션은 계산하지 않으며 구독 청구액이나 잔여 할당량이 아니다. 단가를 모르는 모델은 비용을 표시하지 않고, 일부만 확인된 합계는 `title`에 그렇게 적는다. 가격 변경 시 이 표와 비용 테스트를 함께 갱신한다.

화면은 사용/전체·정확한 숫자 tooltip·남은 토큰·모델·비용을 표시하고 60%/85% 경계에서 노랑/빨강으로 바뀐다. 상태 갱신으로 입력·대화 부모를 다시 렌더하지 않는다. 검증에는 실제 restricted router, 인증·세션 격리, 압축·모델 변경·중복 usage·백그라운드 취소·파일 범위 제한과 별도 Electron의 구서버 호환·입력 보존을 포함한다. 화면 패치와 Claude 연결 모듈 반영, 다음 정상 실행용 새 백엔드 준비를 구분해서 보고한다.

## 1.18.10 오른쪽 상태 패널과 초기 사용량 읽기

`TerminalPane`의 안정된 `terminal-surface` 안에서 기존 `terminal-mount`와 `TerminalUsageBar`를 좌우로 배치한다. 조판 portal은 기존 mount 안에 남고 상태 패널은 바깥 형제라 CLI 슬래시 메뉴·Mods 재배치에 포함되지 않는다. 접기는 패널 내부 상태로 폭만 바꾸며 xterm·입력 DOM·소켓을 재생성하지 않는다. 좁은 IDE에서도 오른쪽 열을 유지하고 접으면 36px로 줄어든다. 받지 못한 값은 이름까지 표시하지 않는다(2.9.0).

이전 fallback은 History 목록/미리보기가 파일 위치를 먼저 찾아야 했다. `ClaudeHistory.usage`는 기존 기록 캐시 외에도 인증된 hook의 `transcript_path` 또는 현재 cwd에서 계산한 단일 project/session 파일을 확인한다. 전체 catalog 탐색 없이 stat과 최대 256KiB 읽기만 수행하며, hook 경로는 해당 reader의 projects 루트와 요청 세션의 JSONL 파일 이름에 속해야 한다. 경로 힌트는 최대 256개 메모리에만 보관하고 호스트 변경 시 폐기한다. 별도 CLI나 AI 엔진을 실행하지 않는다.

`terminal-usage.test.ts`에 기록 보기 전 cwd/한글 hook 경로 조회, 다른 루트·세션 파일 거부와 호스트 변경 검사를 추가했다. 두 Electron 테스트는 실제 TerminalPane의 오른쪽 열, 좁은 화면, 패널 접기·펼치기 후 동일 입력 DOM, 사용량 갱신 중 부모 렌더 없음, 기존 공유 세션의 조판·입력·연결 유지를 검증한다. 화면 파일만 실행 설치본에 추가해도 오른쪽 UI를 적용할 수 있지만 새 서버의 초기 경로 조회는 다음 정상 실행부터다. 기존 tmux CLI에 없는 statusLine 데이터를 이미 연결했다고 보고하지 않는다.

## 1.18.9 공통 컨텍스트 상태줄

`TerminalUsageBar`는 xterm mount와 독립된 형제 영역에 표시한다. 자체 상태에서 인증된 `/api/terminals/:id/usage?sessionId=...`만 조회하며 작업 중 2초·대기 중 5초, 오류 시 15초 간격을 사용한다. 숨긴 pane·문서는 조회를 멈추고 scope 변경 시 이전 수치를 즉시 숨긴다. 원문 보기에서도 표시용 대화 ID 확인을 유지해 다른 대화의 수치를 재사용하지 않는다. 갱신은 부모 TerminalPane·TranscriptItems를 다시 렌더하지 않는다. 새 API가 없는 백엔드는 반복 조회하지 않는다.

`TerminalUsageStore`는 전역 상태 broadcast·디스크 저장과 분리된 최대 256개 메모리 캐시다. 네이티브 수치는 제공자·세션이 일치할 때만 반환하고 읽기 요청을 합친다. Codex는 기존 `CodexPeerRuntime`의 `thread/tokenUsage/updated`를 사용한다. `last.totalTokens`가 현재 컨텍스트이며 `total`은 누적치다. 공유 daemon 등 이벤트가 없는 연결은 기존 읽기 전용 History의 `thread/read`로 rollout 경로를 확인하고 Files에서 마지막 256KiB만 읽는다. 새 thread/start·resume나 PTY 입력은 하지 않는다. `compacted` 이후 이전 컨텍스트를 재사용하지 않는다.

Claude는 공식 `statusLine` JSON을 세션 전용 command로 받아 기존 hook 토큰으로 `/bridge/claude/usage`에 전달한다. 사용자 전역 설정 파일은 수정하지 않으며 해당 실행의 네이티브 상태줄을 Harbor 표시로 대체한다. Windows PowerShell·SSH Python 모두 2초 제한과 무출력 실패 처리를 사용한다. 부모 세션과 다른 ID·agent_id 입력은 거부하고 표시 정보만 보관한다. current_usage의 입력·캐시 생성·캐시 읽기를 합산하며 current_usage:null은 압축 직후 등의 미확정 상태다. 구세션은 이미 기록 보기에서 찾은 파일만 읽고 새 프로젝트 탐색은 하지 않는다. 한도·가격을 모델 이름으로 추정하지 않는다. API 출처: [Codex 사용량 이벤트](https://learn.chatgpt.com/docs/app-server), [Claude statusLine 필드](https://code.claude.com/docs/en/statusline).

`terminal-usage.test.ts`는 현재/누적 구분·압축·결측·세션 격리·동시 조회·범위 읽기·읽기 전용 경로 탐색을 검증한다. 브리지와 peer runtime 테스트는 다른 세션/토큰 거부 및 입력 전송 없음을 검사한다. `claude-statusline.test.ts`는 격리 HTTP 서버와 PowerShell에서 실제 command 전송을 확인한다. `terminal-usage.browser.test.ts`는 별도 숨긴 Electron 창에서 좁은 화면·밝은/어두운 테마·부모 재렌더 없음·입력 보존·비활성 조회 중지·늦은 응답 폐기를 검사한다. 실제 사용자 CLI나 node-pty를 테스트로 실행하지 않는다.

수집 경로가 새 백엔드에 있으므로 이전 실행에 화면 파일만 복사해서 활성화됐다고 보고하지 않는다. 새 패키지와 release pointer를 준비하고 사용자의 다음 정상 실행에 적용한다. 기존 Claude 프로세스는 새 statusLine 설정으로 실행/재개하기 전에는 저장 기록에 있는 값만 제공한다.

## 1.18.8 공유 Codex 화면 유지

`useTerminalHistorySession`의 복구 대상 판정과 활성 표시를 분리한다. 비활성 탭·원문 보기는 조회 구독만 정지하고 검증한 ID 및 `TerminalConversation`을 유지한다. 복구 값은 terminal 객체·host/terminal scope·대화 제목과 함께 보관하며, 활성화 layout effect에서 현재 제목을 확인해 다른 대화가 이전 조판으로 한 프레임 보이지 않게 한다. 종료·제공자/터미널 교체·원래 세션 ID 도착은 기존 우선순위와 취소 규칙을 따른다.

`terminal-history-session.browser.test.ts`는 응답을 보류한 채 세 번의 탭 왕복에서 같은 reader·표 DOM이 즉시 남는지, 제목 검색·PTY 크기 변경·연결 재생성이 없는지 검사한다. 숨긴 동안 대화를 바꾸는 경우에는 이전 ID가 폐기되고 늦은 응답도 거부하는지 확인한다. 실제 사용자 앱·CLI를 재시작하지 않는 화면 변경이다.

## 1.18.7 입력·완료 표시와 Mods 메뉴

`WorkGroup`은 펼쳤을 때 하단 접기 버튼을 제공하고 접힌 제목으로 스크롤·포커스를 돌린다. `TranscriptItems`는 동일한 항목 참조와 표시 속성을 비교해 레이아웃 변화만으로 목록을 다시 만들지 않는다. 기록 응답은 transition으로 적용하되 최신 기록 ref는 비동기 React commit과 별개로 유지한다. 실제 입력은 남은 기록 선택을 해제하여 멈춘 native projection을 재개하며 마우스 프로토콜 응답으로 선택을 해제하지 않는다.

완료 관찰은 Codex `Worked for`와 Claude `Cooked for … · done …` 같은 네이티브 완료 줄을 인식한다. 새 표시는 즉시·750ms·2초·5초의 제한된 기록 조회를 요청하며 실제 완료 판정은 저장 상태와 기존 화면 검증을 따른다. 작업 중 2초 조회는 마지막 저장 턴이 이미 완료되어도 계속한다. 원격 Claude 기록의 256KiB 읽기는 `readSftpRange`에서 최대 8개의 32KiB 요청으로 처리하고 짧은 패킷·EOF를 보존하며 오류 시에도 진행 중 요청이 끝난 뒤 handle을 닫는다.

Codex 배경 보완은 `cursorComposer`로 실제 커서·입력 모드·들여쓰기·하단 상태줄을 확인하여 wrap 플래그 없는 다중 행 입력도 지원한다. Claude dock의 연속 경계가 슬래시 메뉴에서 끝나면 원래 닫기 버튼·입력창·메뉴 행까지 확인한 뒤 그 위의 패널과 아래 선택 목록을 네이티브로 남긴다. DEC 2026 timeout으로 parsed 이벤트 없이 paint된 경우 `useClaudeModSurface`는 해당 대기 중 프레임만 다시 검사한다.

검증은 저장된 셀 배치·headless xterm·격리 Electron과 합성 HTTP/WebSocket으로 수행한다. 185개 작업의 위/아래 접기, 긴 기록의 선택 후 입력·IME, 커서로 배치한 프롬프트의 균일한 배경, 슬래시 메뉴의 dock 보존·복원과 sync timeout, 두 제공자의 완료·새 턴 조회를 포함한다. 합성 에코의 측정치를 실제 CLI·SSH 지연으로 보고하지 않는다. 실행 중 Harbor·백엔드·사용자 PTY는 종료하거나 재시작하지 않는다. 화면 패치와 다음 실행용 패키지를 따로 적용하며 원격 읽기 개선은 새 백엔드 실행부터 활성화된다.

## 1.18.6 공유 Codex 기록 표시 복구

**현재 방식 (2.0.76).** 아래 1.18.6~2.0.74 문단은 경과다. 그중 "단축키 줄이 있어야 제목을 읽는다", "마지막 완료 답이 화면에 있어야 한다", "7개 이상이면 읽지 않는다"는 이 방식으로 바뀌었다.
- `codexFooterTitle(term)`: alternate buffer와 bracketed paste가 켜져 있을 때만 읽는다. 아래 6행에서 상태 줄(`statusTitle`)을 찾되, 그 아래 행이 모두 Codex 하단 안내(`codexFooterRow`, goal·경고 수만 있는 줄) 또는 빈 줄이어야 한다. undefined=Codex 화면 아님, null=상태 줄 없음(오버레이, 작업 중 입력의 대기열 안내), ""=제목 없음(너무 짧게 잘린 제목 포함), 그 밖=제목.
- `codexScreenText(term)`: `nativeChrome`의 입력칸 시작 위 행만 글자·숫자(`\p{L}\p{N}`, NFKC·소문자)로 이어 붙인다. 입력칸 초안은 증거가 아니다.
- 후보: 제목이 있으면 `search`(잘린 제목은 앞부분 일치, 추가 페이지가 있으면 포기), 없으면 검색어 없는 목록에서 터미널 `cwd`와 같은 대화(없으면 전체). `updatedAt` 순으로 최대 6개를 읽는다. 호스트·제공자·UUID가 다른 후보가 있으면 포기한다.
- 증거: 상세 기록(`includeActivity` 없이)의 user·assistant 최근 24개. assistant는 `visibleMarkdownText`로 링크 대상을 빼고 펜스 줄을 지운다. 메시지마다 40자 창을 처음·끝·사이에 최대 6개 만든다(24자 미만 메시지는 쓰지 않는다).
- `shows`: 화면에 있고 다른 후보의 최근 글에는 없는 창의 길이 합이 40 이상이고, 맞은 메시지 중 가장 새 것이 마지막 6개 안이어야 한다. 이런 후보가 정확히 하나일 때만 ID를 쓴다. 읽는 동안 하단 제목이 바뀌면 버린다.
- `useTerminalHistorySession`: 제목이 보이거나 바뀌면 바로, `codexWorking`(공유 `codexWorkingFooter`)이 참→거짓이면 1.5초 뒤, 그 밖에는 15초→30초→60초→120초 간격으로 찾는다. 찾은 대화는 하단 제목이 같거나 null인 동안 유지하고, Codex 화면이 아니거나 다른 제목이면 놓는다. 차례가 끝나면 `verifyTerminalHistorySession`으로 다시 확인하고, 화면 글이 300자 이상인데 맞지 않는 일이 5초 간격 두 번 이어지면 놓고 다시 찾는다.
- 회귀 테스트: `terminal-history-session.test.ts`(단위), `terminal-history-session.browser.test.ts`(입력 중 차례 끝, 작업 중 대기열 안내, 제목 없는 새 대화의 빈 화면).

공유 daemon으로 재개한 Codex는 터미널별 SessionStart 훅을 다시 보내지 않을 수 있다. 이때 agentKind는 Codex인데 agentSessionId·resumeThreadId가 모두 없어 TerminalConversation이 생성되지 않았다. `useTerminalHistorySession`은 이런 활성 화면에서만 원래 alternate buffer 하단의 모델·대화 제목·shortcuts와 bracketed paste 상태를 확인한다. 기존 인증 history API로 같은 호스트의 정확한 제목을 검색하고, 결과가 하나이며 추가 페이지가 없고 완료 답변의 충분히 긴 끝부분이 실제 본문에 있을 때만 reader의 ID를 복구한다.

2.0.45부터 agentKind가 비어 있는 터미널도 같은 복구 대상이다. wrapper·launcher·MCP 신호가 하나도 Harbor에 도착하지 않은 Codex는 agentKind·agentConnected가 모두 없어 `canSwitchView`가 거짓이 되고 기본 보기와 **터미널 원문** 버튼이 함께 사라졌다. Claude·AgY로 표시된 터미널은 대상이 아니며, 셸 화면은 alternate buffer·Codex 하단 줄 검사에서 걸러져 기록 검색을 만들지 않는다.

2.0.70부터 상태 줄 끝의 에이전트 표시(`· Main [default]`처럼 `· 이름 [역할]`)는 떼고 제목을 읽는다. 에이전트 표시만 있으면 제목이 없는 것으로 본다. 단축키 줄(`codexFooterRow`)은 goal 상태 `Pursuing goal (…)`·`Goal achieved (…)`·`Goal paused|stalled|hit usage limits (/goal resume)`를 받아들인다. 그 밖의 글이 붙은 줄은 하단 줄로 보지 않는다.

2.0.71부터 같은 제목의 대화가 여러 개여도 복구한다. Codex 상태 줄의 제목은 thread 이름(`thread_name`)을 그대로 보이며, 이름이 없으면 이 칸을 생략한다. 새 thread는 첫 메시지 앞부분으로 이름이 붙어(끝의 "…"도 이름의 일부) 같은 글로 시작한 대화는 모두 같은 제목이 된다. 그래서 2.0.70까지는 같은 경로로 시작한 연구 대화가 여럿이면 언제나 원문을 유지했다. 이제 검색 결과(추가 페이지 없음, 최대 6개)마다 상세 기록을 읽어 마지막 완료 답변이 실제 화면에 있는지 확인하고, 정확히 하나만 맞을 때 그 ID를 쓴다. 둘 이상 맞으면(방금 포크한 대화) 원문을 유지한다. 7개 이상이면 상세 기록을 읽지 않는다. 후보마다 상세 기록 읽기가 들어가므로, 찾지 못하면 다음 재시도 간격을 30초에서 60초, 120초로 늘린다. 제목이 바뀌면 30초로 되돌린다.

2.0.72부터 입력 중에도 복구한 대화를 유지한다. Codex는 입력칸에 초안이 있으면 단축키 줄의 `← for agents · ? for shortcuts`를 지우고(`FooterMode::ComposerHasDraft`), 작업 중에 초안을 쓰면 상태 줄 대신 `tab to queue message`를 보인다. 2.0.71까지는 엄격한 제목 읽기(`codexHistoryTitle`)가 실패하면 대화가 바뀐 것으로 보아, 한 글자만 쳐도 기본 보기가 풀렸다가 Enter 뒤 다시 연결됐다. 이제 이미 확인한 대화는 `codexStatusTitle`로 아래 6행의 상태 줄만 다시 읽는다. alternate buffer·bracketed paste가 꺼지거나(셸로 돌아감) 상태 줄에 다른 제목 또는 제목 없음(이름 없는 새 대화)이 보일 때만 놓는다. 상태 줄이 보이지 않으면 유지한다. 처음 연결할 때는 여전히 엄격한 읽기만 쓴다.

2.0.74부터 처음 연결은 Codex 차례가 끝날 때 다시 시도한다. 긴 작업은 명령 출력으로 마지막 완료 답을 화면 밖으로 밀어내므로 그동안은 대화를 확인할 수 없다. app-server의 `thread/turns/list`는 다른 프로세스에서 실행 중인 차례를 `interrupted`로 돌려주며, `conversationTurns`는 이를 완료로 보지 않는다. 재시도 간격(30초에서 2분까지)이 이미 늘어 있으면 끝난 뒤의 답을 놓쳤다. `useTerminalHistorySession`은 `codexWorking`(아래 14행의 `esc to interrupt`)이 참에서 거짓으로 바뀌면 `nextAttempt`를 1.5초 뒤로 당기고 간격을 30초로 되돌린다. 1.5초는 Codex가 최종 답을 rollout에 쓰는 시간이다. 브라우저 테스트의 작업 중 단계가 이것을 확인한다.

복구 ID는 `TerminalConversation.historySessionId`에만 전달하며 TerminalInfo·입력·peer runtime을 수정하지 않는다. 원래 훅 ID가 있으면 우선한다. 제목이 잘리거나 중복되거나 답변을 확인할 수 없으면 원래 CLI를 유지한다. 제목 변경·탭 숨김·원문 보기·제공자 변경 시 이전 요청을 취소한다. 출력은 250ms 단위로 하단 6행만 확인하고 검색 재시도는 최소 30초 간격이다. 복구 후 같은 제목의 출력·입력은 추가 검색이나 React 상태 갱신을 만들지 않는다.

`terminal-history-session.test.ts`는 고유 제목·완료 답변 확인, 중복·다른 호스트/제공자·잘린 제목·초안·진행 중 답변·늦은 응답 거부를 검증한다. `terminal-history-session.browser.test.ts`는 격리 Electron의 실제 TerminalPane에서 ID 없는 공유 세션의 제목·표 조판, 입력 한 번 전달, 연결·크기·초안 보존, 반복 출력 중 검색·기록 재렌더 없음과 대화 전환 취소를 검증한다. 화면 파일 교체와 사용자의 새로고침으로 기존 공유 세션에도 적용할 수 있으며 앱·CLI 재시작은 필요 없다.

## 1.18.5 Mods 옆의 Claude 하단 안내

Mods dock가 열리면 `claudeModSurface`는 패널을 제외한 셀 범위에서 입력창 바로 위의 유휴 압축·업데이트 안내를 확인한다. 알려진 완전한 문구가 있는 하단 구간만 원래 xterm에 남긴다. 이 안내를 history reader에 넣으면 원래 오른쪽 정렬 공백과 문서 padding 때문에 마지막 단어가 다음 줄 왼쪽으로 밀렸다. 표시된 단어·ANSI 색·좌표를 변경하거나 PTY 크기·입력을 조작하지 않는다.

최대 12행의 하단 범위에서 안내 하나당 최대 6행을 읽어 CLI가 직접 배치한 줄바꿈도 지원한다. 일반 출력·인용문에서는 경계를 넓히지 않고, 안내가 사라지면 원래 reader 높이로 돌아간다. `terminal-mod-surface.test.ts`는 실제 253×44 셀 배치와 단독·여러 줄 안내·인용 오인 방지·소멸을, `terminal-conversation-mods.browser.test.ts`는 합성 화면의 원래 canvas 노출·중복 조판 없음·높이 복원과 Mods 클릭·입력·기록 렌더 보존을 검증한다.

## 1.18.4 다크 팔레트

`theme-palettes.ts`가 다섯 다크 테마의 UI 변수·xterm ANSI 색·Monaco 색을 공유한다. 기존 저장값 `dark`는 차콜로 유지하고 새 ID도 저장·별도 창 동기화에서 검증한다. `data-theme`는 선택값, `data-appearance`는 명암 구분이다. 라이트·페이퍼로 돌아갈 때 다크 팔레트의 인라인 변수를 제거한다. 테마 선택은 터미널이나 편집기 모델을 다시 만들지 않는다.

`TerminalPane`은 layout effect에서 xterm 팔레트를 적용하고 `TerminalNativeFlow`는 테마 변경 시에만 추가 capture를 예약한다. idle 상태에서도 이전 기본색으로 그린 행을 갱신하며 매 paint 구독·추가 키 입력·PTY 쓰기를 사용하지 않는다. `ide-terminal-switch.browser.test.ts`는 출력 없는 테마 전환의 실제 행 색·설정 저장·입력과 연결 보존을 확인한다. 별도 합성 앱에서 일곱 테마의 화면·편집 초안·Monaco 색·다시 열기와 좁은 화면을 검증한다.

## 1.18.3 중앙 PDF·이미지 탭

IDE의 열린 문서는 텍스트 모델과 미디어 문서를 구분한다. PDF·이미지에는 Monaco 모델을 만들지 않고 중앙 pane에 `IdeMediaPreview`를 표시한다. 저장·비교·코드 인용은 텍스트에만 적용하며 미디어 탭별·pane별 페이지와 배율을 보존한다. 외부 미리보기는 명시적인 도구 모음 동작으로 남긴다.

PDF.js는 문서를 열 때 지연 로드하고 별도 worker로 해석한다. 페이지 렌더링은 뷰어의 표시 영역을 따르며 탭을 떠날 때 로딩·worker를 정리한다. 폰트·CMap·WASM·ICC는 Vite의 `pdfResources`가 버전별 디렉터리에 포함한다. PDF 스크립팅 관리자는 사용하지 않고 기존 인증 PDF 경로·CSP·Electron `plugins:false`를 유지한다. `ide-media.browser.test.ts`에서 실제 이미지·PDF 중앙 표시, 새 창 없음, PDF 검색·페이지·배율, 탭 복원·분할·닫기와 미저장 초안을 검증한다. 새 PDF 리소스 폴더도 프런트엔드 반영 시 함께 복사해야 한다.

## 1.18.2 큰 PDF·이미지 미리보기

IDE는 정규 경로와 세션을 확인한 뒤 `fileMediaKind`로 PDF·이미지를 먼저 분류하여 텍스트 읽기·2MiB 검사·인코딩 변환을 건너뛴다. 클라이언트는 바이너리 안내와 구버전 서버의 큰 미디어 오류를 자동 미리보기로 연결하고 오류 띠를 남기지 않는다. 텍스트 편집과 기존 미저장 모델은 유지한다.

이미지는 64KiB 이하의 헤더로 MIME을 확인하고, 본문은 로컬/SFTP 스트림으로 보낸다. PDF·이미지의 인증 경로는 유지하며 `sendMediaFile`이 Content-Length, 단일 byte range, HEAD, 연결 취소를 처리한다. 응답의 no-transform은 압축으로 byte range가 달라지는 것을 막는다. SVG도 새 서버에서는 `<img>`로 직접 읽으며 HTML로 삽입하지 않는다. 기존 SVG 다운로드 호환 경로는 구버전 서버에만 사용한다. `file-media.test.ts`는 24MiB 파일·SSH 범위 읽기·취소를, `ide-media.browser.test.ts`는 별도 Electron에서 20MiB 초과 PNG/JPEG/SVG와 2MiB 초과 PDF의 실제 표시 및 미저장 초안 보존을 검증한다.

## 1.18.1 IDE 탐색기 너비

`ResizableSidebar`의 IDE 설정은 별도 `harbor.ideExplorerWidth`에 너비를 저장한다. 드래그는 탐색기의 CSS 변수만 변경하고 상위 IDE·터미널 상태를 갱신하지 않는다. 화면에 맞춘 일시적인 CSS 제한은 저장된 선호 너비를 덮어쓰지 않는다. 공통 경계 스타일은 컴포넌트에서 불러와 호스트·다른 PC 연결 모두에 적용한다. 기존 `ide-terminal-switch.browser.test.ts`에서 드래그·키보드·화면 축소와 복원·새 화면의 저장 너비·초기화 및 기존 터미널 DOM·입력·연결 보존을 함께 검증한다.

## 1.18.0 IDE 터미널 유지

PC IDE의 기존 세션은 같은 `TerminalWorkspace` DOM·xterm·WebSocket을 CSS grid로 오른쪽에 배치한다. `singleTerminalId`는 표시만 한 세션으로 제한하고 저장된 분할 tree는 유지한다. 새 AI 대화는 명시적 선택이며 숨길 때 작성 중 초안을 언마운트하지 않는다. `ide-terminal-switch.browser.test.ts`는 전체 앱에서 입력·DOM·연결·분할·새 대화 초안 보존과 불필요한 대화 생성 방지를 검증한다.

1.18.13에서 서버별 Claude Mods 설치 UI·공개 카탈로그·상태/설치 API·설치 프로세스 실행기를 제거했다. 기존 외부 플러그인의 터미널 표시 호환과 내부 사용량/조판 연결 모듈은 유지한다. 사용자 서버의 플러그인 설정이나 파일을 삭제하지 않는다.

사용자 요청에 따라 업데이트는 검증·스테이징 검토·감사 후 main 게시까지 완료한다. 개인 수집 자동화·설정·보고서는 소스 저장소 밖에 유지한다. 실행 중 설치본의 화면 반영과 신규 패키지의 다음 실행 준비는 현재 앱·백엔드 종료 없이 진행하고 각각 구분해 보고한다.

## 세션과 독립적인 보고서 알림

`ReportNotificationsSync`는 로컬 호스트의 인증된 파일 미리보기 API로 `~/.harbor/reports/index.json`을 읽는다. 목록은 최근 200건 이하의 제목·요약·시각·고정 형식 ID만 포함하며 본문은 해당 ID의 JSON 파일을 선택할 때 읽는다. 원본 수집 작업이나 사용자 보고서는 제품 소스·패키지에 포함하지 않는다. 화면이 보일 때 60초 간격과 사용자의 새로고침으로 조회하고, 동일 목록은 상태를 다시 설정하지 않는다. 파일 없음·깨진 JSON·잘린 응답은 마지막 정상 목록을 지우지 않는다.

`report-notices` 스키마는 임의 경로·중복 ID를 거부한다. 보고서를 눌러도 세션 포커스나 입력 API를 호출하지 않으며 `Modal` 안의 Markdown으로 연다. 읽음 상태는 기기별 localStorage에 저장하고 같은 기기의 다른 창에 반영한다. `report-notifications.browser.test.ts`는 격리 Electron에서 새 보고서·본문·표·읽음 복원·불완전 목록·기존 터미널 알림을 검증한다. 실행 중 서버의 기존 파일 API를 사용하므로 프런트엔드 교체로 제공할 수 있으며 앱·백엔드 재시작은 필요 없다.

## 기본 대화 보기의 Claude Mods 보존

`useClaudeModSurface`는 완전한 Claude 입력창과 표준 Mods 경계가 확인되면 대화 표시층의 폭·높이를 본문 영역으로 제한한다. 오른쪽 dock, 좁은 창의 inline pane, AbovePrompt band와 입력창은 원래 xterm에 남으므로 Client 이미지·애니메이션·마우스 좌표를 다시 구현하지 않는다. `terminal-mod-surface`는 저장 기록과 네이티브 출력의 연결을 판정할 때 패널 텍스트를 제외한다. `TerminalNativeFlow`의 `end`·`panels`는 읽기용 투영만 제한하며 원본 버퍼·PTY 크기·입력은 변경하지 않는다. 여러 줄 입력에서도 패널을 유지하며, 패널을 닫거나 승인 화면으로 바뀌면 기존 대화 배치로 복귀한다.

화면 크기는 초기화·resize 때만 측정하고 패널 내용만 갱신될 때는 React의 배치 상태를 다시 설정하지 않는다. `terminal-conversation-mods.browser.test.ts`는 격리 Electron과 합성 기록으로 오른쪽/하단/입력창 위 패널, 클릭의 실제 터미널 셀 좌표, 입력 한 번 전달, 원문 전환, 승인 화면, 애니메이션 중 저장 답변 재렌더 0회를 확인한다. `terminal-mod-surface.test.ts`는 한글과 여러 줄 입력, 원본 버퍼 보존을 검증한다. 별도의 Claude Code 2.1.319에서도 72열·18행을 요청하는 합성 Pane을 열어 100/130/144/160/200열 화면의 실제 경계 인식을 확인했다(격리 설정, 가상 API, 모델 요청 0회). 기존 모바일 패널 숨김 정책은 유지한다. 실제 사용자 세션에 테스트 명령을 입력하거나 실행 중 앱을 재시작하지 않는다.

## 프롬프트 입력 지연 회귀 방지

`terminal-native-ime`는 대화 표시층(z-index 7) 뒤에 있던 xterm 조합 UI(z-index 5)를 조합 중에만 앞에 놓고 실제 투영 커서의 글자 위치에 맞춘다. 원래 textarea와 composition-view를 함께 이동하므로 OS 후보창 위치도 같은 위치를 따른다. 확정·취소·blur·화면 해제 시 원상 복구한다. 입력 데이터를 만들거나 가짜 에코를 추가하지 않는다. 위치 관찰은 조합 중에만 수행한다. `terminal-input-performance.browser.test.ts`는 Chromium IME 이벤트로 `ㅎ → 하 → 한`의 가림·위치·확정 전 미전송·한 번 확정·취소 후 영문 입력을 검증한다. 실제 Windows IME 후보창 자체의 외관은 이 자동 검증 범위에 포함하지 않는다.

추가 실측(Windows, Codex CLI 0.167.0): 기존 사용자의 터미널 대신 격리 CODEX_HOME·가상 모델 서버·합성 0/500턴 기록을 사용했다. Harbor 화면 없이 native PTY 입력→글자 출력은 약 32ms, 실제 TerminalPane/WebSocket/CLI를 연결한 숨김 Electron에서는 키→DOM 약 31ms(그중 마지막 출력→DOM 약 1ms)였다. 대화 길이에 따른 차이는 거의 없었다. 합성 WebSocket 에코의 약 2ms를 실제 CLI 전체 지연으로 보고하지 않는다. [Codex의 paste-burst 설정](https://learn.chatgpt.com/docs/config-file/config-reference)은 끄면 이 실험에서 약 15ms까지 줄지만, Windows 콘솔에서는 bracketed paste가 키 이벤트로 전달될 수 있어 여러 줄 붙여넣기 중 의도치 않은 전송을 확인했다. 따라서 이 설정을 기본값이나 사용자 설정에 적용하지 않았다. 남은 native CLI 지연과 한글 조합 UI의 가림은 별개의 문제다.

`desktop/input-scheduling.cjs`는 앱 초기화 전에 기존 `disable-features` 옵션을 보존하며 `DeferRendererTasksAfterInput`만 추가한다. Chromium의 이 스케줄러 정책은 입력 직후 일부 renderer task를 다음 프레임까지 최대 50ms 미룬다. [Chromium 구현](https://chromium.googlesource.com/chromium/src/+/29ff47d3f212fae17310a613844f36d214cd9400%5E%21/). 격리 Electron에서 키→xterm 입력은 즉시, 서버의 합성 에코도 즉시였지만 WebSocket 메시지 콜백이 약 50ms 늦었다. 동일한 화면에서 해당 기능만 비활성화하면 이 대기가 사라진다. 브라우저 전체 보안·샌드박스·GPU 옵션을 끄는 수정은 아니다. 실행 중인 앱에는 새로고침만으로 적용되지 않는다.

`TerminalNativeFlow`는 `.xterm-screen` 높이를 최초 한 번 읽고 이후 `ResizeObserver` 크기를 사용한다. 매 입력 후 동기 geometry 조회를 하지 않는다. 완료 답변은 text와 renderer가 같으면 재사용하고, 일반 원문은 절대 행 번호 기준 64행 묶음으로 비교하여 변경된 묶음만 React가 다시 처리한다. 모든 행의 DOM은 유지하여 연속 선택·복사·이전 기록 읽기를 보존한다. `NativeFlowFrame`은 실제 bracketed-paste 모드도 전달한다. `nativeChrome`은 긴 Codex 입력의 실제 커서·wrap을 따라가며, 수동 배치된 들여쓰기 행은 알려진 하단 상태줄까지 확인한다. 입력 모드·커서 근거가 없거나 승인 대기이면 원문 보존 경로를 유지한다.

`terminal-native-row.css`는 마지막 ANSI 배경색을 행 오른쪽 끝까지 확장한다. 한글·이모지가 xterm 셀 폭보다 좁은 글꼴로 표시되어도 줄마다 배경 끝이 달라지지 않는다. 배경용 생성 텍스트는 복사 문자열에 포함하지 않는다.

`terminal-input-performance.browser.test.ts`는 실제 TerminalPane·WebSocket·xterm 경로에서 합성 80턴/원문 5,000줄과 완료 답변·긴 한글 입력을 검사한다. 키를 한 번씩만 전달하고 저장 기록 및 완료 답변의 Markdown 재렌더가 0회인지 확인하며, 키→출력 도착→파싱→DOM 시간을 브라우저의 같은 시계로 기록한다. 숨긴 격리 Electron의 수치를 실제 SSH 왕복 시간이나 사용자의 전경 창 측정으로 설명하지 않는다. `terminal-native-flow.browser`는 geometry 재조회 없음·긴 원문 셀 재읽기 없음·선택 보존을, `terminal-native-row.browser`는 실제 터미널 폭에서 한글 배경 끝·복사·커서를 검사한다. 추가 회귀 검사는 native-chrome/transcript-boundary, conversation-pane/conversation, conversation-pagination, completion-refresh이다.

클라이언트와 desktop 시작 파일만 현재 설치에 반영할 경우 기존 index·시작 파일을 비공개 폴더에 백업하고 해시 자산을 추가한다. 실행 중 백엔드와 사용자 터미널은 유지한다. Ctrl+R은 화면·배경 수정을, 앱 완전 종료 후 재실행은 입력 후 task 지연 수정을 적용한다. 코드 수정·로컬 설치 반영·Git 게시·앱 재실행은 각각 구분해서 보고한다.

## 1.17.0 작업 중 표시와 CLI 작업 로그

실행 중 차례를 그리는 방법은 2.0.103에서 바뀌었다(위 "실행 중 차례의 화면"). 아래는 하단 CLI 영역 찾기와 끝난 차례의 표시에 여전히 해당한다.

Claude Code 2.1.3xx와 Codex 0.16x는 기본으로 대체 화면(전체 화면)을 쓰므로 xterm에는 화면 한 장만 남는다. 1.16.x는 이 화면을 저장 기록과 문자열로 맞춰 이어 붙였고, 표로 끝나는 답변이나 긴 작업에서 맞추기에 실패하면 화면 전체가 "칸"처럼 붙고 현재 턴 앞부분이 사라졌다. `terminal-native-chrome.ts`는 하단의 CLI 영역만 찾는다. Claude는 맨 아래 실선 묶음(입력창 위·아래 줄 또는 승인 상자 윗줄)과 바로 위 진행 표시·할 일 줄, Codex는 바닥 근처 `›` 입력줄과 상태줄이다. `liveTranscriptLayout`은 진행 중 턴을 포함한 모든 턴을 기록에서 그리고, 마지막 저장 텍스트(또는 현재 질문·직전 완료 답변) 이후의 화면 행과 하단 영역만 네이티브로 남긴다. 아무것도 맞지 않으면 최신 블록부터 보여준다. 하단 영역을 찾지 못하거나 프레임 없는(Codex형) 선택지가 승인 대기 중이면 기존 `transcriptBoundary`로 화면 전체를 유지한다. 실제 녹화 화면으로 만든 `terminal-native-chrome.test.ts`를 CLI 화면이 바뀔 때 갱신한다.

`TerminalNativeFlow`는 `{start, split}`을 받아 `[start, split)` 행을 실행 중 턴의 **작업 중** 묶음 안(`workTarget` portal)에, 나머지를 맨 아래에 그린다. 묶음을 접으면 두 부분이 함께 숨는다. 갱신은 키 입력 직후 250ms 동안 microtask로 즉시, 그 밖의 출력은 40ms 묶음으로 처리하며 RAF에 의존하지 않는다. 예약된 묶음을 새 출력으로 취소하면 갱신이 영구히 멈추므로 앞당기기만 한다. `nativeRow`는 셀 객체를 재사용하고 JSON 대신 문자열 키로 run을 합친다(모바일 공유). 대화 화면이 덮은 `TerminalRich`(`covered`)는 출력마다 재배치하지 않고 새 완료 답변의 높이 측정·`/rich/:id/layout` 응답만 유지한다. 예약 행의 완료 답변은 `renderNativeAnswer`가 Markdown으로 즉시 조판한다. 실행 중이고 화면에 `esc to interrupt`가 있거나 상태가 working/waiting이면 2초마다 기록을 다시 읽는다. 완료된 묶음은 펼칠 때만 내용을 렌더링한다.

`transcript-steps.ts`는 저장 순서를 바꾸지 않고 도구 호출과 결과를 `toolUseId`(구버전은 발생 순서)로 묶는다. `TranscriptWork.tsx`는 `Update(파일)`·`Bash(명령)` 머리줄과 한 줄 결과를 summary에 두고, 접힌 단계는 본문을 DOM에 남기지 않는다. 접힌 `<details>`의 숨은 내용은 스크롤 뒤 선택 문자열에 섞일 수 있었다. 서버의 `editResult`는 Claude `toolUseResult.structuredPatch`를 hunk 머리줄이 있는 unified diff(`format: "diff"`)로, 새 파일은 `format: "file"`로 보낸다. 레코드 하나에 도구 결과가 둘 이상이면 적용하지 않는다. 출력은 `AnsiText`가 SGR 색만 살린다. 터미널 작업 묶음 안의 단계는 펼친 상태로, 사이드바 기록 미리보기의 단계는 접힌 상태로 시작한다. 사용자가 직접 펼칠 때만 잘린 원문 첫 페이지를 자동으로 읽는다.

`shared/user-message-origin.ts`는 CLI가 user로 저장했지만 사람이 입력하지 않은 기록을 정확한 표식으로만 분류한다. Claude 2.1.295+의 `origin.kind`(human·voice-call 등은 입력, task-notification·channel·peer·plugin 등은 생성), `<command-name>`·`<local-command-stdout|stderr|caveat>`·`<bash-*>`·`<task-notification>`·`[Request interrupted…]`·`<channel>`·`<system-reminder>`, Harbor 자신의 Codex 동료 봉투가 대상이다. 서버는 `MessageItem.origin`과 표시용 텍스트를 보내고 저장 파일은 바꾸지 않는다. 클라이언트 `userMessageView`는 구버전 서버의 원문 태그에도 같은 분류를 적용한다. 터미널·모바일 대화·IDE 패널은 "나" 대신 명령·알림·메시지 라벨을 쓴다. 알림·채널은 새 턴을 열고 명령 출력·중단은 이전 기록에 붙는다.

`assembleClaudeHistory`는 직접 입력한 프롬프트가 부모 레코드의 턴을 물려받지 않게 한다. 실제 기록은 턴 사이 system 레코드 때문에 대개 끊겼지만, 프롬프트의 부모가 바로 이전 답변이면 모든 턴이 첫 턴으로 합쳐졌다. 작업 항목은 user/assistant 레코드에서만 만든다. Claude Code 2.1.319의 `api-request-blob`은 보낸 요청의 도구 결과 사본을 담는다. `HistoryActivities.previewAll`은 미리보기 용량을 최신 작업부터 배분하되 원문 캐시는 시간순으로 넣어 LRU가 최신 원문을 먼저 버리지 않게 한다.

`ClaudeHistory.read`는 세션 파일 위치를 최대 256개 기억하고 매번 stat으로 확인한다. 사라지면 한 번만 목록을 다시 만든다. 10초 캐시가 끝날 때마다 모든 세션 파일의 앞뒤를 다시 읽지 않는다. SSH 호스트의 읽기 연결은 60초 유휴까지 재사용한다. 실패·시간 초과·`close(hostId)`·설정 변경 시 폐기하고 진행 중 읽기는 `closed` 오류로 끝낸다. 로컬은 요청마다 열고 닫는다.

검증: `terminal-native-chrome`, `terminal-transcript-boundary`, `transcript-steps`, `user-message-origin`, `claude-history*`, `history*` 단위 테스트. 바뀐 구조를 반영한 브라우저 테스트는 `terminal-conversation`, `terminal-conversation-pane`, `terminal-completion-refresh`, `history-preview`이다. 실행 중 턴은 live 묶음, 완료 증명 후에만 done 묶음, 접힌 단계 DOM 없음, 키 입력 중 저장 기록 재렌더 없음, 입력 미전송을 확인한다. `mobile-settings.browser`의 일회용 연결 링크 대기 실패는 1.16.3 HEAD에서도 같아 이번 변경과 무관하다. 별도로 `.cache`의 격리 스크립트로 실제 Claude Code 2.1.319를 실행했다. 별도 `HARBOR_DATA_DIR`·포트·Electron 프로필·`CLAUDE_CONFIG_DIR`·`CODEX_HOME`을 쓰고, 루프백 모의 모델과 그 밖의 HTTP(S)는 닫힌 로컬 프록시 포트로 보냈다. 이 상태에서 합성 장기 대화 재개 → 입력 → 3단계 작업 → 완료를 오프스크린 Electron으로 측정·캡처했다. Harbor 터미널 안에서 실행하는 셸에는 실행 중 Harbor의 `HARBOR_DATA_DIR`·`HARBOR_PORT`·토큰이 상속되므로 격리 실행 전에 모두 제거한다. 실제 Codex를 격리 실행할 때 첫 화면의 Windows 샌드박스 설정 질문에 Enter를 보내면 안 된다. 격리 `CODEX_HOME`이어도 컴퓨터 전체의 CodexSandbox 계정 비밀번호와 방화벽 규칙을 다시 구성한다. `[windows] sandbox = "unelevated"`를 미리 넣거나 Esc로 닫는다. 작업 폴더는 Git 저장소 밖에 둔다.

## 1.16.3 Codex 표시 차이와 완료 조회

`terminal-transcript-boundary`는 저장된 Markdown의 원본과 링크 제목·목록 기호가 바뀐 비교용 텍스트를 함께 확인한다. 목록은 줄 시작의 문법만 정규화하고 본문 하이픈은 유지한다. 코드 안의 링크·목록·잘못된 문법은 임의로 제거하지 않으며, 저장된 원문을 수정하지 않는다. 비교 결과는 메시지 객체별로 캐시하고 기존 최소 일치 길이·완료 증명·반복 질문 보호를 유지한다. `»` 프롬프트도 같은 네이티브 질문으로 인식한다.

Codex `delivery: poll` 경로는 상태가 idle에 머무르거나 조판 블록 알림이 없을 수 있다. 새 네이티브 완료 출력은 기록 재조회 신호로만 사용한다. 자체 완료 증거로 취급하거나 작업/승인을 전송하지 않으며, 기본 폴링도 유지한다. 저장 완료가 출력보다 늦는 경우를 위해 200/1200/3000ms에만 재조회를 예약하며, 진행 중 요청은 기존 큐에서 합친다. 입력·커서·동일 완료 출력마다 조회가 반복되지 않도록 중복을 제거하고 세션 전환 때 초기화한다. 검증은 링크가 있는 최종 답변, 다른 프롬프트 문자, 완료 알림 없는 합성 Codex 화면, 추가 출력 없이 늦게 저장되는 완료 상태와 원래 입력 보존을 포함한다.

현재 Codex 입력줄이 배경을 전혀 보내지 않는 경우 `terminal-native-composer`가 표시용 배경을 보완한다. bracketed-paste 모드와 실제 커서가 있는 프롬프트 및 네이티브 줄바꿈으로 이어진 행만 대상이다. 명시적인 셀 배경이나 반전 색상이 있으면 적용하지 않는다. PTY·버퍼·복사 문자열은 변경하지 않고 테마 색상으로 행 배경만 표시한다.

## 1.16.2 입력 지연·원래 배경·완료 전환

`TerminalNativeFlow`는 `onWriteParsed` 직후 microtask로 화면을 갱신한다. 입력 에코에 고정 지연을 추가하거나 RAF에만 의존하지 않는다. DEC2026 동기 출력은 끝날 때까지 보류한다. `NativeFlowReader`는 공개 marker로 삭제·이동을 추적해 변경되지 않는 normal-buffer 스크롤백만 재사용하며, 현재 화면은 색상만 바뀌어도 다시 읽는다. 초기화·크기 변경·alternate buffer·테마 변경에서는 캐시를 무효화한다. `TerminalConversation`은 기록과 네이티브 경계가 바뀔 때만 저장된 대화를 갱신한다. 입력을 가짜로 에코하거나 PTY 크기·제어권을 바꾸는 최적화는 사용하지 않는다.

`NativeRow`의 배경 레이어는 원래 ANSI 셀 색을 끝 공백·빈 행까지 표시한다. CSS 생성 텍스트를 사용하여 복사 문자열에 패딩을 추가하지 않고, 배경은 행 폭 안에서 잘라 가로 스크롤·줄바꿈을 만들지 않는다. 커서 위치의 패딩도 실제 run의 색을 따른다.

최신 미완료·완료 불명 턴은 저장된 개별 도구 항목으로 바꾸지 않는다. `idle` 자체는 완료 증거가 아니며, 네이티브 완료와 동일 답변의 원문/예약 위치를 확인한 뒤 질문·작업 묶음·최종 답변을 함께 전환한다. Claude의 이미 교체된 예약은 원래 답변 텍스트로 복원해 미완료 내용을 부분 조판하지 않는다. 오래된 완료 정보 없는 기록은 `저장된 작업`으로 묶어 수동으로 읽으며 완료됐다고 표시하지 않는다.

회귀 검증: 실제 xterm/Electron에서 5,000줄 기록의 키 에코 지연·과거 셀 재읽기, 20회 입력 중 저장된 기록의 렌더 횟수, 색상만 변경·스크롤백 제거·전체 화면 전환, 회색 빈 입력 행·한글/이모지·복사, 원문→완료 일괄 전환, 기존 연속 선택·이전 페이지 읽기를 확인한다. SSH 왕복 시간과 클라이언트 표시 지연 측정은 구분한다.

## 1.16.1 통합 터미널과 작업 원문

1.16.0의 위쪽 기록 overlay와 아래쪽 입력 분할을 제거했다. `TerminalConversation`은 전체 영역의 단일 scroller이며 `TranscriptItems`의 저장된 항목 다음에 `TerminalNativeFlow`가 같은 xterm의 현재 출력·입력을 이어 표시한다. 별도 대화 헤더/모드 선택이나 중앙 최대 폭이 없다. 원문 버튼은 같은 CLI의 가공하지 않은 화면을 확인하는 fallback이다. 네이티브 프로세스·socket·PTY 크기·입력 경로를 변경하지 않는다.

`terminal-transcript-boundary.ts`는 현재 질문, 정확히 일치하는 조판 답변, 마지막 답변 원문을 이용해 겹치는 구간만 교체한다. `idle`이 명시된 경우에만 원래 입력칸으로 경계를 줄이며, 알 수 없는 상태/승인 대기에서는 원문을 임의로 없애지 않는다. 선택 또는 과거 읽기 중에는 기록·완료 접기·네이티브 경계를 함께 보존한다. 입력 또는 맨 아래로 이동하면 최신 출력에 합류한다. native DOM은 xterm 공개 buffer/cell API를 읽고 ANSI 색상·넓은 문자·원래 커서를 보존하며, 네이티브 입력은 기존 textarea와 제어권 검사에 맡긴다. 조판이나 읽기만으로 입력/resize를 보내지 않는다.

`TranscriptItems`는 명령·도구·코드 변경·에이전트 작업을 원래 순서의 개별 details로 표시한다. 과거 작업은 완료 증명이 없어도 수동 펼침을 제공한다. 전체 턴의 자동 접기는 기존 명시적 완료 증명을 유지한다. `history-items.ts`는 성공한 도구 결과와 에이전트 결과의 저장된 공개 텍스트를 보존한다. 접기와 더 읽기는 모델 호출이 아닌 DOM 표시와 파일/RPC 읽기이며 요약·토큰 압축을 수행하지 않는다.

`HistoryActivities`는 긴 공개 출력의 원문을 호스트 설정·공급자·native session·항목·원문 해시에 묶는다. 전체 캐시 64MiB/4,096개, TTL 15분이며 preview는 일부만 전송한다. `/api/hosts/:id/history/:threadId/activity/:ref`는 기존 인증을 유지하고 UTF-16 64K 단위로 원문을 반환한다. 만료/퇴거는 명시적 새로고침 오류이고 다른 서버/세션/공급자에서는 같은 ref를 읽지 못한다. 긴 도구를 잘라 없애지 않으며 기존 개별 JSONL 8MiB 및 비정상 단일 항목 2,048 activity 상한은 명시적 안내로 남긴다. 숨겨진 추론·이미지 바이트·알 수 없는 인수는 포함하지 않는다.

회귀 검증은 `terminal-native-flow*`, `terminal-transcript-boundary`, `terminal-conversation*`, `history-preview.browser`, `history-activity`, 기존 history/Claude/mobile/control 테스트를 사용한다. 실제 세션 입력/강제 재시작 없이 격리된 원본 버퍼, 합성 기록, HTTP 서버에서 검증한다.

## 1.16.0 세션 연속성과 대화 읽기

모바일 lease의 renew/release에는 획득한 token을 함께 보낸다. 모바일의 `fresh: true` claim만 새 세대를 만들며, 늦게 도착한 예전 release가 복귀 후 lease를 해제하지 못한다. 동일 대상으로 동시 claim은 합치고, 숨김·세션 변경 중 완료된 claim은 해당 token으로 반환한다. 기존 PC IDE/터미널의 claim 캐시 호환은 유지한다. Safari `pageshow.persisted` 및 온라인 복귀는 현재 snapshot을 받은 뒤 입력을 허용한다. 전송·첨부 완료는 원래 terminal/runtime/native binding과 초안을 확인하며 다른 세션 초안을 바꾸지 않는다. 전송 실패/불확실 입력을 재생하지 않는다.

`TerminalConversation`은 같은 CLI의 읽기 전용 기록을 하나의 DOM에 표시한다. 기본 자동 모드는 완료가 증명된 마지막 턴이고 실제 native 상태가 작업/승인 대기가 아닐 때만 표시한다. 같은 xterm과 PTY 입력을 유지하고 원문 표시를 선택할 수 있다. 네이티브 상태·rich 이벤트로 즉시 갱신하고 활성 화면에서만 30초 fallback을 사용한다. 읽기 전용 RPC idle lease는 60초이며 기존 close/shutdown 정리를 유지한다. 뷰 전환을 이유로 CLI를 재개하거나 writer lock을 건드리지 않는다.

기록 API의 `includeActivity=1`은 선택적인 작업 순서를 반환한다. 기존 `items`는 Q/A 계약을 유지한다. `turnStatus`와 `phase`는 Codex native turn 상태 또는 Claude의 명시적 end_turn/result로만 완료를 증명한다. Claude의 stop_reason=null이나 rich 답변 블록을 턴 완료로 추측하지 않는다. Claude native Stop의 `last_assistant_message`는 SHA-256만 AppState에 전달하고 현재 세션 마지막 답변의 정확한 UTF-8 해시와 일치할 때 보조 증거로 사용한다. 새 입력·도구·실패·세션 전환·continuation은 증거를 무효화하며 디스크에 지속하지 않는다. 클라이언트는 확인한 기존 메시지를 해당 세션 안에서만 기억하고 본문이 변경되면 재사용하지 않는다. 알 수 없는 페이지 접두부를 임의 턴에 합치지 않는다. 도구 기록은 개별 4k, 페이지 200개/96k 문자로 제한하고 이미지 바이트·내부 thinking을 보내지 않는다. 원문 파일은 수정하지 않는다.

`conversation-selection.ts`는 연속 문서 전체의 드래그·휠·경계 스크롤을 처리한다. `TerminalConversation`은 선택 중 최신 응답 갱신과 완료로 인한 접기를 미루되 이전 페이지는 앞에 붙여 읽을 수 있다. `conversation-selection-snapshot.ts`는 기존 DOM 노드를 보존하고 부분 턴 재결합으로 노드가 바뀔 때 메시지 ID·동일한 원문·문자 오프셋으로만 선택을 복원한다. 원문이 다르면 복원하지 않는다. 페이지 커서 반복을 차단하며 새 기록 대기열과 이전 페이지 병합을 분리한다. `richSelectedText`는 중간 질문/답변·작성자 표시를 포함하고 닫힌 작업 details 및 중복 조판 조각을 제외한다. native canvas와 DOM 사이를 좌표로 이어 붙이지 않는다. `TerminalTypeset`은 `onWriteParsed`도 구독하여 화면 이동 없이 조판 위치를 갱신한다.

HTTP 응답은 `serializeHistoryDetailForRead`가 Q/A를 `items`에 한 번만 담고 `activity`와 `${kind}:${id}` 순서의 `timelineIds`로 작업 순서를 전달한다. 내부 reader의 timeline 배열을 그대로 JSON 직렬화하면 큰 답변을 두 번 보내게 되므로 새 경로도 이 serializer를 사용한다. 클라이언트 `expandTimeline`은 compact 응답과 이전 full timeline 응답을 모두 읽는다.

회귀 테스트: `history-preview.browser.test.ts`, `history-turns.test.ts`, `conversation-turns.test.ts`, `conversation-selection.browser.test.ts`, `terminal-conversation.browser.test.ts`, `mobile-control.browser.test.ts`, `mobile.browser.test.ts`, `terminal-control.test.ts`, `history.test.ts`, `claude-history.test.ts`, `claude-history-large.test.ts`, `mobile-conversation.test.ts`. 합성 파일·자체 HTTP 서버·숨긴 Electron 프로필만 사용한다. 실제 PC/iPhone 야간 네트워크 지속 검증과 격리 테스트 통과를 구분해 보고한다. 백엔드와 모바일 클라이언트 변경은 함께 배포하고 실제 사용자 프로세스는 강제 종료하지 않는다.

## 현재 기준

- 저장소: https://github.com/kimjongjip/Harbor.git
- 배포 기준: main. 사용자의 `Update-Harbor.cmd`는 현재 체크아웃의 upstream을 `git pull --ff-only`로 받는다. 일반 사용자는 기본 main을 유지한다.
- 버전: package.json이 제품 버전이며 1.0.0부터 공개 버전을 관리한다. CHANGELOG에 변경 사항을 기록한다.
- Windows x64 소스 설치가 현재 배포 방식이다. 1.12.0부터 실행 중인 PC에 접속하는 개인용 모바일 PWA를 제공한다. 자동 설치형 EXE, 코드 서명, 자동 업데이트, 독립 서버 런타임은 아직 제공하지 않는다.
- 제품 이름 Harbor는 '항구'라는 뜻이다. 여러 서버·세션이 모이는 작업 공간이라는 설명을 사용한다. 최초 작명 당시의 결정 근거는 확인되지 않았다.

## 개발 환경과 수정

1.15.4의 `ClaudeHistory.read`는 전체 JSONL 크기를 이유로 거부하거나 전체 파일을 메모리에 읽지 않는다. `claude-history-pages.ts`가 256KiB 단위로 뒤에서 읽고, 페이지 탐색과 개별 항목 크기를 제한한다. 원본 바이트를 합친 뒤 UTF-8을 해석하며, 파일 경계의 fingerprint와 고정된 읽기 끝 위치를 포함한 커서로 추가 기록 중에도 이전 페이지를 읽는다. 변경된 파일은 재조회하도록 안내한다. 개별 항목이 8MiB를 넘으면 원본을 보존하고 `HistoryDetail.notice`를 터미널·모바일·IDE까지 전달한다. 이전 페이지의 중복 ID가 이미 읽은 최신 내용을 덮어쓰면 안 된다.

창은 작업 중인 대화의 최신 페이지를 2초마다 다시 읽는다. 그때마다 최대 8MiB를 읽고 해석하지 않도록 `ClaudeHistory`는 최신 페이지의 줄에서 쓰는 것만 기억하고(`Line`, `Recent`), 다음에는 마지막 온전한 줄 뒤에 붙은 부분만 읽는다. 그 줄 끝의 256바이트가 그 자리에 그대로 없거나 파일이 자라지 않고 바뀌었으면 페이지 전체를 다시 읽는다. 1분 동안 읽지 않거나 호스트를 닫으면 버린다. 뒤에 덧붙이기만 하는 파일에서는 전체를 다시 읽은 것과 답이 같고, `claude-history-large.test.ts`가 둘을 비교한다. 이미 있던 줄을 같은 길이로 고쳐 쓰는 것은 대화가 열려 있는 동안 알아보지 못한다. 그렇게 하는 CLI는 아직 보지 못했다.

화면과 서버 버전이 다른 업데이트 중에는 구버전의 정확한 Claude 16MB 제한 오류만 호환 처리한다. 해당 대화의 자동 재요청과 오류 배너를 중단하고 읽은 내용을 보존하되 수동 재시도는 허용한다. 다른 인증·연결·파일 오류까지 숨기지 않는다. 화면 적용만으로 실행 중인 구버전 서버의 기록 읽기 제한이 제거됐다고 보고하지 않는다.

모바일의 보내기는 모든 호스트에서(2.0.88부터, 이전에는 로컬 Windows AI만) `MobileGateway`가 붙여넣기와 Enter를 하나의 요청 영수증으로 처리한다. 간격 중 중복 요청은 같은 완료 결과를 기다리고 다른 입력은 거절한다. Enter마다 직전에 runtime·native session·기기 등록·제어권을 다시 확인하며, 일부만 전송된 실패를 자동으로 재실행하지 않는다. 실행 중인 백엔드에 파일 교체만으로 적용되지 않으므로 설치본 갱신과 실제 재시작 상태를 구분해 보고한다.

1.15.3의 기기 전환 수정은 `TerminalPane`에서 제어 상태와 입력·크기 조정을 연결한다. 제어권 거절을 포함한 Harbor WebSocket 오류를 PTY 출력처럼 `term.write`하지 않는다. 기존 제어 API의 명시적 인계와 서버 검증을 유지하고 거절된 키는 재생하지 않는다. `terminal-handoff.browser.test.ts`는 실제 제어권 객체와 합성 WebSocket으로 휴대폰 소유·PC 인계·출력 보존을 검증한다.

Mods의 dock은 PTY 전체 폭과 다른 `viewport.columns`를 보낼 수 있다. `TerminalTypeset`은 현재 화면 높이에 맞고 PTY 폭 이하인 본문 폭도 예약 마커가 생기기 전에 측정해야 한다. 폭이 다르다는 이유로 측정을 건너뛰면 높이 응답을 받지 못한 Claude가 계속 원문으로 표시된다. `terminal-rich-mods.browser.test.ts`에서 패널 열기·닫기와 영역 보존을 확인한다. 조판 선택 스크롤은 `rich-selection-scroll.ts`가 같은 답변 DOM의 읽기 위치를 움직이며 PTY 입력을 만들지 않는다. `rich-selection-scroll.browser.test.ts`에서 마우스를 누른 채 휠·경계 이동·새 출력 중 선택 보존을 검증한다.

1.15.2의 모바일 Mods 숨김은 `mobile/claude-mod-panels.ts`와 `MobileTerminalRich`의 클라이언트 표시 단계에서만 수행한다. 실제 Claude Code 2.1.295의 격리된 dock/inline/AbovePrompt 화면에서 확인한 표준 패널 경계와 입력창을 함께 검증한다. 원본 xterm 버퍼·PTY 입력·resize·데스크톱 출력은 변경하지 않는다. 불완전한 프레임·승인 대기·알 수 없는 레이아웃은 원본을 유지하며, frozen 화면에는 원본과 잘라 표시할 행을 함께 보존한다. `mobile-mod-panels.test.ts`와 `mobile-mods.browser.test.ts`로 Unicode·패널 인식·원본 복귀·원본 버퍼 보존을 검증한다.

1.14.0의 PC IDE는 기존 Harbor 사이드바를 숨기고 탐색기·Monaco·오른쪽 AI 대화·접는 터미널 dock을 구성한다. TerminalWorkspace는 모드/패널 전환 중 재마운트하지 않는다. 모바일 entry는 그대로다. EditorFiles의 root는 실제 `~`이며 cwd는 문맥 메타데이터다. cd만으로 저장 바인딩을 깨지 않지만 host/runtime/native session 교체는 계속 검증한다. UTF-8/UTF-16 BOM과 명시적 CP949는 원래 바이트 형식을 유지하고 손실 인코딩은 거절한다. `iconv-lite`는 고정된 직접 의존성이다.

1.15.0부터 IDE AI는 `IdeChats`와 `/api/ide-chat`, paired desktop의 `/desktop-api/ide-chat`를 사용한다. 기존 PTY 기반 `IdeConversations`는 호환 테스트용 코드이며 production index에 마운트하지 않는다. Codex는 Hub app-server의 thread/start·resume·turn/start·approval, Claude는 고정된 `@anthropic-ai/claude-agent-sdk/core`와 설치된 CLI로 실행한다. SSH Claude는 PTY 없는 전용 exec 채널을 사용하며 로컬 환경변수/인증을 원격으로 복사하지 않는다. 서버의 기존 로그인·설정을 사용한다.

새 대화 생성은 첫 전송 때만 한다. 읽기 전후 및 실행 직전 기기 권한·runtime·네이티브 ID를 확인한다. 1.15.1부터 열린 CLI는 `IdeLiveChats`로 기록·상태를 연결하며 Hub/SDK로 다시 시작하지 않는다. 기존 프로세스에는 Codex FIFO 또는 실제 활성 Claude 채널로만 전송하고 PTY fallback을 제공하지 않는다. 같은 native ID의 두 번째 writer는 계속 금지한다. 기존 CLI 승인·중단은 해당 터미널에 남긴다.

관리형 메시지는 직렬화와 요청 ID 영수증으로 중복을 막으며 raw terminal 제어권과 분리한다. live 연결의 입력은 반대로 원래 터미널 제어권을 검증한다. 읽기·연결은 제어권을 가져오지 않으며 모바일 kind는 IDE API에 접근할 수 없다. 실행 승인은 Codex on-request와 Claude default를 유지한다. 기록 목록에는 appServer 생성 기록도 포함한다. Harbor 재시작 뒤에는 원래 네이티브 기록에서 재개한다. 메모리 초안과 실행 중 관리형 엔진을 독립 데몬으로 설명하지 않는다.

MarkdownReading은 .md 기본 읽기/원문/나란히 보기, 목차·확대·문서 기준 상대경로를 제공한다. Monaco 모델과 충돌 검사를 재사용하고 저장 전 내용도 미리 본다. 로컬 Markdown은 기존 안전한 이미지/링크 경로를 사용한다. paired desktop은 로컬 API 토큰에 의존하지 않는 RemoteMarkdown을 주입했다(1.18.22에서 제거, 다른 PC도 호스트와 같은 화면을 사용한다). 문서 본문의 HTML은 실행하지 않는다. 원격 이미지는 아직 설명으로만 표시한다.

추가 회귀 검사: `ide-chat*.test.ts`, `ide-chat.browser.test.ts`, `ide.browser.test.ts`, `remote-desktop.browser.test.ts`와 기존 editor/mobile/control 검사. SDK·SSH·AI는 합성 런타임을 기본으로 사용하며 실제 사용자 세션에 테스트 질문을 보내지 않는다. 프로토콜 초기화만 검증할 때도 모델 prompt를 보내지 않는다. Windows CLI는 npm cmd/ps1 셸 문자열 실행 대신 실제 executable/cli.js 경로를 찾는다. 파일 테스트의 `~`는 반드시 격리된 임시 홈에 매핑한다.

1.13.0은 PC IDE와 paired desktop을 추가한다. Vite 입력은 기존 main/mobile과 `remote-desktop/index.html`이며 gateway의 `/desktop/`에서 제공한다. Monaco는 IDE 클릭 시만 불러오고 모바일 entry에는 포함하지 않는다. `/desktop-api/editor`는 기기 kind=desktop 및 작업 폴더 범위·저장 버전·세션 바인딩을 검증한다. 서버 발급 invite에 기기 종류를 넣고 클라이언트가 모바일 권한을 PC로 올릴 수 없게 한다. 원격 세션 생성/종료·호스트 관리 API는 제공하지 않는다.

protocol 4는 기기별 state projection과 terminal control lease를 추가한다. 30초 소유권을 10초마다 갱신하고, native session/runtime 변경·기기 폐기 시 무효화한다. 소유권 비밀값은 state에 내보내지 않으며 input·resize·파일 저장·인용에서 확인한다. 구 모바일 호환 입력은 소유자 없을 때만 허용하며 PC raw 입력/저장은 lease가 필수다. 화면은 기존 snapshot+구독 세대+큐 순서로 복원한다. 아직 offset resume 또는 독립 데몬이 구현된 것으로 설명하지 않는다.

TailscaleSetup은 로컬 인증된 `/api/mobile/setup`에만 연결한다. install/login은 사용자 버튼에서만 시작하며 고정 실행 파일·인수만 허용한다. 테스트에는 fake executor를 쓰고 개발 검증 중 실제 설치·재로그인·Serve/Funnel 설정 변경을 하지 않는다. 새 사용자는 상단 연결 설정의 설치/로그인 단계로 준비한다.

변경 검증: `editor-files`, `terminal-control`, `tailscale-setup`, `mobile-gateway` 서버 테스트와 `ide`, `ide.browser`, `remote-desktop.browser`, `tailscale-setup.browser`, `mobile.browser` 클라이언트 테스트를 실행한다. 브라우저 테스트는 격리된 숨김 Electron·가상 터미널·임시 프로젝트를 사용한다. 원격 PC 검증 전 최신 dist를 빌드하고 테스트 실행 중 dist를 덮어쓰지 않는다. 기존 preview/완료 알림 회귀 검사도 유지한다.

1.12.8의 모바일 protocol 3은 인증된 `GET /mobile-api/terminals/:id/preview`를 제공한다. runtime·terminal·native session을 읽기 전후 검증하고 기기 해제도 다시 확인한다. 기기당 1개·전체 2개의 동시 snapshot, 8초 응답 제한, 2백만 글자 제한이며 실제 읽기가 끝나기 전 동시성 슬롯을 반환하지 않는다. UI는 목록의 한 후보·터치/포커스 대상을 준비하고 새 대상이면 이전 fetch를 취소한다. 준비된 화면은 15초 후 폐기하고 화면 출력만 사용한다. 별도 읽기가 기존 WS 구독을 교체하지 않으며, 미리보기 응답이 늦어도 최신 snapshot을 덮지 않는다. 입력 허용은 항상 실시간 snapshot 완료 기준이다. `mobile-preloader.test.ts`, `mobile-preview.test.ts`, `mobile.browser.test.ts`에서 경합·취소·인증·읽기 전용 미리보기와 기존 전환/스크롤을 검증한다.

답변 완료 알림은 `MobileCompletions`가 Codex `turn/completed(status=completed)`와 Claude `Stop`을 받는다. 단순 working→idle 추정은 사용하지 않는다. Claude Stop은 600ms 동안 Harbor continuation/도구 재개·실패·현재 세션을 확인하고 보류된 알림을 취소한다. 완료 식별자를 제한된 메모리에서 중복 제거하고 Web Push의 tag도 동일 완료에 맞춘다. `MobileAccess`는 등록한 각 기기에만 일반 문구·세션 링크를 전송한다. GET push는 해당 기기의 등록·최근 전송 상태만 반환하며 만료 응답이 새 구독을 삭제하지 않게 endpoint를 재검증한다. 푸시 서비스 수락과 실제 iPhone 표시를 혼동하지 않는다. 알림 설정·테스트는 사용자 클릭에서 권한 요청을 시작한다. `mobile-completion`, `mobile-notifications`, `mobile-worker` 테스트와 모바일 브라우저 검증은 모의 푸시를 사용하며 실제 기기 검증을 대체하지 않는다.

1.12.4의 `/mobile-api/terminals/:id/conversation`은 `MobileConversations`에서 현재 terminal/host/provider/session 연결을 조회 전후 검증한다. 휴대폰이 임의 host·파일·제공자를 지정할 수 없으며 기존 읽기 전용 History/ClaudeHistory를 사용하고 CLI resume/write는 하지 않는다. 동시 동일 페이지 요청을 병합하고 전체 읽기 동시성을 제한한다. `MobileConversation`은 겹치는 페이지를 메시지 ID로 합치며 위쪽 스크롤로 이전 페이지를 불러오고 DOM 기준 위치를 보존한다. 사용자 텍스트는 일반 문자열로, AI 답변은 Markdown으로 표시한다. 구버전 404는 질문을 추정하지 않고 기존 답변과 업데이트 안내로 처리한다. `mobile-conversation.test.ts`(서버/클라이언트), `mobile.browser.test.ts`에서 세션 교체·인증·읽기 순서·중복·스크롤·구버전 호환성을 확인한다. 터미널의 조판 흐름은 휴대폰 폭으로 제한하고 끝의 빈 셀만 제거하며 이전 출력은 버튼 없이 펼친다.

모바일은 `MobileGateway`의 별도 루프백 listener와 `MobileAccess` 기기 등록으로 제공한다. 기존 `/api/bootstrap` 토큰을 모바일에 전달하지 않는다. 4318만 Tailscale Serve 또는 명시적으로 선택한 Funnel에 연결하며 모바일은 저장한 HTTPS Host/Origin, HttpOnly Secure 쿠키, 변경 요청 헤더로 인증한다. 일회용 링크는 10분·기기 쿠키는 90일, 저장소에는 토큰 해시만 기록한다. VAPID 개인키·기기 구독을 포함한 `mobile-access.json`은 기존 비공개 데이터 폴더에만 저장하고 Git/패키지에 포함하지 않는다. 손상된 설정은 모바일만 비활성화하고 PC 서버 시작은 유지한다.

1.12.6의 `mode=private|funnel`은 기존 설정에서 private로 이행한다. Funnel 헤더는 명시적 funnel 모드에서만 HTTP/WS에 허용하며 기존 인증을 생략하지 않는다. 같은 origin의 방식 변경은 기기 등록을 유지한다. 유효한 일회용 코드는 공개 망의 잘못된 시도로 전역 등록이 잠기는 것을 피하도록 별도 허용하며 재사용·만료는 계속 거부한다. `MobileNetwork`는 desktop 토큰으로 보호된 `/api/mobile/network`에서만 사용한다. 고정된 execFile 인자, 숨김 프로세스, 제한 시간으로 PC 노드 주소와 실제 프록시 상태를 확인한다. HTTPS 443 루트가 비어 있거나 같은 모바일 루트 하나만 가리킬 때만 serve/funnel을 전환한다. 다른 서비스·하위 경로·포워딩이 있으면 변경하지 않는다. 자동 실행·앱 시작 시 공개 설정 변경은 없고, 설정 저장과 CLI 변경은 직렬화한다. 다른 포트·전역 reset은 다루지 않는다. 최초 계정 허용은 공식 Tailscale 링크로 안내한다. 구버전 백엔드에는 mode/API를 보내지 않고 정상 재실행을 안내한다.

`mobile-network.test.ts`, `mobile-funnel.test.ts`, `mobile-settings.browser.test.ts`는 CLI 대역과 격리된 게이트웨이·브라우저만 사용한다. 실제 사용자 Tailscale 설정이나 사용자 터미널을 테스트로 변경하지 않는다. 설치본 갱신과 실행 중 백엔드 갱신은 구분하며 옛 백엔드에 먼저 Funnel을 활성화하지 않는다.

Vite는 `index.html`과 `mobile/index.html`을 함께 빌드한다. 모바일 server는 빌드된 `dist/client/mobile`, 해시 assets/fonts만 제공한다. 개발 중에도 `npm run build` 후 모바일 서버에서 최신 산출물을 확인한다. 1.12.7부터 Service Worker는 **공개 앱 셸 HTML·JS·CSS·정적 리소스만** 캐시하며 API·대화·터미널 데이터·토큰은 저장하지 않는다. `scripts/set-version.mjs`는 Worker 캐시 버전도 갱신한다. 설치 시 HTML과 참조 파일이 모두 준비된 뒤 활성화하며 네트워크 없이 재시작할 때 앱 셸을 표시한다. 모바일 입력은 runtime/terminal/native-session/request ID에 묶고 불명확한 입력을 자동 재생하지 않는다. 모바일 WebSocket은 구독만 허용하며 PTY 크기를 변경하지 않는다. 파일은 동시 2건, 개별 임시 이름으로 업로드한다. 2.0.80부터 8MB 조각으로 보내 크기 제한이 없다(이전 화면용 한 번에 보내는 경로는 32MB).

1.12.7: `/assets`의 공개 파일만 Brotli/gzip 압축·immutable 캐시, `/fonts`는 하루 캐시한다. HTML·Worker·API는 HTTP no-store를 유지한다. 휴대폰은 OS 기본 글꼴을 사용한다. 모바일 WebSocket의 permessage-deflate는 no-context-takeover·동시 압축 2개·level 3으로 제한한다. `state.protocol=2`를 확인한 클라이언트만 열린 연결을 재사용하며 `subscriptionId`로 이전 구독의 지연 프레임을 제외한다. 서버는 새 구독으로 이전 대기 snapshot을 대체하고 완료·오류를 세대별로 확인한다. 최초 상태는 인증된 WebSocket에서 받아 별도 HTTP 요청을 줄인다. `MobileScreenCache`는 runtime/terminal/native session 키와 크기 제한을 갖는 메모리 전용 미리보기이며 입력 가능 여부는 항상 최신 snapshot으로 결정한다. 구버전 서버는 기존 새 연결 방식을 사용한다.

성능 회귀 검증: `mobile-performance.test.ts`(정적 압축·API 비저장·구독 전환), `mobile-screen-cache.test.ts`(메모리 한도·대화 분리), `mobile-worker.test.ts`(공개 셸만 오프라인), `mobile.browser.test.ts`(열린 연결 재사용·최신 응답 지연 중 미리보기와 입력 차단). 로컬 캐시 화면 표시 시간과 실제 인터넷 최초 접속 시간은 구분해서 보고한다.

1.12.3의 `MobileTerminalRich`는 xterm의 로컬 버퍼를 모바일 문서 흐름으로 표시한다. `terminal-flow.ts`는 `richFragments`로 검증한 예약을 답변 하나로 치환하고 나머지는 공개 cell API로 색·공백·한글을 유지한다. 인증된 `/mobile-api/terminals/:id/answers` 원문만 Markdown으로 렌더링한다. 답변은 자연스러운 전체 높이이며 이후 네이티브 상태·입력줄도 그 아래로 이동한다. 1.12.2의 고정 높이 overlay+overflow:hidden은 긴 답변을 잘랐으므로 재사용하지 않는다. 1.12.5부터 조판 없는 작업 화면도 이 흐름을 사용한다. PC 레이아웃 ACK·PTY resize·ANSI 수정은 하지 않는다. 원문 조회는 겹치지 않는 5초 간격·전환 취소·대화 ID 확인을 사용한다. 재연결 중 마지막 표시를 유지하고 replay 중간 상태를 읽기 화면에 반영하지 않는다. `mobile-flow.test.ts`는 한글·색·반전·예약 사이 출력 보존을, `mobile.browser.test.ts`는 PC 예약보다 긴 답변의 마지막 문장과 이후 네이티브 상태 위치·스크롤·재연결을 검증한다.

1.12.5: 모든 네이티브 행을 휴대폰 폭으로 줄바꿈하며 순수 가로선만 CSS 한 줄로 표시한다. `onWriteParsed` 기반 갱신을 묶고 DEC 2026 동기화 출력 중간 화면은 건너뛴다. 위쪽 휠·터치를 받으면 브라우저 스크롤 전에 따라가기를 해제하고 현재 버퍼를 읽기용으로 보존한다. 소스 xterm은 출력을 계속 받지만 CLI의 전체 화면 재그리기가 보존된 내용을 덮지 않는다. 최신 이동은 보존을 해제한다. DOM 전환 후 Chromium의 연속 휠 대상 유지 문제를 피하려고 세로 휠은 이 읽기 영역의 scrollBy로 처리하며 터치는 브라우저 관성 스크롤을 유지한다. 최상단의 `MobileConversation`은 같은 스크롤 영역에 저장된 질문·답변을 붙이고 삽입 높이만큼 위치를 보정한다. 현재 조판 답변과 원문이 일치하면 그 이전까지만 표시하고, 일치 기준이 없으면 저장 기록과 현재 터미널의 경계를 표시한다. 실제 과거 native 도구 로그를 저장 대화에서 추정하지 않는다. 회귀 테스트는 조판 없는 코드·긴 경로·구분선·연속 전체 화면 재그리기 중 실제 연속 휠·터치 이동·보존 내용·최신 복귀·기록 페이지 연결을 포함한다.

`npx.cmd tsx --test src/server/mobile-gateway.test.ts src/client/mobile.browser.test.ts`로 인증·해제·재접속·순서·중복 방지·질문·파일·모바일 화면을 검증한다. 브라우저 테스트는 먼저 `npm run build`하고 실행한다. 별도 데이터·루프백 프록시·Electron 프로필·합성 출력만 사용한다. 이 테스트가 실제 Tailscale 망이나 iOS Safari/푸시 검증을 대신하지 않는다. 사용자 확인 순서는 [모바일 사용 안내](mobile-guide.md), 후속 범위는 [개발 계획](mobile-and-orca-plan.md)을 따른다.

1.12.2의 `mobile/terminal-viewport.ts`는 단일 외부 scroller를 xterm의 로컬 버퍼 행과 픽셀 위치에 연결한다. xterm의 PC 행·열은 유지하고 가상 높이와 `scrollToLine`만 조정한다. 화면 아래 미사용 빈 행을 제외하며 최신 위치 따라가기/읽기 위치 보존을 구분한다. 재접속 복원 동안 스크롤 상태 변경을 막고 원래 위치를 복구한다. 터치·휠은 네이티브 브라우저 스크롤로 처리하고 CLI 키 입력이나 원격 resize를 만들지 않는다. `visualViewport`는 키보드 높이·offset에만 사용한다. 테스트에는 긴 버퍼의 최초 하단 위치·휠·새 출력·재접속·새로고침·세션별 초안·검색·모의 키보드 크기 변경을 포함한다. 모의 visualViewport 검증을 실제 iPhone 키보드 검증으로 보고하지 않는다.

1.10.8의 `BackendSupervisor`는 데스크톱이 직접 실행한 자식의 exit 이벤트를 확인했을 때만 재실행한다. HTTP 응답 지연을 이유로 살아 있는 백엔드를 죽이지 않으며, 처음부터 별도로 실행된 웹 백엔드는 소유하지 않는다. 2분 안에 1·2·5초 대기로 최대 세 번 시도하고 실패 시 사용자 **연결 복구**를 제공한다. 정상 종료·초기 실행·복구 중의 중복 exit와 늦게 도착한 이전 자식 이벤트를 구분한다. 앱 종료 중에는 새 프로세스를 만들지 않는다. 프런트엔드에는 제한된 상태 조회·알림·복구 IPC만 노출하며 기존 trustedWindow 검사를 유지한다.

`runtime-events.jsonl`은 30초마다 숫자 메모리 사용량을 기록하고 `uncaughtExceptionMonitor`로 예외 종류와 server.mjs/node 내 위치만 남긴다. 정상 종료 요청과 process exit도 구분한다. 예외를 소비하지 않고 Node의 기본 종료를 유지하며 Error 원문·환경 변수·argv는 직렬화하지 않는다. `desktop-events.jsonl`의 실제 exit code/signal과 합쳐 OS 종료·치명적 오류·정상 종료를 구분한다. 로그는 각각 256KB·128KB 수준으로 제한한다. 기존 1.10.5에서 확인된 프로세스 소멸의 최초 트리거까지 해결됐다고 주장하지 않는다.

`npx.cmd tsx --test src/server/backend-supervisor.test.ts src/server/runtime-diagnostics.test.ts src/server/backend-recovery.browser.test.ts`로 별도 Electron 프로필·합성 HTTP 백엔드의 종료·같은 창 유지·반복 재시도 제한·수동 복구·정상 종료 시 재생성 방지 및 오류 로그의 비밀값 제외를 검증한다. 기존 사용자 앱과 SSH 작업을 종료해 테스트하지 않는다.

처음에는 사용자 안내의 Setup을 사용하거나 Node.js 24가 있는 개발 환경에서 `npm ci`를 실행한다. Setup이 설치한 Node를 현재 PowerShell에서 쓰려면:

```powershell
$env:PATH = "$(Join-Path $PWD '.runtime\node-v24.22.3-win-x64');$env:PATH"
```

이후 `node`, `npm.cmd`를 사용할 수 있다. Node 버전·해시를 올릴 때는 Setup과 데스크톱 런처의 경로도 함께 변경하고 새 클론에서 검증한다.

2.0.47에서 고정 Node를 24.15.0에서 24.22.3으로 올렸다. 24.15.0의 libuv는 Windows에서 TCP 연결마다 `uv__is_fast_loopback_fail_supported()`가 크기를 초기화하지 않은 `OSVERSIONINFOW`로 `RtlGetVersion`을 호출했다(libuv #5106, 수정 #5107, Node 24.16부터 포함). Windows가 남은 값을 확장 구조체 크기로 읽으면 스택 쿠키까지 덮어써 백엔드가 stderr·WER·runtime-events 기록 없이 0xC0000409로 끝났다. 원격 CLI의 훅·MCP·실행 보고는 매번 백엔드에서 127.0.0.1 bridge로 새 연결을 열기 때문에, SSH AI 세션이 많을수록 자주 발생했다(하루 3~4회). 앱 내 업데이트는 새 소스의 `Setup-Harbor.ps1`이 고정 버전을 받아 해시를 확인하므로 다른 PC도 업데이트 시 새 Node로 바뀐다. `Start-Harbor-Desktop.ps1`은 Setup을 다시 실행하지 않은 소스 설치를 위해 기존 24.15.0 폴더로 대체 실행하며, `Update-Harbor.ps1`은 버전과 무관하게 `.runtime\node-v*-win-x64\node.exe`로 실행 중 여부를 확인한다.

1. `git status`와 `git fetch origin`으로 현재 변경 및 원격을 확인한다.
2. `git switch main`, `git pull --ff-only` 후 필요하면 작업 브랜치를 만든다. 기존 사용자 변경을 버리지 않는다.
3. 수정 후 작업 규모에 맞는 테스트와 빌드를 수행한다. 실제 사용자 SSH·대화 기록 대신 합성 fixture를 사용한다.

## 공동 작업 구현과 검증

1.7.4의 기존 Claude 수신은 채널 시작 옵션을 사후에 주입하거나 CLI를 재시작하지 않는다. 서명된 `SessionStart`를 받은 일반 Claude에 `PeerRuntime.delivery=hook`을 부여하고 나중의 ordinary MCP `poll` 등록이 이를 덮어쓰지 않도록 한다. 채널 `automatic`은 별도 경로이며 훅과 중복 전달하지 않는다. UI에는 `connection=boundary`로 표시하고 입력 대기 중 받은 과제 확인 요청을 기존 `terminalDraft`로 추가한다. 네이티브 ID·bracketed paste·연결·작업 상태 검증, 입력 보존·Enter 미전송·복사 대체를 유지한다.

`UserPromptSubmit`·`PostToolUse`는 `additionalContext`, `Stop`은 새 메시지가 있을 때만 `decision=block`과 reason을 반환한다. Stop의 idle 갱신 후 scheduler를 동기 tick하여 현재 턴 동안 보류한 배정을 같은 훅 응답에 담는다. 현재 터미널·대화·공동 작업·지시 revision·단계·미제출 배정을 검사하고 일시정지·완료·삭제·변경된 대화는 제외한다. 최대 4개·JSON 본문 32,000자, HTTP 응답 finish에서 offered를 기록하며 실제 MCP read만 consumed이다. 동시 훅은 응답 중인 ID를 예약하고 offered 메시지를 반복하지 않는다. 네이티브 Stop 계속 진행 제한을 바꾸거나 영구적인 빈 inbox polling을 만들지 않는다. PermissionRequest·StopFailure·Notification·SessionEnd에 작업을 주입하지 않는다. annotation 실패 시 다른 메시지도 전달하지 않는다. 기존 실행에 훅이 없다면 사후 연결을 주장하지 않는다.

격리한 로컬 signed HTTP/MCP 테스트로 대화 경계·채널 중복·준비 단계·계획·일시정지·stale revision·실제 읽기/답장·인용 실패를 검증한다. 네이티브 Claude의 별도 CLI home·임시 프로젝트·loopback 모의 Anthropic 서버에서도 채널 플래그 없이 동일 PID·native session의 Stop 계속 진행과 다음 사용자 입력 수신, 기존 맥락·입력 초안 보존을 확인한다. 모의 응답 검증은 실제 모델의 자율적인 판단 품질이나 실제 SSH 계정 검증과 구분한다.

1.6의 `ResearchParticipant.settings`는 해당 참여자의 **실행 시 지정값**이다. `ResearchAgentSettings`의 모델 ID와 effort를 `/research/prepare`의 `agentSettings`, `/research/:id/start`의 `partnerSettings`로 받는다. 기존 `lab.effort`는 구버전 데이터·요청의 기본값으로 남기며 신규 선택값은 참여자별로 저장한다. `research-settings.ts`가 모델 ID와 제공자별 effort를 검증하고 단일 옵션 배열을 생성한다. Windows와 관리형 SSH의 셸 실행 코드가 이를 안전하게 인용한다. `TerminalInfo.researchSettings`에도 실행 기록을 남겨 기존 대화를 선택할 때 표시한다. 이 값은 현재 모델을 실시간으로 추적하거나 CLI의 사용 가능 여부를 보장하지 않는다. 새 터미널은 per-launch flags로만 지정하며 전역 설정을 수정하지 않는다. `owned` 참여자 재개에 저장한 설정을 사용하고, 구버전은 `lab.effort`로 대체한다. 기존 대화 참여에는 새로운 지정값 요청을 거부하여 무시된 선택을 적용됐다고 표시하지 않는다. 독립 설정·저장 복구·잘못된 입력·기존 대화 유지와 실제 프로세스 argv 경계 검증을 유지한다. 모델 실행 테스트는 별도 허락 없이 고비용 실제 AI 호출로 확장하지 않는다. [OpenAI 설정 안내](https://learn.chatgpt.com/docs/developer-settings), [Claude 모델 설정](https://code.claude.com/docs/en/model-config).

서버 목록과 터미널 탭의 종료 버튼은 `App`의 같은 `CloseTerminalDialog`를 사용한다. 목록의 선택 버튼과 종료 버튼은 별도 요소이며 X 클릭으로 대상 터미널을 선택하지 않는다. 확인 후 기존 `/terminals/:id/close`로 프로세스를 종료하고 상태 갱신으로 분할을 합친다. 확인 창은 숨겨진 워크스페이스 바깥에 렌더링하여 서버 관리 화면에서도 목록 종료를 사용할 수 있다. UI 확인과 실제 로컬 셸 검증은 전용 포트·데이터를 사용한다.

1.5.1의 사용자 인증 API `DELETE /research/:id`, `DELETE /research`의 `{ids: string[]}`는 공동 작업 기록을 개별·일괄 삭제한다. 일괄 요청은 명시한 최대 100개 ID만 처리하고 이미 삭제된 ID의 재시도는 허용한다. 삭제 전에 모든 대상의 등록된 실행 작업을 검사하여 소유 터미널이 살아 있으면 전체 요청을 거부한다. 종료된 소유 터미널의 오래된 작업은 정리할 수 있다. 공동 작업 상태를 먼저 저장한 뒤 `research.labId` 또는 `labId`가 일치하는 받은함 메시지를 일괄 제거하여 변경 이벤트가 다음 배정을 만들지 못하게 한다. 공동 작업 저장 실패는 메모리 상태도 되돌린다. 받은함 저장 실패 후에는 같은 ID로 재시도하여 남은 메시지를 정리할 수 있다. 네이티브 CLI 기록·터미널·프로젝트·worktree·내보낸 문서는 삭제하지 않는다. 이미 전달된 native 알림이나 명령은 취소되지 않는다. UI 확인 창은 대상 ID를 고정하고 실행 중 등록 작업을 안내한다. 삭제·재시작 복구·동일 대화 재참여·관련 메시지 제거·자원 예약·일괄 실패 시 보존을 회귀 테스트로 유지한다.

2.6.0부터 새 공동 작업은 팀이 된다(`POST /research`와 `harbor_lab_launch`는 팀을 만들고 `/research/prepare`는 410으로 답한다). 아래는 전에 만든 공동 작업에만 해당한다.

1.5부터 기본 흐름은 `/research/prepare`로 참여자 한 명의 `status=preparing`, `phase=preparation` 공동 작업을 만든다. 목표·기준은 비어 있어도 되고 준비 단계에는 scheduler 배정이 없다. 주 대화는 새 CLI 또는 선택한 기존 CLI 그대로다. `harbor_lab_plan`은 실제 주 대화 ID에 인증된 AI만 제안할 수 있고 저장만 한다. 사용자 UI의 `/proposal`은 revision을 검사한다. `/plan-request`는 기존 FIFO·Claude 채널로 계획 정리 요청만 전달하며 `assignmentId=preparation:<labId>`를 정식 배정과 구분한다.

1.7.1의 `ResearchLabView.planRequest`는 현재 주 대화 ID에 맞는 마지막 preparation 메시지에서 queued·offered·consumed를 읽고 실제 agent 제안이 해당 요청 이후 저장돼야 saved로 표시한다. UI 상태만으로 읽기나 저장을 조작하지 않는다. API의 반복 요청은 미확인된 같은 메시지 ID를 반환한다. Claude working 상태에서는 `PeerDelivery.events`가 preparation 메시지를 Stop까지 보류하여 도구 응답 안의 텍스트로 섞이지 않게 한다.

manual 연결의 계획 버튼은 요청 저장 후 사용자 동작으로 `terminalDraft`의 해당 창·터미널 편집기를 호출한다. 편집기는 현재 native ID·agentConnected·WebSocket 및 화면 준비·bracketed paste·작업 상태를 검증하고 xterm.paste로 기존 입력 뒤에 붙인다. Enter·입력 삭제·강제 CLI 재시작은 하지 않는다. 종료된 뷰의 등록 해제는 새 뷰의 편집기를 지우지 않는다. 입력 실패 시 요청문 복사를 제공한다. 계획 작성·저장에는 CLI 연결·대화 조회를 요구하지 않지만 실제 start의 원래 native 대화 검증은 유지한다. 계획·완료 기준과 시작 대기 사유, API 오류는 고정 버튼 영역에 표시하고 실패 시 초안을 보존한다. 공통 Modal은 React portal로 body에 표시한다.

계획 UI 검증은 격리한 데이터·포트·합성 대화와 실제 xterm 입력 경로를 사용한다. manual 입력의 대화 대상·중복 방지·Enter 미전송, 새로고침 상태, 기록 실패와 재조회, 연결 없이 계획 저장, 저장·CLI 실행 실패와 재시도, 모달 위치를 검사한다. 실제 사용자 CLI에 테스트 입력을 보내거나 비용이 드는 새 모델 추론·SSH 실험을 실행하지 않는다.

`/research/:id/start`만 공동 작업을 시작한다. 원래 주 대화 ID·서버·작업 완료 상태·계획 revision을 확인하고 `History` 또는 `ClaudeHistory`에서 최신 사용자·AI 텍스트를 읽는다. `researchConversation`은 도구·notice·숨겨진 추론을 제외하고 32,000자로 제한하며 페이지 생략을 표시한다. 읽기 실패·빈 맥락은 자동 무시하지 않는다. 사용자가 `manualContext=true`를 명시하고 직접 배경을 입력한 경우만 대체한다. 전달하는 기록은 reference context이고 새 권한이 아니다. start에는 중복 시작 잠금을 적용하고 실패 시 이번 요청이 만든 터미널만 닫는다. 주 대화는 교체하지 않고 추가 참여자 하나만 만든다. 코드 신규 추가 참여자는 단일 worktree를 준비하고 주 대화는 사용자가 선택한 현재 폴더를 유지한다. UI에서 이를 표시하고 완료 결과에서 변경 위치를 구분한다.

저장 스키마는 구버전 공동 작업과 준비 중 한 명의 공동 작업을 함께 읽는다. 준비 상태는 재시작 후 그대로 복구하고 공동 작업 상태만 일시정지한다. 준비 중 재연결은 원래 대화 한 개를 검증하고 삭제는 공동 작업 연결만 제거하며 터미널·CLI 기록은 보존한다. 실제 대화 공유, 제안 권한, 오래된 revision, 명시적 시작, 원격 참여자 서버 경계, 재시작·단일 재연결을 회귀 테스트로 유지한다. UI 검증은 격리된 포트·데이터·합성 기록을 사용하고 실제 사용자 터미널·SSH에 입력하지 않는다.

`ResearchLabs`는 `.data/research.json`에 과제·배정 ID·참여자별 서버 ID·네이티브 대화 ID·보고서·실험 기록·중간 결과를 원자적으로 저장한다. `AppState.researchLabs`로 모든 창에 현재 상태를 전달한다. 생성·재연결은 로컬과 관리형 SSH를 지원한다. 신규 쌍은 선택한 서버에서 만들고 기존 세션은 서로 다른 서버도 연결한다. 서버 경로에 Windows `resolve`를 적용하지 않으며 산출물·Markdown 링크·재연결·자원 예약은 참여자의 서버 기준으로 처리한다.

원격 작업 폴더는 SFTP로 canonical 경로를 확인한 뒤 SSH exec로 준비한다. Python 스크립트와 입력은 base64로 인코딩해 줄바꿈·셸 인용 문제가 없도록 전달한다. 구버전의 신규 쌍은 두 개, 준비 대화 이후의 신규 추가 참여자는 하나의 worktree를 선택한 서버의 깨끗한 Git HEAD에서 만들며 부분 실패 시 남은 worktree를 강제 삭제하지 않는다. 새 연구 터미널은 관리형 연결·역방향 TCP forwarding을 요구한다. 셸은 홈에서 시작하고 전용 CLI만 할당 폴더와 세션별 effort로 실행한다. 내보낸 결과는 로컬 데이터 파일이므로 응답의 hostId도 로컬로 반환한다.

각 단계의 배정은 기존 Mailbox의 `purpose=research`와 labId·assignmentId·revision으로 전달한다. 분석 보고서는 양측 제출 전까지 상대에게 공개하지 않으며, 구체적 비동기 질문은 초기 분석에도 허용한다. 보고서의 `peerQuestions`(최대 4개)와 구버전 `userQuestion`은 일반 질문으로 자동 전달한다. 초기 보고서 질문은 양측 제출 뒤 전달하여 독립 초기 판단을 보존한다. 인증된 AI 보고에 기반한 `author=agent`, `purpose=question`, labId와 `questionSource={assignmentId,index,revision}`을 Mailbox에 저장한다. 이 outbox와 동일 질문으로 재시작·tick 중복을 피하고 미답변 질문 한도에서 나중에 재시도한다. Codex는 기존 네이티브 FIFO, Claude는 개발 채널을 사용한다. Claude의 다음 배정과 자동 질문은 네이티브 Stop 이후 전달한다. CLI 입력 타이핑, Enter 전송, 기존 사용자 대화 복제 경로를 만들지 않는다.

인증된 MCP `harbor_lab_context`, `harbor_lab_report`, `harbor_lab_work`, `harbor_lab_artifact`가 실제 보고를 받는다. 보고서의 모든 완료 기준을 검증하고 중복 제출은 같은 결과만 허용한다. ready=true와 추가 작업·질문·사용자 결정을 동시에 제출하면 수정 요청을 반환한다. context에 현재 지시 버전의 실제 peerQuestions·답변·전달 상태와 userAnswers를 공유한다. 양측 검토가 준비되면 한 명에게 종합, 상대에게 최종 검토를 배정한다. 상대의 승인·모든 기준 충족·미완료 작업 및 미답변 질문 없음·결과 문서가 모두 있어야 completed가 된다. 토론 횟수로 완료시키지 않는다. 정체·실제 사용자 결정·연결 종료는 중간 결과를 보존하는 확인 요청 또는 일시정지다.

`userDecision={kind,question,reason,peerMessageId}`만 사용자 확인 요청을 만든다. kind는 scope-change·missing-information·external-approval이며 초기 분석에는 허용하지 않는다. 해당 보고자의 현재 원래 대화가 같은 공동 작업·지시 버전에서 상대에게 보낸 질문과 인증된 agent 답장 연결을 실제 Mailbox에서 검증한 뒤 `pendingDecision`을 저장한다. 직접 MCP 질문에는 labRevision을 저장하며 시각만 같은 예전 질문을 현재 지시의 검토로 인정하지 않는다. 전달·읽기 알림, UI 작성 답장, 다른 과제·대화의 답장은 증거가 아니다. 분류의 의미는 모델 지시로 정하며 서버가 자연어 내용까지 판정하지는 않는다. 일반 질문을 userQuestion으로 제출해도 중단하지 않는다.

Codex 입력 봉투와 Windows Node·SSH Python Claude 채널 봉투에는 일반 질문의 labId·지시 버전과 replyToId를 함께 전달한다. 받은 AI가 현재 과제 문맥을 읽어 질문에 답하고, 답장을 또 질문으로 취급해 회신 반복을 만들지 않도록 안내한다. 양쪽 Claude adapter의 실제 프로세스는 합성 루프백 서버로 검증하며 실제 SSH 계정을 사용하지 않는다.

UI의 답변은 `/research/:id/control`의 `action=answer`, directive, decisionAssignmentId로 전달한다. 오래된 질문 ID를 거부하고 `decisionAnswer`와 공유 지시에 저장한 뒤 revision·기존 보고서를 보존하여 현재 체크포인트에서 이어간다. pendingDecision을 답변 없이 resume으로 넘길 수 없다. 방향 변경 `resume+directive`는 여전히 새 revision의 분석이며 답변과 구분한다. 구버전의 userQuestion 중단은 재시작 때 일시정지로 이관하고 자동 재개하지 않는다.

작업은 각 CLI의 네이티브 도구에서 실행한다. `harbor_lab_work`는 실행 기능이 아니라 AI 보고 기록과 공유 자원 예약이다. 코드 신규 추가 세션은 깨끗한 Git HEAD를 기준으로 별도 worktree를 만들고 주 대화는 사용자가 선택한 폴더를 유지한다. 구버전 신규 쌍은 기존의 두 worktree를 유지한다. 원래 프로젝트 병합은 공동 작업 완료 조건과 구분한다. `harbor_lab_artifact`는 실제 작업에 등록된 텍스트 파일만 참여자의 작업 폴더 경계·realpath·네이티브 대화 ID를 확인한 뒤 제한된 페이지와 SHA-256으로 읽는다. 실행 성공을 증명하는 도구로 설명하지 않는다.

해당 사용자가 시작한 활성 공동 작업의 데이터 도구·참여자 사이의 질문·답장만 PermissionRequest 훅의 과제 범위로 처리한다. 다른 MCP, 네이티브 명령·파일·보안 승인은 자동 승인하지 않는다. 새 연구 세션의 낮은 effort는 실행 옵션으로만 전달하며 기존 세션과 전역 설정을 변경하지 않는다. 앱 재시작은 자동 재개하지 않고 동일한 대화 ID 재연결 후 사용자가 계속한다.

Codex 0.162.0의 새 대화는 첫 turn 전까지 rollout이 없을 수 있다. `thread/resume`의 특정 no-rollout 거절에서만 `thread/loaded/list`로 같은 ID가 실제로 로드됐는지 확인하고 최초 요청을 FIFO에 넣는다. 다른 거절은 이 경로로 우회하지 않는다. 저장이 생기면 재구독하며 불명확한 enqueue 결과를 중복 전송하지 않는다.

기본 테스트는 `research-lab.test.ts`, `research-workspaces.test.ts`, `codex-peer-runtime.test.ts`와 기존 전체 테스트를 사용한다. 완료/반려, 긴 반복, 일시정지, stale 보고, 대화 변경, 자원 예약, 실제 산출물 경계, 재시작과 원래 Git 폴더 보존을 검증한다. 실제 CLI 검증은 사용자가 이번 작업에서 명시적으로 허용했으므로 별도 데이터 폴더·포트·임시 로컬 프로젝트에서 낮은 effort로만 실행했다. 기존 사용자 세션과 SSH 서버에는 테스트 입력을 보내지 않는다. 실험 기록·모델 응답·테스트 스크립트는 Git 제외 경로에 둔다. 이 컴퓨터의 Codex Windows 샌드박스 오류는 별도 제약으로 기록하며 설정 우회나 사용자 프로세스 종료로 해결하지 않는다.

SSH 기능 회귀 검증도 사용자 서버에 접속하지 않고 합성 SFTP·서버 메타데이터와 로컬 Bash의 가짜 CLI를 사용한다. `HARBOR_TEST_PYTHON`에 로컬 Python 실행 파일 경로를 지정하면 원격 준비 명령을 로컬 Bash에서 실제 실행해 독립 worktree와 dirty Git 거부를 검증한다. 테스트의 Windows Git 경로만 POSIX 형태로 변환한다. 이 검증을 실제 사용자 원격 연결 성공으로 보고하지 않는다.

## 장기 SSH 세션과 연결 진단

**1.9.0 변경:** (1.18.32부터 새 SSH 터미널과 기록 재개는 tmux가 기본이다. 공동 작업 UI가 만드는 참여자 터미널은 direct, 관리자 AI 도구는 tmux가 기본이다.) 새 터미널은 `ephemeralRemote`로 직접 SSH를 사용하는 것이 기본이다. 새 터미널 창에서 SSH 서버를 고르면 `sshSessionMode`를 `direct`(기본) 또는 `tmux`로 선택할 수 있으며 `/terminals`가 enum으로 검증해 `Terminals.create`에 전달한다. 선택은 해당 생성에만 적용하고 다이얼로그를 다시 열거나 서버를 바꾸면 direct로 초기화한다. 로컬의 tmux 요청은 서버에서도 거부한다. 기록 재개·공동 작업은 기존대로 direct이며 tmux 요청은 새로운 선택 UI에서만 명시한다. 기존 `durable-terminals.json`의 복구·종료를 보존하고 실행 중 프로세스를 전환하지 않는다. durable 회귀 테스트도 tmux를 명시적으로 요청한다.

직접 SSH는 원격 `exit` 상태와 전송 오류를 분리한다. exit를 받지 않은 close/error는 성공 코드 0으로 만들지 않고 -1로 두고 SSH 연결 끊김으로 표시한다. 채널 오류와 connection 오류·close는 idempotent하게 정리하고 X는 원격 상태 조회를 기다리지 않고 해당 직접 연결을 닫는다. 진단에는 허용된 `code`·`level`과 `source`만 기록하며 원문 메시지는 저장하지 않는다. `direct-ssh.test.ts`에서 실제 loopback SSH 전송, 일반 연결의 tmux 미사용, 정상 종료와 단절의 구분, 한 번의 종료 이벤트, 닫기, Harbor 훅 유지, forwarding 없는 연구 거부, 비밀값 미기록을 검사한다. 15초·3회 keepalive 설정은 기존대로 두며 PC 절전이나 과거 밤샘 끊김의 원인을 검증 없이 확정하지 않는다. 아래 tmux 설명은 기존 유지 세션의 호환 경로에 해당한다.

`terminals.ts`는 tmux를 명시한 새 SSH 터미널에서만 `tmux`·`bash`를 검사하고 `durable-ssh.ts`의 전용 tmux 소켓·세션으로 셸을 한 번 시작한다. 사용자의 기본 tmux 서버·설정을 바꾸지 않으며 상태 표시줄·tmux 접두키를 끄고 마우스 전달을 설정한다. 유지 기능은 기존 일반 SSH 프로세스를 옮기지 않는다. tmux·bash가 없거나 관리형 SSH 연결이 실패하면 생성 실패를 표시하며 일반 OpenSSH·비유지 셸로 조용히 대체하지 않는다. 사용자가 일반 SSH를 다시 선택할 수 있다. 원격 공동 작업의 관리형 SSH·TCP forwarding 조건은 그대로 유지한다.

`TerminalInfo.connectionState`는 connecting/connected/reconnecting/disconnected/exited를 구분한다. 전송 연결의 오류·close는 유지 세션의 exit로 바꾸지 않는다. 재연결은 1초부터 최대 30초 간격으로 기존 tmux 세션에만 attach하고 입력을 대기열에 저장하거나 자동 재전송하지 않는다. 원격 pane의 실제 종료 상태를 15초 간격으로 확인하여 exit code를 별도로 전달한다. 인증 실패·원격 세션 누락·서버 대상 변경은 자동 새 CLI 실행으로 우회하지 않는다. `POST /terminals/:id/reconnect`는 이번 연결의 비밀번호를 선택적으로 받으며 저장된 인증·SSH 키도 사용할 수 있다. 마지막으로 성공한 비밀번호는 해당 터미널 수명 동안만 메모리에 보관한다.

`new Terminals({directory:store.directory})`에 recovery의 현재 host 목록·자격 증명 조회를 연결하고, bridge 준비 후 `restore()`를 호출한다. `durable-terminals.json`은 터미널 정보, 대상 fingerprint, 전용 tmux 소켓·세션 ID와 고정 역방향 포트만 저장한다. 비밀번호·훅 토큰·Codex endpoint capability는 여기에 넣지 않는다. 삭제·변경된 서버 대상의 기록도 목록에서 사라지게 하지 않고 연결을 보류한다. 로컬·일반 SSH 세션은 앱 종료 후 복구 목록에 넣지 않는다.

Harbor MCP·훅의 역방향 포트는 재연결 때 처음 포트를 다시 바인딩한다. 같은 프로세스 환경의 URL을 바꿀 수 없으므로 포트 충돌·forwarding 거절에서 다른 포트로 조용히 바꾸지 않는다. bridge 토큰·훅 토큰과 Codex app-server endpoint는 원격의 사용자 전용 tmux 세션 환경에 보관한다. 초기 Bash 스크립트와 tmux 환경 설정은 인증된 SSH stdin으로 보내며, 토큰을 프로세스 argv에 넣지 않도록 mode 600 임시 설정 파일을 읽고 삭제한다. 재시작 시 같은 세션 환경에서 인증 정보를 읽어 `AgentBridge.restore()`로 기존 capability hash를 복구한다. 기존 토큰이 있으면 교체를 거부하며, `peer-runtime-restored`는 기존 Codex endpoint 또는 저장된 Claude 네이티브 연결 정보를 다시 등록한다. 전송 단절만으로 `bridge.revoke()`를 호출하지 않는다.

앱 shutdown은 유지 SSH에서 detach하고 기록을 남긴다. 터미널 X의 `close()`는 정확한 tmux 세션을 kill한 뒤 목록·capability·인용을 제거한다. 시작 중 X를 누르면 하나의 launch가 끝난 뒤 종료하여 늦게 생긴 작업이 숨지 않게 한다. 종료를 확인하지 못하면 오류와 목록을 보존한다. `close()`는 Promise이므로 API와 오류 정리 경로에서 await/catch해야 한다. 서버 재부팅·외부 kill 뒤 같은 PID 복구를 약속하지 않으며 다른 컴퓨터의 공통 세션 서비스도 제공하지 않는다. 공동 작업 스케줄러는 앱 재시작 후 기존처럼 일시정지하며, 살아 있는 참여자 프로세스 복구와 자동 과제 재개를 구분한다.

`TerminalAnnotations(directory)`의 `terminal-annotations.json`에는 인용 원문·주석·출처, 네이티브 대화 ID, submitted 상태와 전역 번호 상한을 별도로 보관한다. 진단 로그와 구분되는 개인 데이터이며 Git·배포물에서 제외한다. 종료된 터미널은 revoke/retain으로 정리하되 번호를 재사용하지 않는다. 잘못된 snapshot을 자동 초기화해 이전 `[#1 annotation]`을 새 선택문에 연결하지 않는다. `AgentBridge`에 이 저장소를 주입하고 터미널 restore 후 현재 ID만 retain한다. 복구한 AI의 연결 상태와 인용 준비를 원래 네이티브 ID에 다시 연결한다.

`terminal-disconnects.jsonl`은 최대 약 256KiB의 제한된 진단으로 시각, 터미널 ID, 오류 분류, 재시도 번호와 연결 상태만 저장한다. 원문 오류 메시지·명령·답변·주소·토큰은 넣지 않는다. Electron powerMonitor의 suspend/resume는 `Terminals.powerEvent()`로 전달하고 resume은 연결이 끊긴 유지 세션의 복구를 즉시 재시도한다. 진단이 없는 과거 Compiler 종료의 원인을 새 코드만으로 확정하지 않는다.

검증은 `durable-ssh.test.ts`, `terminal-annotations.test.ts`, 기존 shell/startup 테스트를 사용한다. 격리한 실제 루프백 ssh2 전송과 모의 tmux 명령 실행기로 같은 합성 프로세스 PID·네이티브 대화 ID·고정 포트·MCP/훅 인증의 전송 단절·백엔드 재시작 복구, 입력 중복 방지, 정상 exit, 포트 충돌, 세션 누락, 명시적 종료 실패, 전원 복귀, 원래 인용·주석·번호를 확인한다. 실제 `AgentBridge` HTTP 인증을 사용하고 잘못된 토큰·다른 대화의 인용을 거부한다. Git Bash에서는 비밀값이 tmux argv에 없고 임시 파일이 정리되는 것도 확인한다. **실제 Linux tmux·Compiler 서버에서의 장시간 실행 검증은 하지 않았다.** 사용자 서버·실행 중 세션·모델에 테스트 입력을 보내지 않으며 이 한계를 설치본 결과와 함께 보고한다.

1.9.0의 추가 검증에서는 개인 데이터·프로필·포트를 격리한 데스크톱과 두 SSH 서버의 별도 테스트 셸로 선택 UI → tmux 생성 → 앱 종료 → 동일 PID 복원 → X 종료를 확인했다. X 뒤 해당 tmux 서버와 pane 셸 프로세스가 없어지고 복구 목록도 제거되는지 검사했다. 일반 SSH 기본값, 서버 변경 시 초기화, 로컬 옵션 숨김, 잘못된 API 값 거부, 종료 취소도 확인한다. 실제 사용자 세션에는 입력하지 않으며 AI 모델 호출은 없다. 이 검증은 밤사이 연속 실행의 안정성을 보증하는 테스트가 아니다.

## 터미널 분할과 시작용 셸

1.9.1의 `CodexHistory`는 Codex·Claude 공통 `sshSessionMode` 선택을 제공한다. 버튼과 `application/x-harbor-history` 드래그 데이터, `harbor-history-drop` 이벤트에 모두 전달하며 `/history/:threadId/resume`이 enum을 검증한다. `HistoryResumer`는 host·provider·native thread ID로 이미 열린 터미널과 진행 중 생성 요청을 재사용한다. mode를 중복 방지 키에 넣지 않아 같은 대화의 두 writer를 만들지 않으며 열린 프로세스를 전환하지 않는다. 미지원 tmux는 실패를 표시하고 재시도 시 pending 항목을 해제한다. 공동 작업의 기본 연결은 계속 일반 SSH다. `history-resume.test.ts`에서 선택 전달, 원래 대화 ID·Claude 작업 폴더, 동시 요청·기존 연결 유지·실패 후 재시도를 검증한다.

`terminal-tree.ts`는 leaf(세션 ID)와 split(축·비율·두 하위 창)으로 배치를 저장한다. 중심 드롭은 교체·자리 교환, 가장자리 드롭은 해당 창 또는 전체 트리의 분할이다. 숨겨진 탭을 자동으로 빈 창에 채우지 않는다. 닫힌 창은 트리에서 제거하고 단일 가지를 합친다. `harbor.terminalTree`에 저장하며 예전 `harbor.terminalPanes`를 한 번 읽어 전환한다.

터미널 컴포넌트는 고정된 루트에 ID 키로 유지하고 위치만 변경한다. 분할·교환 때문에 xterm과 WebSocket을 다시 만들지 않는다. `TerminalSplitHandle`은 분할선 및 교차점의 여러 비율을 함께 갱신한다. 단위 테스트는 `terminal-tree.test.ts`; 격리된 브라우저 fixture에서 대화 기록 재개·드래그·3분할·부분 4분할·크기 조절·새로고침·닫기까지 확인한다.

자동 시작 셸만 `startupPlaceholder`를 표시한다. 첫 사용자 입력은 서버에서 표시를 제거한다. 보호된 `dismiss-startup` API는 미사용 셸만 닫으며 기존 셸·AI 연결·입력한 셸은 유지한다. 시작 요청보다 늦게 도착한 응답이 사용자 대화 선택을 덮어쓰지 않도록 선택 요청 세대와 최신 터미널 목록을 확인한다. `terminal-startup.test.ts`에서 삭제 경계를 검증한다.

## 버전 올리기

버그 수정은 1.0.1, 기능 추가는 1.1.0, 큰 비호환 변경은 2.0.0처럼 관리한다.

```powershell
node scripts/set-version.mjs 1.0.1
```

이 명령은 package.json, package-lock.json의 제품 버전, 서버 health 응답, 데스크톱 preload 버전, `public/mobile/sw.js`의 APP_VERSION을 함께 갱신한다. CHANGELOG.md는 변경 내용을 직접 작성한다. 의존성의 같은 숫자까지 치환하면 안 된다. 패키징은 package.json 버전을 사용한다.

## CLI 번호 인용 구현과 검증

1.0.5부터 선택문은 `TerminalAnnotations`의 메모리 저장소에 보관한다. 1.0.6부터는 각 참조의 사용자 질문·코멘트도 같은 번호 안에 연결한다. 브라우저가 서버에 선택문을 등록하고 `/annotations/attach`로 각 번호의 `annotation`을 연결한 뒤 번호만 CLI에 붙여 넣는다. `buildAnnotationPrompt`에 본문·코멘트·출처·추가 안내문을 다시 넣으면 안 된다. 사용자가 CLI에서 따로 작성한 일반 질문은 CLI 입력 자체로 유지한다.

Codex의 세션 전용 `SessionStart`·`UserPromptSubmit` 훅은 해당 터미널의 환경 변수 인증으로 `/bridge/annotation`을 호출한다. 제출한 번호에 연결된 `reference`·`text`·`annotation`·`source` JSON을 `additionalContext`에 반환한다. `text`는 인용 원문이고 `annotation`은 사용자가 그 부분에 작성한 질문·코멘트다. 여러 번호의 코멘트를 하나로 합치거나 입력칸으로 풀어 넣지 않는다. CLI 입력 내용은 바꾸지 않는다. Codex 0.160.0은 이를 별도 developer 문맥으로 보관하며 성공한 문맥 전용 훅의 본문은 TUI에 표시하지 않는다. 긴 시스템 지시를 만들지 않고 인용 데이터를 직렬화한다. Claude는 기존 HTTP 훅의 같은 이벤트 경로를 사용한다. 다른 세션으로 보내는 메시지 기능과는 별개다.

`annotationHookTrustConfig`는 Harbor가 제공한 두 인용 훅의 정확한 정의만 지문으로 신뢰한다. 현재 실행의 CLI 설정에만 전달하며 사용자 설정 파일을 쓰거나 전체 훅 신뢰를 우회하지 않는다. 다른 훅의 상태와 실행 승인 규칙은 유지한다. 지문은 0.160.0 공식 소스의 정규 JSON·SHA256 형식을 따른다. 훅 명령이나 옵션을 바꿀 때 설정 생성과 지문 생성이 일치하는지 네이티브 `hooks/list` 결과와 비교해야 한다. Codex의 SessionStart는 첫 제출까지 지연되므로 MCP 연결 시 임시 참조를 준비하고 실제 훅의 세션 ID로 한 번만 연결한다.

번호는 프로세스 전체에서 재사용하지 않는다. 원래 터미널·네이티브 대화 경계를 검증하고 선택문은 불변으로 보관한다. 코멘트 연결은 전체 참조를 검증한 뒤 원자적으로 처리하고, 제출 후에는 코멘트도 변경하지 않는다. 취소한 미전송 참조는 제거하고 이미 입력한 번호는 제출할 때 사용할 수 있도록 유지한다. 저장 한도 초과나 연결 실패에서 각 참조의 코멘트를 보존한다. 원문이나 코멘트를 CLI에 풀어 넣는 대체 경로는 만들지 않는다.

VS Code 확장의 실제 내부 동작과 동일하다고 설명하지 않는다. 공식 배포 VSIX `openai.chatgpt` 26.51002.51308(win32-x64 prerelease, 2026-10-06 업데이트)의 webview 정적 코드를 직접 확인했다. 응답 인용은 `Response annotations` 구역에서 `text`·`annotation`·`source` JSON과 447자/64단어의 안내로 직렬화된다. 선택문·선택적 코멘트를 구성하고, 원본 메시지를 찾을 수 있으면 source에 messageId와 선택 시작·종료 오프셋도 보관한다. Harbor의 이전 안내문과 같지 않으며, 현재 Harbor는 CLI 훅에서 `reference`·`text`·`annotation`·`source`를 전달하는 자체 구현이다. Harbor의 터미널 선택은 원본 메시지 ID와 오프셋까지 추적하지 않으며 입력칸의 번호도 네이티브 IDE 첨부 요소가 아니다. 확장 패키지에서 정확한 `[#N annotation]` 표시 문자열까지 확인한 것은 아니다. 확장을 설치하거나 사용자 설정·대화를 읽지 않고 배포 ZIP의 정적 JS만 선별 확인했다. 확인한 번들 SHA256은 `fc1d63f87039bcd92ce8184878fe4f93917a604b64191ecc21475974c16b40ac`이다. [공식 IDE 문서](https://learn.chatgpt.com/docs/codex/ide), [공식 확장 배포](https://marketplace.visualstudio.com/items?itemName=openai.chatgpt).

관련 단위 테스트는 `terminalAnnotation.test.ts`, `terminal-annotations.test.ts`, `annotation-hook.test.ts`를 사용한다. 로컬 검증용 `scripts/verify-native-annotation.mjs`와 `scripts/verify-terminal-annotation.mjs`는 Git 제외 파일이다. 네이티브 검증은 격리한 CODEX_HOME과 작업 폴더, 합성 PTY, 루프백 모의 Responses 서버만 사용한다. 실제 API·사용자 대화·실제 SSH에서 검증하지 않는다. 설치본의 서버 파일을 교체해도 실행 중 서버와 Codex 프로세스는 이전 훅을 사용한다. 재시작 전 적용 완료로 보고하지 않는다.

## 네이티브 세션 간 질문·답장 구현

### 세션끼리의 대화 (2.10.0)

사용자가 원한 것: 지금 대화하던 AI에게 "다른 세션이랑 얘기하면서 해 봐"라고 하면, 그 AI가 Harbor를 통해 열려 있는 다른 세션과 여러 번 주고받고 반박하며 일을 발전시키는 것. 팀(역할을 나눠 긴 일을 맡기는 곳)과 다른 기능이고, 탭을 따로 만들지 않는다.

- **흐름.** 묻는 AI가 `harbor_ask`를 부르고 기다린다. 상대는 그것을 **프롬프트로** 받아 평소처럼 답하고, **그 차례의 마지막 말이 그대로 답이 된다**(`PeerTalk`, `peer-talk.ts`). 답장 도구가 필요 없다. 다음 질문도 같은 도구다. 주고받는 순서와 멈출 때는 도구의 안내문(`peer-tools.ts`의 `peerInstructions`)에만 있다. Harbor는 진행을 대신 정하지 않는다.
- **전하는 길.** 한 메시지는 한 길로만 간다.
  - Codex: 쉬고 있을 때만 `thread/queue/add`로 하나씩. 일하는 중에 넣으면 Codex의 대기열에서 Codex 자신의 기다림 뒤에 서게 되어 둘이 서로 물을 때 멈춘다.
  - 훅으로 연 Claude와 셸의 agy: 쉬고 있으면 `PeerKnocks` → `Terminals.enter`가 **비어 있는 입력칸**에 넣고 보낸다. 적던 글, 질문 창, 최근 1.5초의 입력이 있으면 넣지 않고 2초마다 다시 본다. 넣는 동안 사용자가 친 글자는 붙들었다가 뒤에 보낸다. 넣기 직전에 `reserveQueue`로 적어 두므로 두 번 넣지 않는다. 하루가 지난 메시지는 받은함에만 두고 넣지 않는다.
  - 일하는 Claude: `PostToolUse` 훅의 문맥으로 주고 `harbor_reply`로 답하게 한다. 잊으면 `Stop`에서 한 번 묻고, 그다음 말을 답으로 쓴다.
  - 이어 연 Codex(`shared`, `poll`, 2.10.1): Claude처럼 입력칸으로 넣는다. `shared`는 Codex의 공유 서버가 대화를 맡았을 **수도 있다**는 뜻일 뿐이라(`resume`이면 모두 그렇게 보고한다) `app-server proxy`로 가는 대기열은 닿지 않는 때가 많고, 실패해도 표시가 없다. 그 대기열은 공동 연구의 지시에만 쓴다. 답은 `Stop` 훅으로 오고, 훅이 없으면 차례가 끝날 때 기록에서 읽는다(`readAnswer`). 기록의 질문은 첫 줄이 `head`로 떨어져 있다.
  - 채널로 연 Claude도 입력칸과 훅으로 받는다(2.10.1). Claude Code가 채널을 거부해도(`Channels are not currently available`) MCP 쪽에는 오류가 오지 않아, 보낸 말이 사라진 것을 알 수 없다. 채널은 공동 연구의 지시와 IDE의 입력에만 쓴다.
  - 이 PC의 agy 연동(`desktop/antigravity.cjs`)은 자기 연결로 받는다.
- **프롬프트의 모양**은 `peer-message.ts`에 있다. 첫 줄 `[Harbor 1a2b3c4d] "이름" 세션(Codex)이 묻습니다. 사용자의 말이 아닙니다.`로 누가 말하는지 CLI의 화면에서도 알 수 있다. 규칙은 훅이 옆에서 따로 말해 준다(`peerPromptNote`). 훅이 없는 곳에는 첫 줄에 함께 적는다(`whole`). Claude는 한꺼번에 들어온 긴 글을 `<pasted_content>`로 싸므로 `withoutPasteMarks`를 거쳐 읽는다.
- **기다리는 시간.** CLI의 연결 주소가 `?wait=초`로 알린다. Codex와 Claude의 adapter는 600(도구 제한 660초), agy는 170이다. **agy는 MCP 도구를 3분 뒤에 스스로 끊는다**(실제 CLI로 확인). 값이 없는 옛 연결은 50초다. 기다리는 것은 네 가지로 끝난다: 답, 그 AI에게 온 다른 말(`incoming`으로 함께 준다), 사용자가 그 터미널에서 Enter를 누른 것(`release`), 상대에게 15초 넘게 전하지 못한 것(이유를 함께 준다).
- **승인.** `sessions`, `inbox`, `ask_result`, `reply`는 묻지 않는다. 첫 `ask`, `send`, `open`은 CLI가 평소처럼 묻는다. 사용자가 마지막으로 친 말이 그 상대를 이름이나 종류로 불러 얘기하라고 했으면 묻지 않는다(`invitesPeer`; 붙여넣은 글은 보지 않는다). 한 번 말한 상대와는 더 묻지 않는다. 이 도구들의 PermissionRequest는 상태를 "승인 대기"로 바꾸기 전에 답한다(`ownTool`). 훅의 이벤트는 도구 입력의 `to`를 버리므로 요청의 원문에서 읽는다.
- **새 세션 열기**(`peer-open.ts`)는 셸 터미널을 만들어 CLI 이름을 친 것처럼 시작한다. 폴더 신뢰나 로그인 질문에는 Harbor가 답하지 않고, 준비되지 않았다고 알린다. 화면에는 `openedBy`인 터미널 옆에 놓고 초점은 옮기지 않는다.
- **알림.** 다른 세션의 질문으로 시작한 차례와 답을 기다리느라 끝난 차례는 알리지 않는다(`quiet`).
- **화면.** 세 CLI의 기록에서 이 도구들의 호출과 결과를 `kind: "talk"` 항목으로 바꾼다(`peer-history.ts`의 `talkReader`). PC, 휴대폰, IDE가 같은 항목을 그린다(`TalkText.tsx`). Codex는 답이 온 뒤에야 호출을 기록하므로 그때까지는 메일함의 질문을 보여 준다(`History.asked`). CLI 화면과 맞춰 볼 때는 첫 줄까지 포함한 `promptOnScreen`을 쓴다. 그러지 않으면 같은 질문이 두 번 나온다.
- **서버의 agy**는 실행마다 만드는 임시 폴더의 `.agents/mcp_config.json`으로 도구를 받는다. 토큰이 든 파일이라 `mktemp -d`(본인만 읽음) 안에만 두고 agy가 끝나면 지운다. agy의 답은 훅에 없으므로 차례가 끝나면 기록에서 읽는다(`readAnswer`).
- **시험.** `peer-talk.test.ts`, `agent-bridge-talk.test.ts`, `peer-history.test.ts`, `peer-delivery.test.ts`. CLI의 새 판이 나오면 실제 CLI로도 해 본다: 쉬는 Claude 깨우기, 여러 번 주고받기, 끼어들기, Esc, 적던 글, 서로 동시에 묻기, **`codex resume`으로 이어 연 Codex**(`codex app-server daemon`이 있을 때와 없을 때, `--disable hooks`, `--last`).

### 입력칸 알아보기 (2.10.1)

`promptView`(`cli-prompt-input.ts`)가 두 모양을 안다. 가로줄 바로 아래의 `›`, `❯`, `>`와, Codex가 터미널의 색을 알 때 그리는 **배경색 띠**다. 띠는 빈 줄로 시작하고 그다음 줄이 `›`이다. Codex의 승인 창과 목록도 `›`가 있는 띠라서 **커서로 구분한다**. 입력칸에서는 커서가 띠 안에 보이고, 창에서는 숨는다. `TerminalScreen`이 `?25h`/`?25l`을 보고 넘긴다. 휴대폰의 보내기 확인, 밤 업데이트, 세션끼리의 대화가 모두 이 판정을 쓴다.

### agy의 작업 상태와 답을 기다리는 세션 (2.10.2)

- 서버의 agy는 상태를 알리지 않는다. 훅의 `PreInvocation`은 노트를 쓰는 곳에만 있다. 그래서 `Terminals.checkScreen`이 `agyWorkingFooter`(`src/shared/agy-status-footer.ts`)로 입력칸 아래의 상태 줄을 읽는다. `esc to cancel`이나 `Press up to edit queued messages`면 일하는 중이고, `? for shortcuts`나 빈 자리면 쉬는 중이다(1.5.20의 녹화와 1.6.4의 문구로 확인).
- 입력칸이 없으면 `undefined`다. 반만 그린 화면(0.01초쯤)이거나 승인 창이다. 1초 뒤에도 그대로면 승인 창으로 보고 쉬는 것으로 한다. 승인 창의 맨 아랫줄에도 `esc to cancel`이 있으므로 문구만 찾으면 안 된다.
- 이 PC의 agy 연동(`program: "antigravity"`)은 스스로 상태를 알리므로 화면을 읽지 않는다.
- `awaitsPeer`: 묻고 나서 자기 차례를 끝낸 세션이다. `PeerDelivery.awaiting`이 메일함의 답 없는 질문에서 찾고, 화면으로 보내는 목록에만 붙는다(`index.ts`의 `withTalks`). 상대 터미널이 닫혔거나 질문을 전하지 못하고 있으면(`hold`) 붙지 않는다. `tabActivity`는 `talking`(빨강)이 된다.
- 서버의 agy가 보낸 질문에는 대화 ID가 없다. `expects`에 훅의 대화 ID를 넣으면 찾지 못하므로 `peers.runtime(id)?.sessionId`를 쓴다.
- `harbor_sessions`의 상태도 `Terminals.works`(훅 또는 화면)를 먼저 본다.

### 답을 그리기 전에 (2.10.1)

- `answer-markdown.ts`: ChatGPT 앱에만 있는 표시(`U+E200` 종류 `U+E202` 내용 `U+E201`)를 뺀다. 쓰는 중이라 끝이 없는 것도 뺀다. 저장된 기록은 바꾸지 않는다. CLI 화면과 맞춰 보는 글이기 때문이다.
- 같은 파일이 한글 옆의 굵은 글씨를 고친다. Markdown은 문장 부호로 끝나는 굵은 글씨 뒤에 글자가 바로 오면 닫힌 것으로 보지 않는다. 그 자리에 글자 하나(`U+E2FF`)를 끼워 읽게 하고 `remarkAnswer`가 다시 뺀다.
- `readable-color.ts`: 직접 그리는 터미널 줄의 글자색을 바탕과 4.5:1이 되도록 바꾼다. xterm의 `minimumContrastRatio`와 같은 규칙이다. 선과 덩어리 그림 글자는 그대로 둔다.

아래는 1.1.0부터의 구현 기록이다.

1.1.0의 메시지 경로는 터미널별 MCP 인증 → `PeerDelivery` → `Mailbox` → 수신 CLI → 인증된 `harbor_reply` → 송신 CLI다. UI 전송과 실제 AI 도구 전송의 작성자를 구분한다. 세션 이름이 모호하면 임의로 첫 세션을 선택하지 않는다. `harbor_ask_result`는 해당 네이티브 대화가 보낸 질문만 조회한다.

`/bridge/peers`는 별도 루프백 bridge listener에만 등록하며 기존 터미널별 MCP bearer 인증과 외부 Origin 차단을 사용한다. `/runtime`은 네이티브 대화·상태·전달 능력을 등록한다. Codex app-server 포트와 capability token은 콜백에서만 사용하고 UI·지속 저장소·오류 메시지로 보내지 않는다. `/events`는 최대 25초 동안 대화 ID가 일치하는 미전달 메시지를 기다린다. `/ack`는 `offeredAt`만 기록하며 실제 모델 확인으로 표시하지 않는다. `consumedAt`은 수신자의 MCP 도구 확인에서만 기록한다. 동기 답변 도구가 기다리는 동안 해당 답장을 별도 네이티브 턴에도 전달하면 안 된다.

Codex의 관리형 셸 함수는 일반 대화·resume 실행에만 전용 app-server를 만들고 원래 TUI를 `--remote`로 연결한다. help/version/exec 등 명령은 일반 CLI 경로를 유지한다. `CodexPeerRuntime`은 해당 터미널의 로컬 루프백 또는 기존 SSH 연결의 `forwardOut`으로만 붙는다. CLI 0.160.1의 `thread/queue/add`와 고정 `clientUserMessageId`로 입력을 넣는다. 직접 PTY 입력·Enter·turn/steer로 사용자의 작성 내용을 제출하지 않는다. 네이티브 입력 항목이 시작된 뒤에만 전송 확인을 기록한다. 네이티브 주 대화만 관찰하고 부모가 있는 하위 에이전트·임시 제목 생성 대화는 제외한다. 상속된 하위 에이전트 훅이나 반복 MCP 연결이 주 대화의 인용·메시지 바인딩을 덮어쓰지 않도록 한다. 외부 controller는 실행 승인 요청에 응답하지 않으며 원래 TUI가 처리한다.

PowerShell의 큰 시작 스크립트는 환경 변수 여러 조각으로 나누고 짧은 loader에서 합친다. 모든 조각을 CLI 실행 전에 제거한다. app-server의 토큰 원문은 환경과 인증된 등록 요청에만 사용하고 명령행에는 해시만 넣는다. 원격 셸의 Python 표준 라이브러리 helper는 해당 실행의 backend와 TUI만 관리한다. 셸 시작 경로 `~`, 사용자 CLI 옵션·설정, 인용 훅과 실행 승인 규칙을 보존한다. 전용 프로세스가 종료되면 capability를 폐기하며, 연결 중 닫힌 터미널이나 이전 실행의 늦은 실패가 새 실행을 복구·변경하지 않도록 세대 번호를 검사한다.

Claude의 per-launch stdio MCP adapter는 Windows에서는 포함된 Node 실행 파일, 관리형 SSH에서는 `python3`를 사용한다. 일반 `claude`도 동일한 메시지 도구를 받는다. `--harbor-peers`를 명시한 대화에서만 개발 채널 플래그와 `claude/channel` capability를 추가한다. `--mcp-config`와 개발 채널 플래그는 가변 인수를 받으므로 고정 `--settings` 옵션을 그 뒤에 배치하여 사용자 프롬프트를 파일명으로 소비하지 않게 한다. 훅에서 전달한 SessionStart ID로만 바인딩하며 adapter의 capability 보고가 현재 working/waiting 상태를 idle로 덮어쓰거나 종료된 대화를 다시 살리지 않는다. 채널 stdout 기록만으로 Claude의 실제 채널 허용·모델 확인을 판단하지 않는다. UI는 이를 ‘채널 수신 요청’으로 표시한다.

WebSocket·네이티브 queue API와 Claude 개발 채널은 실험적 기능이다. Claude 계정·조직 정책이 채널을 막으면 Harbor가 허용 목록이나 승인 규칙을 우회하지 않는다. 일반 받은함 도구가 대체 경로다. [Codex app-server 공식 문서](https://learn.chatgpt.com/docs/app-server), [Claude 채널 공식 문서](https://code.claude.com/docs/en/channels-reference).

Claude SessionStart는 HTTP 훅을 지원하지 않으므로 해당 실행의 명령 훅에서 같은 hook capability로 POST한다. Windows는 encoded PowerShell, 원격은 Python 표준 라이브러리를 사용한다. UserPromptSubmit·Stop·승인 등 지원되는 이벤트는 HTTP 훅을 유지한다. 실제 Claude 2.1.258에서 명령 SessionStart → 기존 대화 → MCP 읽기·답장 경로를 확인했다. 훅 종류를 바꿀 때 합성 HTTP 이벤트만으로 검증을 끝내지 않는다. [Claude 훅 이벤트 공식 문서](https://code.claude.com/docs/en/hooks).

강제로 PTY를 종료해도 Windows의 KillOnJobClose job이 해당 실행의 app-server를 종료한다. Linux는 helper의 SIGHUP/SIGTERM 정리와 backend의 parent-death signal을 사용한다. 다른 원격 운영체제는 관리형 Codex 자동 수신 대신 받은함 방식을 사용한다. 실제 검증은 Windows 네이티브 CLI에서 수행했으며 SSH adapter의 준비와 실제 사용자 SSH 검증을 혼동하지 않는다. CLI가 실행한 도구 호출은 확인했지만, 모의 모델 검증이므로 실제 모델의 자연어 도구 선택 품질은 평가하지 않았다.

기본 회귀 검증은 `mailbox.test.ts`, `peer-delivery.test.ts`, `codex-peer-runtime.test.ts`, `claude-peer-channel.test.ts`, `claude-hooks.test.ts`, `terminal-shell.test.ts`, `peer-status.test.ts` 및 기존 인용 테스트다. 실제 CLI 검증은 격리한 CLI 홈·작업 폴더·합성 대화·루프백 모의 모델만 사용한다. 실제 SSH나 사용자 대화에 테스트 요청을 보내지 않는다. mock 모델이 생성한 도구 호출을 실제 CLI가 실행한 사실과, 실제 모델이 자연어 요청에서 자율적으로 도구를 선택한 사실을 구분해서 보고한다. CLI 자동 수신·문맥 유지·입력 보존·작업 중 대기·승인 소유권을 별도로 확인한다. Claude의 mock 자격 증명은 실제 계정의 채널 허용 여부를 검증하지 못한다.

## 파일 미리보기의 창 크기와 경로 해석

1.7.5의 `Modal`은 portal의 실제 `modal-backdrop`에 선택적인 `backdropClassName`·`backdropStyle`을 적용한다. `ResourcePreview`가 미리보기 전용 클래스와 CSS 크기 변수를 여기로 전달하며, React 부모의 DOM 상속에 의존하지 않는다. 독립 창은 100vw·100dvh와 flex로 채우고 본창 fallback만 저장된 미리보기 크기·크기 조절을 사용한다. 일반 입력 대화상자의 portal·초점·키보드 동작은 유지한다.

`Files.preview`는 정확한 요청 경로의 stat이 ENOENT·ENOTDIR·SFTP code 2일 때만 보정한다. 절대·홈 경로와 점 경로 요소는 보정하지 않는다. 현재 폴더부터 최대 16개 상위 디렉터리의 `.git` 디렉터리 또는 worktree 포인터 파일로 가장 가까운 저장소를 찾고 루트 기준 같은 파일을 확인한다. 루트가 없거나 해당 파일이 없다면 현재 폴더 basename과 요청의 첫 폴더가 같은 한 단계 중복만 확인한다. 저장소 경계는 넘지 않고 권한 오류는 그대로 전달한다. 현재 폴더의 실제 파일이 항상 우선하며 다운로드·업로드·일반 경로 해석에는 이 보정을 적용하지 않는다. 성공 응답의 `resolvedFrom`으로 UI 기준 폴더를 갱신하고 이후 문서 내 링크는 실제 `data.path`의 부모를 기준으로 연다.

검증은 합성 로컬 파일과 모의 SFTP로 현재 경로 우선·프로젝트 루트·worktree·중복 폴더·명시적 경로 보존·권한 오류를 확인한다. 격리된 데이터·포트·프로필의 Electron에서 실제 Ctrl+클릭, 독립 창의 전체 영역·창 크기 변경·내부 스크롤·Ctrl+휠·중첩 문서 링크, 본창 fallback의 크기 조절과 일반 입력 대화상자를 검증한다. 사용자 앱·터미널·SSH에는 테스트 입력을 보내지 않는다.

## 폴더 전체 업로드와 탐색기 오류

1.7.6의 `useFileDrop`은 drop 이벤트 안에서 네이티브 entry를 즉시 캡처하고 비동기로 하위 폴더를 읽는다. directory reader가 빈 배열을 반환할 때까지 모든 배치를 읽어 100개 이후 파일도 포함한다. `UploadSelection`은 원본 File과 상대경로, 빈 폴더 목록을 별도로 보관한다. 폴더 선택기의 `webkitRelativePath`도 같은 계획으로 변환한다. 드롭 당시 서버와 대상 폴더를 고정하며 화면 전환 중인 오래된 탐색 결과는 적용하지 않는다.

인증된 POST `/files/upload-plan`은 대상 경로·폴더 목록·파일별 상대경로와 크기를 검증한다. 파일/폴더 합계 100,000개·목록 JSON 24MB, 상대경로 4096자·128단계 이내다(2.0.80 이전: 10,000개·파일당 512MB·1MB). 파일 크기 제한은 없다. 절대경로·점 경로·제어문자·중복·부모 누락을 거부하고 선택한 대상 폴더를 canonical 경로로 확인한다. 모든 최상위 이름의 충돌을 lstat으로 확인한 뒤 새 폴더만 부모부터 만든다. 기존 폴더와 병합하지 않으며 새 파일은 조각 업로드의 wx 임시 파일과 덮어쓰지 않는 이름 바꾸기로 보호한다. 로컬은 네이티브 경로, SSH는 POSIX/SFTP를 사용하고 셸 명령을 실행하지 않는다. 준비 단계 실패·클라이언트 중단은 이 요청이 만든 빈 폴더만 역순 rmdir으로 정리한다. 파일 전송이 시작된 뒤에는 완료한 파일·폴더를 보존한다.

탐색기와 넓은 파일 화면은 동일한 업로드 계획을 사용하고 파일별 진행·실패·취소를 표시한다. 업로드 오류가 폴더 재조회 성공 때문에 지워지지 않도록 하며, `SSH_AUTH_REQUIRED` 또는 실제 인증 실패에만 인증 버튼을 표시한다. 일반 권한·파일 충돌·잘못된 드롭·만료된 웹 토큰은 SSH 재인증으로 안내하지 않는다. 숨김 항목만 있는 디렉터리도 빈 화면 대신 숨김 파일 설정을 안내한다.

경로 자동 완성은 세 탐색기에 들어간다. 사이드바 `DirectoryTree`("파일 탐색기", 사용자가 주로 쓰는 곳, 2.0.51), `FilesBrowser`(서버 파일 화면), IDE 탐색기다. 사이드바에서 삭제한 뒤에는 그 부모 폴더만 다시 읽고, 지운 폴더 아래의 펼침 상태는 정리한다. 2.0.50의 경로 자동 완성(`PathSuggestInput`, `path-suggest.ts`)은 입력을 마지막 구분자 기준으로 나눈다. 앞부분은 목록을 읽을 폴더이고, 상대경로·이름만 입력하면 화면의 폴더나 IDE 작업 폴더 기준이다. 뒷부분과 이름이 앞에서부터 일치하는 항목을 먼저, 이름에 들어 있는 항목을 그다음에 최대 50개 보여 준다. 폴더 목록은 기존 목록 API(서버 파일은 `/files`, IDE는 편집기 `tree`)를 150ms 지연으로 읽고 범위(서버·작업 폴더)별로 24개까지 캐시한다. 앞의 요청은 취소한다. 강조한 항목이 없을 때의 Enter는 원래 폼 제출이다.

삭제·폴더 다운로드는 다음과 같다.
- **삭제:** POST `/api/hosts/:id/files/delete` → `Files.remove`. 경로를 정규화한 뒤 루트와 로그인 홈 자체는 거부한다. 로컬 폴더는 `fs.rm` 재귀(링크를 따라가지 않음), SSH 폴더는 SFTP lstat 확인 뒤 `rm -rf -- '경로'`로 지우고, 파일·링크는 unlink한다. UI는 항상 확인 창을 거친다.
- **폴더 다운로드:** GET `/api/hosts/:id/files/download-folder` → `Files.downloadFolder`. 압축은 파일이 있는 쪽에서 스트림으로 만든다. SSH는 `tar -czf - -C 부모 -- 이름`, Windows 로컬은 `System32\tar.exe --format zip`이다. 첫 데이터가 오기 전에 끝나면(도구 없음 등) 빈 파일 대신 오류를 돌려주고, 응답이 끊기면 압축 프로세스를 멈춘다.
- **IDE 탐색기:** `IdeWorkspace`는 선택 속성 `onDownload`·`onDelete`가 있을 때만 우클릭 메뉴를 보인다. `DesktopIdeView`는 위 호스트 파일 API를 연결한다. 삭제 후에는 그 폴더만 다시 읽고 루트면 트리를 새로 읽는다.

검증은 `files-remove.test.ts`(로컬 합성 폴더, junction을 따라가지 않음), `path-suggest.test.ts`, `directory-tree.browser.test.ts`, `files-browser.browser.test.ts`, `ide-explorer.browser.test.ts`(합성 API)로 한다. SSH 쪽 `tar`·`rm` 실행은 실제 서버로 검증하지 않았다.

검증은 합성 entry의 다중 배치·빈 폴더·숨김 파일·파일 읽기 실패, 로컬 업로드의 실제 바이트·충돌 사전 확인·잘못된 경로·취소, 모의 SFTP의 POSIX 경로·새 폴더 정리를 포함한다. 별도의 데이터·프로필·포트에서 Electron 네이티브 폴더 드롭과 폴더 선택기로 실제 테스트 파일을 전송하고 두 탐색 화면의 오류·인증 표시를 확인한다. 실제 사용자 서버·터미널에는 테스트 파일을 올리지 않는다.

## AI 실행 승인 기본값

1.11.1의 `AutoApproval`은 위 서버 기본값과 별도의 세션별 실시간 응답기다. UI 인증 PATCH `/api/terminals/:id/auto-approval` 또는 새 터미널 생성의 `autoApprove`만 활성화한다. MCP 도구로 설정할 수 없다. 현재 터미널의 `agentSessionId`와 인증된 네이티브 PermissionRequest의 session_id를 모두 확인한 뒤 `Requests.acceptAutomatically`로 allow 응답을 기록한다. 기존 훅 응답 경로가 이 결정을 소비해 CLI에 반환한다. 키 입력, 화면 문자열 탐지, CLI 실행 옵션 변경은 하지 않는다. 일반 질문·계획 도구·다른 터미널·이전 대화 요청은 제외한다.

agy는 Harbor로 PermissionRequest를 보내지 않는다(2.0.49). 그래서 관리형 Bash의 `agy` 함수(`antigravity-approval.ts`의 `agyBashFunction`)가 실행마다 `mktemp -d`로 임시 폴더를 만들어 `.agents/hooks.json`과 `harbor-approval.py`를 쓰고 `--add-dir`로 붙인 뒤, 종료하면 지운다. 사용자의 `~/.gemini` 설정·훅은 바꾸지 않는다. agy 1.5.20에서 실제로 확인한 동작은 다음과 같다.
- 추가한 폴더의 훅은 폴더 신뢰 없이 적용된다.
- PreToolUse 훅 출력별 동작:
  - `{"decision":"auto_approve"}`는 허용 창을 건너뛴다. `allow`로는 건너뛰지 않는다.
  - 출력이 없으면 agy 기본 판단과 허용 창이 유지된다.
  - `{}`나 깨진 JSON은 도구를 차단한다.
- 사용자 거부 규칙은 `auto_approve`보다 우선한다.
- 훅은 셸 환경 변수를 그대로 받는다.
- 훅 입력의 `conversationId`는 presence lock UUID와 같다.

스크립트는 이벤트·대화 ID·도구 이름만 `/bridge/antigravity`에 훅 토큰으로 보낸다(명령·파일 내용 제외, 프록시 무시, 5초 제한). `{"decision":"auto_approve"}` 응답일 때만 그대로 출력하고 그 밖의 모든 경우에는 아무것도 출력하지 않는다. 서버(`AutoApproval.approveTool`)는 다음을 모두 만족할 때만 승인한다. 그 밖에는 204를 돌려준다.
- 정책이 켜져 있다.
- 터미널이 `antigravity`다.
- `agentSessionId`가 훅의 대화 ID와 같고, 정책의 세션과도 같다.
- 도구가 질문·계획 이름(`ask`, `question`, `user_input`, `plan`)이 아니다.

받은함 요청은 만들지 않고 수락 건수만 늘린다. 하위 명령(`acp`, `models`, `-p` 등), python3가 없을 때, 관리형 하위 프로세스는 원래 명령 그대로 실행한다. 이미 열린 셸에는 이전 함수가 남는다. Windows 로컬 PowerShell 터미널의 agy는 아직 대상이 아니다.

응답은 `answeredBy=automatic`으로 저장하며 `consumed`는 훅이 응답을 읽었다는 뜻이다. 자동 수락 수는 실행 성공 수가 아니다. 저장 실패에서는 허용하지 않고 자동화를 끈다. 정책은 메모리에만 유지하며 대화 교체·터미널 종료·백엔드 재시작 시 해제한다. UI 새로고침은 유지한다. 오래된 네이티브 승인창이나 로그인/신뢰 등 훅이 제공하지 않는 확인은 자동 응답할 수 없다. 훅 제한은 분당 600회로 MCP 호출/메시지 발송 제한과 분리해 정상 도구 승인 연속 처리로 메시지 quota를 소모하지 않는다.

`npx.cmd tsx --test src/server/auto-approval.test.ts src/server/requests.test.ts src/server/claude-hooks.test.ts src/server/codex-peer-runtime.test.ts src/client/terminal-auto-approval.browser.test.ts src/client/cli-approval.browser.test.ts`로 양쪽 CLI의 인증된 HTTP 훅에 allow가 실제 반환되는지, 대기 요청·35회 연속 요청·켜기/끄기·옆 세션·질문·실패·대화 전환·브라우저 조작을 검증한다. 실제 사용자 작업이나 계정 호출 대신 합성 네이티브 훅 이벤트를 사용한다.

1.11.0의 `HostConfig.cliApprovalMode`는 선택적 `native | full-access`이며 없으면 기존 CLI 설정을 유지한다. UI 인증이 필요한 PATCH `/api/hosts/:id/cli-approval`만 명시적으로 값을 저장한다. 이 경로는 연결 설정 변경과 분리해 열린 터미널을 닫거나 자격 증명을 지우지 않는다. 에이전트 MCP·메시지·공동 작업 보고서에 이 설정을 변경하거나 승인 요청에 대신 답하는 도구를 추가하지 않는다.

`Terminals.create`는 호스트 설정을 복사하고 `TerminalInfo.cliApprovalMode`에 실행 당시 값을 보존한다. Windows PowerShell 및 관리형 SSH Bash의 Codex 래퍼는 `-c approval_policy="never" -c sandbox_mode="danger-full-access"`를 CLI와 관리형 app-server 양쪽에 전달한다. Claude 래퍼는 `--permission-mode bypassPermissions`를 전달한다. 명시적인 사용자의 CLI 옵션은 뒤에 유지한다. 전역 CLI 파일 변경, 승인 화면 키 입력, 이미 열린 세션·tmux의 모드 변경은 수행하지 않는다. 자동 설정을 적용할 수 없는 대체 셸 경로는 오류를 표시한다. 터미널 배지는 시작 설정이며 런타임 권한 관측값으로 해석하지 않는다.

`npx.cmd tsx --test src/server/cli-approval.test.ts src/server/terminal-shell.test.ts src/server/terminal-shell-peer.test.ts src/server/claude-hooks.test.ts src/server/codex-peer-runtime.test.ts src/client/cli-approval.browser.test.ts`로 저장·복원, 연결 보존, Windows/SSH 실제 argv, 이어가기, UI 명시적 저장·취소·오류와 기존 네이티브 승인 경계를 확인한다. 실제 사용자 CLI·서버에서 자동 승인 실험을 하지 않고 합성 실행 파일·격리 브라우저를 사용한다.

## PDF 미리보기와 탐색기 드롭

1.10.7의 HTML은 `Files.preview`의 별도 종류로 구분하고 `HtmlPreview`가 인증된 POST `/files/html`로 문서 폴더에만 유효한 URL을 받는다. `/html-preview/:capability/...`는 앱 토큰을 노출하지 않는 읽기 전용 GET/HEAD 경로이며 1시간·최대 64개 연결로 제한한다. 1.10.9부터 파일 크기 제한과 전체 Buffer 수집을 제거하고 `Files.htmlResource`가 검증된 경로·크기·지연 생성 읽기 스트림을 반환한다. 연결 생성과 HEAD는 본문을 읽지 않으며 GET은 `pipeline`으로 64KB 단위 backpressure·취소를 처리한다. 단일 Range는 206/Content-Range, 잘못된 범위는 416으로 응답한다. 원문 보기는 Range와 클라이언트 읽기 상한을 함께 사용해 서버가 Range를 무시하더라도 512KB에서 중단한다. 이 경로만 opaque frame의 Origin:null과 모듈·fetch용 CORS를 허용하고 기존 API의 출처·토큰 검사는 유지한다. MIME 허용 목록과 realpath로 상위 폴더·숨김 경로·symlink 이탈을 막는다. iframe 및 HTTP CSP 모두 `sandbox allow-scripts`를 사용하며 `allow-same-origin`·폼·팝업·상위 창 이동은 허용하지 않는다. CSP의 로컬 리소스/연결 범위는 발급된 문서 폴더 URL에 한정하고 HTTPS CDN은 허용한다. [iframe sandbox](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/iframe), [CSP sandbox](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Security-Policy/sandbox).

`npx.cmd tsx --test src/server/html-preview.test.ts src/server/files.test.ts src/server/links.test.ts src/client/html-preview.browser.test.ts`로 실제 Electron 팝업·CSS·이미지·ES 모듈·JSON·버튼·원문·새로고침, 부모 DOM/API 접근 차단과 모의 SFTP POSIX 경로를 검증한다. 브라우저 테스트는 자체 프로필·파일·서버만 사용하고 Windows DPI에 따른 CDP iframe 클릭 좌표 오차를 피하도록 테스트 실행에만 scale factor 1을 사용한다.

PDF는 `Files.preview`에서 텍스트로 읽지 않고 종류·절대경로를 반환한다. 독립 미리보기 창은 인증된 `/files/pdf` 스트림을 iframe으로 표시한다. 이 응답만 SAMEORIGIN framing을 허용하고, 데스크톱의 `preview=1` 창에서만 내장 PDF 플러그인과 같은 출처 frame을 허용한다. 다른 창의 보안 설정은 유지한다. 데스크톱 main 변경은 새로고침만으로 적용되지 않으며 앱을 다시 실행해야 한다.

`useFileDrop`이 트리·크게 보기의 외부 파일 드롭을 공통 처리한다. 폴더 행은 해당 폴더, 파일 행은 부모 폴더, 빈 영역은 현재 폴더를 대상으로 삼고 행에서 전파를 막아 중복 업로드를 방지한다. 트리의 닫힌 폴더는 700ms 머무르면 펼친다. 업로드 완료 시 대상 목록만 갱신하여 다른 트리의 펼친 상태를 유지한다. 내부 파일 드래그와 외부 업로드를 구분한다.

회귀 검증은 상대·절대 PDF 경로와 바이너리 보존, 인증 없는 PDF 요청 거부, 실제 내장 뷰어 표시, 하위 폴더·빈 영역의 정확한 드롭 경로와 중복 방지, hover 펼치기 및 업로드 후 트리 상태를 포함한다. 실제 데스크톱·빌드된 백엔드·클라이언트 컴포넌트를 격리한 데이터·포트로 검사한다. 로컬 검증을 실제 SSH 검증으로 보고하지 않는다.

## 검증과 민감정보 점검

Setup은 빌드 성공 후 `scripts/create-desktop-shortcut.ps1`로 Windows Desktop known folder에 Harbor.lnk를 저장한다. 바로가기는 숨긴 PowerShell에서 저장소의 `Start-Harbor-Desktop.ps1`을 실행하므로 업데이트 후 같은 경로를 사용한다. `-NoLaunch`에서도 바로가기는 만들며, 생성 실패는 경고로 처리한다. 검증 시 Setup/Update 또는 helper의 `-DesktopDirectory`를 격리된 폴더로 지정하고 실제 사용자 바로가기를 테스트용으로 교체하지 않는다. 공백·한글 설치 경로, 반복 생성, 실제 launcher 실행을 확인한다.

Claude 제목 우선순위는 공식 Claude 2.1.258 배포 파일의 resume picker에서 확인한 agentName → customTitle → aiTitle → summary → first prompt를 따른다. `ai-title` 레코드를 빠뜨리면 `<command-name>` 같은 초기 명령이 제목으로 노출된다. 제목과 목록의 짧은 미리보기만 정리하고 저장된 대화 원문은 수정하지 않는다. [공식 세션 문서](https://code.claude.com/docs/en/sessions)의 이름·생성 제목 설명도 참고한다.

```powershell
npm.cmd run build
node --import tsx --test --test-timeout=90000 --test-concurrency=1 src/server/*.test.ts src/client/*.test.ts
node scripts/verify-claude-api.mjs
git add <검토한 파일들>
npm.cmd run audit:publication
git diff --cached --stat
git diff --cached
```

감사 도구는 Git 인덱스의 파일만 검사한다. 민감한 줄을 로그나 대화에 그대로 출력하지 않는다. 새 문서·스크립트는 .gitignore와 scripts/audit-publication.mjs의 허용 목록을 함께 갱신한다. 데이터·로그·스크린샷·런타임·배포 바이너리를 `git add -f`로 포함하지 않는다. 테스트 계정·주소는 합성 예제로 쓴다.

설치/업데이트 스크립트를 바꾸면 별도의 깨끗한 클론에서 Setup -NoLaunch, 새 커밋으로 Update -NoLaunch, 사용자 데이터 보존, 수정된 소스 보호를 검증한다. 현재 쓰는 앱의 node_modules를 재설치하거나 사용자 세션을 종료하지 않는다.

## 완료 답변 조판과 글꼴 유지보수

1.8.1 회귀 방지: 모든 tmux 제어 대상은 `tmuxTarget()`의 `=세션명:` 형태를 사용한다. `=세션명`만 쓰면 실제 tmux의 창 대상 파서에서 `set-option`은 실패하고 `display-message`는 빈 필드를 성공 코드로 돌려줄 수 있다. 상태 응답은 pane_dead가 0·1인지 검사한다. 모의 SSH 실행기도 이 잘못된 대상 표기를 거부한다. 실제 tmux 검증 시에는 전용 무작위 소켓·합성 셸을 사용하고 기존 사용자 세션에는 입력하지 않는다.

Codex CLI 도움말이 `--no-daemon`을 제공하면 `resume`은 네이티브 공유 서버 선택을 유지한다. 이미 공유 서버가 보유한 대화를 별도 app-server에 강제로 재개하면 writer lock 충돌이 생긴다. 별도 서버를 쓰는 새 대화와 구분하고, 이 재개는 받은함 확인 방식으로 보고한다. 잠금 파일 삭제나 기존 소유 프로세스 종료로 우회하지 않는다.

사용자가 `--remote`를 직접 주면 TUI는 이미 실행 중인 app-server에 붙고, 훅과 MCP 서버도 그 서버 안에서 실행된다. 그러면 이 터미널의 SessionStart·MCP initialize가 Harbor에 오지 않는다. 2.0.45까지는 `--remote`를 help/version처럼 보고 없이 통과시켜서 터미널이 Codex로 표시되지 않았다. 2.0.46부터 두 launcher는 `--remote` 값을 읽고 실행 보고를 한 번 보낸 뒤 사용자가 입력한 그대로 실행한다. 전용 app-server는 만들지 않는다. 기본 daemon 소켓인 `unix://`는 `app-server proxy`가 닿는 곳이라 `shared`로, 다른 주소(`ws://`, `unix://경로`)는 `unavailable`로 보고한다. `resume <UUID>`가 있으면 그 ID를 함께 보내며 `--last`이면 보내지 않는다. 이 함수는 터미널 셸을 만들 때 정의되므로 이미 열린 셸(유지 tmux 포함)에는 이전 함수가 남는다.

`claude-rich-mod.ts`는 공식 `ui.render`·`turn.step` 모드를 생성한다. 관리형 PowerShell/Bash 래퍼가 해당 실행에만 `--plugin-dir`를 추가하며 CLI 인수·모델·effort·승인 정책을 보존한다. 완성된 `AssistantMessage`는 세션 훅 인증으로 `/bridge/rich`에, 쓰고 있는 글은 `/bridge/live`에 보낸다(2.6.1). 브리지는 현재 Claude 대화 ID를 검사한다. 실제 DOM의 행 배치 확인 뒤 native Box로 교체한다. `rows-v2`의 모든 행은 높이 1의 Box 안에 Text를 놓아 위치를 표시한다. Text에 허용되지 않는 height 속성을 직접 주지 않는다. 입력·도구 승인·스트림은 유지한다.

`RichTerminals`는 터미널·대화·답변·열 수와 원문을 개인 캐시에 보관한다. `TerminalTypeset`과 `richFragments`는 현재 xterm 화면에 실제 남아 있는 연속된 답변 행만 표시한다. 첫 행이 화면 밖이어도 행 번호로 해당 문서 부분을 찾으며 입력·요약 행까지 칠하지 않는다. 넓었던 과거 답변도 현재 너비 안에서 표시한다. 표시와 선택은 같은 Markdown·KaTeX DOM이고 PNG·SVG 복제와 투명 선택 레이어는 제거했다. 비동기 이미지·Mermaid를 기다린 뒤 최초 행을 확보하고, 이후 크기 변경은 내부 스크롤로 제공한다. 구버전 모드 요청은 원문으로 돌아가며 접힌 조판 카드로 호환한다. 파일 링크는 해당 블록의 서버·cwd를 사용한다. 회귀 테스트 `terminal-rich-layout.browser.test.ts`는 격리 Electron에서 긴 한국어 표의 행·후속 문장 경계, 첫 마커가 없는 긴 답변, 입력 보호, 원문·수식 선택, 요약 후 제거·크기 변경을 확인한다.

Codex `CodexPeerRuntime.onAnswer`는 검증된 주 대화의 `item/completed`·`agentMessage`만 받고 다른 스레드·추론·계획·중복 알림을 제외한다. 네이티브 출력 교체 훅을 검증하지 못했으므로 같은 터미널 안의 접을 수 있는 카드로 표시한다. 이를 Claude와 동일한 TUI 교체 지원이라고 설명하지 않는다. 새 추론·입력 전송·추가 대화 생성은 없다.

글꼴 원본·고정 커밋·해시·OFL 고지는 `public/fonts/README.md`에 있다. 정적 파일은 그대로 배포하고 출처·해시 테스트를 함께 갱신한다. 폰트 CDN에 의존하지 않는다. `Typography` 설정 변경은 기존 xterm 옵션과 fit만 갱신하며 PTY를 다시 만들지 않는다. 문서 Ctrl+휠 배율은 별도로 유지한다.

회귀 검증에는 네이티브 Claude 모드·실제 CLI 플러그인 검증, 정확한 PowerShell/Bash 인수 전달, 인증·세션 범위·레이아웃 실패·개인 캐시 복원, Codex 주 스레드 완료 이벤트를 포함한다. 네이티브 CLI 전체 경로는 격리한 HOME·프로필·포트와 로컬 모의 모델을 사용하며 실제 사용자·SSH 세션이나 유료 추론에 테스트를 보내지 않는다. 모의 UI 이벤트 성공만으로 실제 CLI 화면의 교체를 주장하지 말고 네이티브 버퍼·표시 위치·최종 화면을 확인한다.

## 터미널 스크롤과 현재 대화 원본

1.10.4: 전체 화면 CLI가 CUP와 EL로 행을 덮어쓰면 xterm에 이전 페이지의 `isWrapped`가 남을 수 있다. 이를 addon-serialize의 연속 문자열로 변환하면 화면 복원 중 행이 이동하고 조판 표식과 다른 글자가 섞인다. `terminal-screen-alternate.ts`는 alternate 화면의 현재 `baseY`부터 셀 좌표를 복원하고, 선택용 줄바꿈 메타데이터를 별도로 재현한다. 셀을 그리는 동안 자동 줄바꿈·삽입 모드를 끄고 마지막에 원래 모드·스크롤 영역·커서를 복원한다. 정상 셸의 scrollback은 기존 직렬화를 유지한다. 불완전한 넓은 글자나 빈 마지막 셀의 pending-wrap처럼 손실 없이 표현할 수 없는 상태는 원래 출력·크기 변경 기록을 반환한다.

이 오류는 표시 조각만 늘려서는 해결되지 않는다. 원격의 새 출력과 새로 구독한 snapshot을 구분해 검사한다. `terminal-screen.test.ts`는 이전 직렬화가 실패하는 동일한 합성 재그리기, 셀·색상·모드·후속 출력·셸 복귀와 편집 조합을 확인한다. `terminal-rich-layout.browser.test.ts`는 실제 서버 snapshot을 브라우저 복원 함수에 전달해 모든 행과 조판·입력 영역을 확인한다. 기존 세션에 테스트 입력을 보내지 않는다. 백엔드 변경은 정식 설치본을 갱신하고 다음 앱 시작에 적용하며, 프런트엔드 자산 교체나 Ctrl+R만으로 적용됐다고 보고하지 않는다.

1.8.4의 `checkDurableSession`은 tmux 3.2a의 `error connecting to … (No such file or directory)`와 이전 버전의 소켓 부재 문구를 `LC_ALL=C`로 판별한다. 관련 없는 ENOENT·권한·연결 거부는 `management`로 보존한다. Linux `/proc/net/unix`에 해당 전용 소켓이 남아 있으면 소켓 파일이 없어도 살아 있는 서버일 수 있으므로 부재로 판정하지 않는다. 원격 상태 확인의 성공 응답도 검증하며, 원래 세션을 새 CLI로 대체하지 않는다. 명시적 닫기는 실제 종료 또는 확인된 부재에서만 registry를 지우고 일시적 실패에서는 자동 재연결을 복구한다. 상태의 `connectionIssue`는 연결 성공 시 지우고 재연결 API의 오류 분류를 UI까지 전달한다. 비밀번호 창은 실제 인증 오류에만 사용한다.

회귀 검증은 실제 셸에서 tmux 진단 문자열·종료 코드 판별, 부재 세션의 닫기, 권한 오류 시 보존, 닫기 실패 뒤 같은 PID 재접속을 포함한다. 실제 원격 tmux 3.2a 검증에는 무작위 전용 소켓과 합성 셸만 사용한다. 소켓 unlink를 시험한다면 소유 UID·소켓 종류·전용 이름을 먼저 검사하고 해당 전용 서버만 복구·정리한다. 기존 사용자 소켓이나 프로세스에 신호를 보내거나 터미널 입력을 주입하지 않는다. 서버 가동 시간과 프로세스 부재는 현재 상태의 근거이며 과거 재부팅 원인을 확정하는 근거는 아니다.

1.8.3의 관리형 tmux는 생성 및 attach에서 세션별 `mouse on`을 적용한다. Claude fullscreen은 일반 터미널의 scrollback이 아닌 앱 내부에서 대화를 스크롤한다. `mouse off`와 대체 화면의 짧은 버퍼를 대화 삭제로 처리하거나 키 입력·모델 재실행으로 복구하지 않는다. 실제 사용자 세션을 조사할 때는 버퍼 행 수·마우스 모드·저장된 메시지 수 등 필요한 메타데이터만 읽고 본문·자격 증명을 출력하지 않는다.

`TerminalConversation`은 기존 인증된 `/hosts/:hostId/history/:nativeSessionId?provider=...` 읽기 API를 사용한다. 현재 터미널의 ID·서버·제공자·대화에 바인딩하고 컴포넌트 key와 AbortController로 이전 대화의 늦은 응답을 차단한다. 이전 페이지는 중복 ID를 합쳐 앞에 추가하고 읽던 스크롤 위치를 유지한다. 로딩·오류는 기존 기록과 입력을 지우지 않는다. 같은 터미널 mount에 portal로 표시하여 기존 로컬 복사·번호 인용 경로를 유지하고 입력창은 덮지 않는다. 새 CLI·추론·사용자 프롬프트를 만들지 않는다.

Claude의 요약된 대화를 다시 열면 네이티브 뷰가 요약 이전 기록을 제공하지 않을 수 있다. 저장된 JSONL의 이전 사용자·답변 레코드는 `ClaudeHistory`에서 계속 읽는다. 이 동작을 실제 삭제·scrollback 손실과 구분한다. 회귀 검증은 요약 경계 전후 원문, 페이지 순서·재시도·대화 전환 취소, native 입력 초안 보존과 실제 SSH·tmux의 휠 전달을 포함한다.

## GitHub에 게시

Git for Windows의 GitHub 인증이 설정된 환경:

```powershell
git commit -m "Describe the user-visible change"
git push origin main
```

작업 브랜치를 사용했다면 검토·병합 후 main에 반영한다. 사용자 업데이트는 main에 올라온 내용만 받는다. push 실패를 성공으로 기록하지 않는다. 인증이 필요하면 Git Credential Manager의 브라우저 로그인을 사용하고 토큰·비밀번호를 파일이나 명령에 넣지 않는다.

선택적으로 버전 기준점을 태그로 남길 수 있다:

```powershell
git tag -a v1.0.1 -m "Harbor 1.0.1"
git push origin v1.0.1
```

태그나 GitHub Release 작성은 main 게시와 별도다. 실제로 게시하지 않았다면 생성했다고 보고하지 않는다. 태그만 올려서는 사용자 코드가 업데이트되지 않는다.

## 에이전트가 GitHub 연결 도구로 게시할 때

이 환경에서는 일반 git push 인증이 없지만 연결된 GitHub 앱의 쓰기 권한으로 최초 게시했다. 도구 이름·사용 가능 여부는 세션마다 다시 확인한다.

1. 대상 저장소와 원격 main SHA, 쓰기 권한을 확인한다. 이전 세션의 SHA를 재사용하지 않는다.
2. 로컬 변경을 커밋하고 감사를 통과한 파일만 `git show HEAD:<path>`로 읽는다.
3. 기존 원격 tree를 기반으로 변경 파일의 blob/tree를 만든다. 바이너리나 Unicode 변환이 우려되는 파일은 base64 blob으로 전송한다.
4. 생성한 tree SHA를 `git rev-parse 'HEAD^{tree}'`와 비교한다. 다르면 파일별 SHA를 비교해 수정하고 같아지기 전에는 main을 이동하지 않는다.
5. 현재 원격 main을 부모로 커밋을 만든 뒤 ref를 **force 없이** 갱신한다. 경쟁 변경으로 실패하면 새 main을 받아 통합·재검증한다.
6. `git fetch origin` 후 `git diff --exit-code HEAD origin/main`으로 내용이 일치하는지 확인한다.
7. API 커밋은 로컬 커밋과 SHA가 달라질 수 있다. 작업 트리가 깨끗하고 내용이 정확히 동일한 경우에만 로컬 기존 HEAD를 백업 브랜치로 남기고 `git reset --soft origin/main`으로 이력을 맞춘다. 사용자 변경이 있으면 자동 정리하지 않는다. upstream은 origin/main으로 설정한다.

기존 공개 저장소에 초기 README를 다시 만들거나 전체 tree를 무심코 교체하지 않는다. 파일 삭제는 의도적으로 검토한 경우에만 한다. 외부 게시 권한은 해당 사용자 작업 지시 범위를 따른다.

## 실행 파일 배포와 완료 보고

관리자 AI의 공동 작업 도구는 `research-manager.ts`에 있다. 2.6.0부터 끝나지 않은 공동 작업이 있을 때만 목록에 나오고, `harbor_lab_launch`는 팀을 만든다. `harbor_lab_hosts`, `harbor_lab_launch`, `harbor_lab_status`, `harbor_lab_control`은 인증된 터미널의 네이티브 host/provider/session으로 소유권을 판별한다. launch는 항상 새 Claude·Codex를 만들며 기존 대화 연결 기능과 구분한다. `requestId`와 입력 지문을 공동 작업에 저장하여 같은 요청의 병렬 호출·재시도·앱 재시작으로 중복 실행하지 않는다. 새 요청 ID는 새 작업이다. 두 설정의 사전 검증을 마친 뒤 작업 공간과 CLI를 만들고, 일부 생성 실패 시 생성한 터미널만 정리한다. 정리 실패는 터미널 ID와 함께 보고한다.

관리자는 참여자가 아니므로 참여자 전용 context/report 권한을 부여하지 않는다. 자신의 공동 작업만 조회·제어하고, 참여자는 하위 공동 작업을 재귀 생성할 수 없다. 종료는 scheduler 일시정지 후 소유한 동일 네이티브 대화의 터미널만 닫는다. 사용자 전용 pendingDecision을 관리자 directive로 지우거나 answer로 처리할 수 없다. 새 실행·종료 도구를 기존 데이터 교환용 자동 승인 allowlist에 추가하지 않는다. 종료는 미완료를 완료로 바꾸지 않으며 모델 보고와 실제 검증을 구분한다. `harbor_lab_status(waitMs)`는 최대 25초의 진행 조회이며 관리자 턴을 영구 실행하거나 자동 재개하지 않는다.

관리자 기능 검증은 `npx.cmd tsx --test src/server/research-manager.test.ts src/server/research-lab.test.ts src/server/research-settings.test.ts`로 수행한다. 합성 네이티브 연결과 실제 MCP HTTP, 연구 배정·최종 검토 경로를 사용하므로 유료 모델 호출이나 사용자 SSH 세션 접속이 없다. 도구 실행 경로 검증을 실제 모델의 지시 이행·연구 품질 검증으로 보고하지 않는다.

드래그·스크롤 회귀 검증은 Chromium이 설치된 개발 환경에서 `node scripts/verify-selection-scroll.mjs`로 실행한다(`npx playwright install chromium`으로 테스트 브라우저 준비). 일반 버퍼는 로컬 스크롤을, 전체 화면 CLI는 휠 입력에 응답해 실제 행을 다시 그리는 합성 제공자를 사용한다. **선택이 남아 있는지만 검사하면 스크롤 차단을 놓친다.** 실제 화면 위치 변경과 여러 페이지·역방향 이동 후 복사 문자열의 정확성, 경계 드래그, 지연된 응답·마우스 해제, 일반 휠 및 조판 선택을 함께 검사한다. `terminal-selection-pages.test.ts`는 고정 머리말·입력창 제외, 중복·누락 없는 행 연결, 한글·이모지·줄바꿈, 불명확한 화면의 연결 거부를 검사한다. 산출물은 `.cache/selection-scroll`에만 저장한다.

전체 화면 선택은 `terminal-app-selection.ts`에서 휠을 한 번씩 전달하고 실제 재그리기를 기다리며, `terminal-selection-pages.ts`가 겹치는 고유 행과 이미 관찰한 내용을 검증해 이어 붙인다. 네이티브 선택은 현재 보이는 부분의 강조이며 복사·인용은 별도로 유지한 전체 선택을 읽는다. 임의로 좌표만 복원하거나 저장 대화를 추정해 삽입하지 않는다. 버퍼 변경·크기 변경·새 입력·해제 시 상태를 정리하고 컴포넌트 종료 때 남은 휠·타이머를 취소한다.

실제 네이티브 회귀 검증은 Windows에서 `node scripts/verify-native-selection.mjs`로 실행한다. PATH의 `codex.exe`를 쓰거나 `HARBOR_NATIVE_CODEX`로 실행 파일을 지정한다. 별도 Codex 홈·Git 작업 폴더·합성 대화를 `.cache`에 만들고 로컬 더미 제공자로 재개하므로 실제 계정·대화·서버에 접근하거나 모델 답변을 생성하지 않는다. CLI의 최초 폴더 신뢰는 이 격리 폴더에서만 처리하고 샌드박스 설치 안내는 Esc로 닫는다. 다중 스크롤·역방향 이동 중 강조와 선택 원문의 누락·중복을 검사한다. 1.10.1의 단순 합성 화면은 통과해도 실제 CLI의 공백 재그리기에서 실패했으므로 두 검증을 함께 유지한다.

행 비교는 명시적인 끝 공백과 비어 있는 셀을 동일하게 취급하지만 원문 셀·선행 들여쓰기를 바꾸지 않는다. 빈 구분 행으로 영역을 확장할 때 반대쪽 화면과의 이동을 확인해 고정 입력창까지 포함하지 않는다. 휠 전송이 네이티브 강조를 지우므로 응답 전 현재 페이지를 다시 강조한다. 동기화된 재그리기(DEC 2026)는 종료 표식을 확인하며, xterm의 자체 화면 갱신 타임아웃 이후에도 최대 5초의 경계 유예를 둔다. 실제 선택문이 변경되거나 연결을 확인할 수 없는 페이지는 기존 원문 보존·안내 경로를 유지한다.

Claude의 `rows-v2` 표식은 답변 위치를 위한 내부 예약이다. `richFragments`는 같은 답변의 모든 연속 구간을 반환하며, 가장 긴 구간만 고르면 나머지 표식이 노출된다. 확인된 예약 행만 조판하고, 오른쪽에 일반 출력이 붙은 행은 그 출력 앞에서 폭을 자르며 중간 줄바꿈·상태·입력 행은 덮지 않는다. `TerminalTypeset`는 구간별 클립을 표시한다. 화면 밖 선택 DOM은 비활성 표시 대신 위치를 옮겨 유지하고, `richSelectedText`는 동일 답변 복제 DOM의 선택 끝점을 하나의 원문 범위로 대응시켜 중복 복사를 막는다. `terminal-rich-layout.browser.test.ts`는 실제 Electron/xterm에서 모든 표식 위치의 조판, 일반 출력 비침범, 구간 간 정·역방향 복사와 화면 밖 선택, 수식·표·글꼴 변경을 확인한다. 합성 재그리기는 reset도 write 큐에 넣어 앞서 대기 중인 화면과 순서가 뒤집히지 않게 한다.

클라이언트만 바뀐 긴급 수정은 실행 중 백엔드와의 호환성을 격리한 구버전 설치본에서 먼저 확인할 수 있다. 적용할 때 실제 실행 EXE 경로와 서버가 반환하는 index의 해시를 확인하고, 기존 index를 `.cache`에 백업한다. 새 해시 자산을 추가하되 기존 자산은 지우지 않고 index만 원자적으로 교체한다. 사용자가 Ctrl+R로 화면을 갱신하기 전에는 실행 중 화면이 바뀌지 않는다. 이 방식은 SSH·백엔드를 재시작하지 않으며 백엔드 버전 표시는 유지된다. 다음 앱 시작용 정식 설치본·바로가기도 별도로 갱신하고 화면 패치, 설치 버전, 실행 버전을 구분해 보고한다.

공동 작업의 기본 결정 정책은 AI 위임이다. 후보 목록은 고정 하드웨어·예산·보호 자원과 구분하며 후보 전환·확대·실험 선택·허용된 계획 수행에 일반 사용자 승인을 다시 요구하지 않는다. `ResearchLabs.delegateDecision`은 구체적인 고정 제약 변경 없는 `scope-change`를 지속 가능한 `researchDecision`과 동료 질문으로 바꾼다. 실제 고정 제약 변경은 `constraintChange.category`, 사용자 목표·완료 기준·지시·검토한 배경에 있는 제약의 원문, 변경 내용을 요구하며 기존의 실제 동료 답변 검증을 유지한다. 의미 해석은 모델의 판단이므로 이 검증을 완전한 자연어 제약 판별기로 설명하지 않는다.

공동 작업의 `harbor_request`는 `routeQuestion`으로 원래 네이티브 동료에게 전달한다. 사용자 `Requests` 레코드를 만들거나 가짜 사용자 답변을 반환하지 않는다. 답장은 기존 `PeerDelivery.result`로 조회하며 질문의 실제 작성자·대화 ID·지시 버전을 확인한다. 준비·공동 작업 밖 질문과 네이티브 승인 훅은 기존 경로다. 같은 검토의 반복은 새 근거·접근을 고르는 작업 배정으로 이어지며 기준 충족·실제 최종 검토 없이 완료 처리하지 않는다. 구버전의 일반 범위 변경 대기 기록은 재시작 후 일시정지로 복구하여 기존 대화와 보고서를 보존하고 연결·계속 진행으로 이어간다.

회귀 검증에는 후보 전환의 사용자 중단 방지, 방향 선택 질문의 실제 동료 전달·답장 조회·중복 방지, 고정 제약 변경과 외부 허가의 실제 사용자 대기, 과거 기록 복구, 반복 검토, 네이티브 승인 유지가 포함된다. 격리한 합성 두 제공자 대화·MCP·브라우저·설치본을 사용하고 실제 사용자 연구나 SSH 서버에 테스트 요청을 보내지 않는다. 도구 경로 검증과 실제 모델의 자율적인 연구 품질을 구분한다.

작업표시줄 고정은 버전별 release 폴더의 EXE를 직접 가리킬 수 있다. `create-desktop-shortcut.ps1`는 같은 설치의 `release/.../Harbor.exe` 대상만 최신 선택 실행기로 갱신한다. Windows shell-item 바로가기는 TargetPath가 비어 있을 수 있으므로 System.Link.TargetParsingPath도 확인한다. 다른 설치의 고정은 수정하지 않는다. 격리한 DesktopDirectory를 전달한 테스트는 PinnedDirectory도 명시해야 실제 작업표시줄을 건드리지 않는다. 새 창은 AppUserModelID와 relaunchCommand로 해당 설치의 고정 실행기를 제공한다.

실행기는 선택된 실제 resources/app/package.json 또는 소스 설치의 package.json과 서버 health 버전을 비교한다. `-CheckOnly`는 창을 띄우지 않고 진단 JSON을 출력한다. 데스크톱도 단일 인스턴스 잠금 전에 버전을 확인하여 새 EXE가 예전 프로세스로 조용히 흡수되지 않게 한다. 불일치에서 안내만 표시하고 기존 서버·터미널은 종료하지 않는다. 토론 탭의 공동 작업 누락 사례처럼 새 설치본과 실제 실행 버전이 다르면 앱 종료·재실행 여부와 작업표시줄 대상을 함께 확인한다.

`npm.cmd run build:desktop`은 release 아래에 전체 앱 폴더를 만든다. EXE 하나만 전달하지 않는다. 빌드 산출물은 Git 소스에 넣지 않고 필요하면 별도로 ZIP/Release 자산으로 제공한다. 사용자 데이터가 포함되지 않았는지 패키지 내용을 검사한다.

마지막 보고에는 버전, 원격 커밋 링크, 검증 결과, 사용자의 업데이트 명령을 남긴다. 소스 게시, 설치본 교체, 실행 프로세스 재시작 여부를 구분한다. 실행 중인 사용자 앱을 임의로 재시작하지 않는다.

화면 연결은 SSH 수명과 구분한다. `SocketWatchdog`는 open 12초·replay 30초·주기 응답 45초를 확인하며, 서버가 `connectionMonitoring`을 제공할 때만 주기 응답을 요구한다. 예전 서버의 정상 유휴 소켓을 강제로 재연결하지 않는다. 화면 재연결은 입력·SSH reconnect/close API를 호출하지 않고 새 WebSocket과 필요할 때 xterm 뷰만 만든다. 복원 쓰기는 취소 신호·시간 제한을 가지고 이전 연결의 대기 Promise를 해제한다. `useHarbor`의 bootstrap도 12초 제한과 세대 검사를 사용한다. 서버는 15초 heartbeat/pong을 확인하되 서버 이벤트 루프가 늦어진 직후에는 한 주기 여유를 둔다.

터미널 뷰는 `subscribe.state=false`로 자신이 사용하지 않는 전체 AppState 방송을 제외한다. 메인 구독은 종전처럼 전체 상태를 받고 같은 20ms 안의 갱신을 합친다. 내용이 그대로인 상태는 다시 보내지 않는다(`state-messages.ts`). CLI의 인증된 요청마다 방송이 예약되지만 대부분 바뀐 것이 없고, 메시지함까지 담긴 상태는 1MB를 넘는데, 창은 받을 때마다 전부 해석하고 App을 다시 렌더링한다. 그래서 상태에 요청마다 바뀌는 값(마지막 요청 시각 등)을 넣지 않는다. 상태를 다시 구독한 소켓은 그사이 바뀐 것이 있으면 바로 받는다. `view-connections.jsonl`은 허용한 reason/code/terminalId/시각만 기록하며 분당 건수와 파일 크기를 제한한다. 사용자 대화·주소·token·원래 예외 메시지를 추가하지 않는다. `npx.cmd tsx --test src/client/socket-watchdog.test.ts src/server/view-connections.test.ts`와 빌드 후 `node scripts/verify-view-recovery.mjs`로 검증한다. 후자는 독립 백엔드·Electron·ConPTY에서 최초 replay 누락과 close 이벤트 없는 연결 정지를 재현하며, 같은 프로세스 보존·키보드 미전송·상태 방송 제외·자동 복구를 확인한다. 기존 사용자 앱이나 SSH 서버를 테스트 대상으로 쓰지 않는다.

Codex의 네이티브 Mermaid 지원 범위와 Harbor 브라우저의 Mermaid 지원 범위는 다르다. 완료 답변 구독이 없는 기존 네이티브 세션에서도 지원 불가 안내가 보이면 `TerminalDiagramFallback`이 현재 host/session의 저장 기록을 읽는다. ANSI 출력에서 그림 소스를 복원하거나 예약 행·입력을 주입하지 않는다. 일반 화면에서 주기적으로 기록을 조회하지 않으며, 저장 지연은 최대 세 번 읽고 수동 재시도를 제공한다. 완결된 Mermaid fence가 있는 최종 assistant 메시지만 사용한다. 현재 대화가 바뀌면 컴포넌트 키로 상태를 분리하고 늦은 응답을 취소한다. `npx.cmd tsx --test src/client/terminal-diagrams.test.ts src/client/terminal-diagrams.browser.test.ts src/client/terminal-rich-layout.browser.test.ts`로 그림 조판·저장 지연·세션 전환·입력 비침범과 기존 Claude 조판을 함께 검증한다.


## 계정·작업 텔레메트리 (1.18.25)

'host-insights.ts'는 Codex account/config RPC만 사용하며 thread/start·resume을 호출하지 않습니다. 설정 쓰기는 컨텍스트/압축 세 키만 허용하고 config/batchWrite로 병합합니다. Claude는 공식 statusline의 rate_limits를 우선 사용하며, 없을 때 호스트 안에서 OAuth usage를 조회합니다. 토큰 갱신·재로그인·자격 증명 파일 쓰기는 하지 않습니다. 인증 정보·프로세스 환경·전체 명령행은 API 응답에 포함하지 않습니다.

'terminal-work.ts'는 세션 토큰의 SHA-256 비교를 원격 호스트 내부에서 수행하고 Linux /proc의 같은 UID만 조회합니다. Windows는 owned PTY worker PID의 자손만 조회합니다. 조회 실패는 기존 수치를 유지하고 오류를 표시합니다. 숨긴 패널에서는 타이머만 대기하며 네트워크 요청을 보내지 않습니다. 테스트는 합성 프로세스·대화·별도 Electron 프로필로 수행하고 사용자 Harbor를 종료하지 않습니다.

annotation 저장 스냅샷은 기존 v1 레코드도 읽으며 displayNumber와 namespace nextLabel을 선택 필드로 추가합니다. 고유 내부 번호는 계속 증가하고 프롬프트 전송 성공 후 표시 번호만 초기화합니다. 구버전 hook 정규식과 호환되는 첫 표기 및 고유 ref 접미사를 함께 전달합니다. 보존된 과거 레코드는 같은 텍스트를 반환하며 잘린 참조는 차단합니다.
