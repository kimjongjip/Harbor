import { useEffect, useState } from "react";
import { Modal } from "./Dialogs";
import {
  CrewCharacter,
  crewCharacters,
  type CrewCharacterKind,
} from "./CrewCharacter";
import { CrewAgentFacts, crewStatus } from "./CrewAgentFacts";
import { CrewScene } from "./CrewScene";
import { useCrewMotion } from "./crew-motion";
import { crewBreaks, type CrewBreak, type CrewPlay } from "./crew-poses";
import type {
  TerminalAgent,
  TerminalAgentState,
} from "../shared/terminal-agents";

const jobs = [
  "전체 작업을 나누고 결과를 모아요",
  "프롬프트 입력 지연을 분석해요",
  "테스트를 실행하고 결과를 확인해요",
  "에이전트 상태 연결을 검토해요",
  "캐릭터의 움직임을 다듬어요",
  "작업 설명과 토큰 표시를 정리해요",
  "좁은 IDE 화면을 확인해요",
  "변경 내용을 문서에 정리해요",
];
const roles = [
  "메인 · 작업 조율",
  "입력 성능 분석",
  "테스트 실행",
  "상태 연결 검토",
  "캐릭터 디자인",
  "사용량 표시",
  "IDE 화면 검토",
  "문서 정리",
];
export function crewDemoFrame(
  frame: number,
  character: CrewCharacterKind = "cat",
): (TerminalAgent & {
  character: CrewCharacterKind;
  leader: boolean;
  pose?: CrewBreak;
})[] {
  return jobs.map((task, index) => {
    const tick = frame + index * 2,
      phase = tick % 12,
      cycle = Math.floor(tick / 12);
    const state: TerminalAgentState =
      phase < 5
        ? "working"
        : phase < 7
          ? "waiting"
          : phase < 9
            ? "completed"
            : "idle";
    const total = 1200 + index * 1450 + (cycle * 5 + Math.min(phase, 5)) * 210;
    const output = Math.floor(total / 5);
    return {
      id: `demo-${index}`,
      character,
      leader: index === 0,
      name: roles[index],
      state,
      // Each break of each one is another.
      pose:
        state === "idle"
          ? crewBreaks[(index * 3 + cycle) % crewBreaks.length]
          : undefined,
      task,
      activity: ["코드 검토", "명령 실행", "파일 수정"][index % 3],
      tokens: {
        total,
        input: total - output,
        output,
        cached: Math.floor(total / 4),
        scope: "session",
      },
    };
  });
}

const playNames: Record<CrewPlay, string> = {
  pingpong: "탁구 치기",
  catch: "공 주고받기",
  gym: "함께 체조하기",
  chat: "커피 마시며 쉬기",
};
/** Two groups at their break. They change every 15 seconds, not both at once. */
const crewDemoPlays = (frame: number): CrewPlay[] => [
  Math.floor(frame / 6) % 2 ? "catch" : "pingpong",
  Math.floor((frame + 3) / 6) % 2 ? "chat" : "gym",
];

/** Pure local demo: no API calls, agents, conversations or usage writes. */
export function CrewDemo({
  onClose,
  character = "cat",
}: {
  onClose: () => void;
  character?: CrewCharacterKind;
}) {
  const [frame, setFrame] = useState(0),
    [paused, setPaused] = useState(false);
  const moves = useCrewMotion(true),
    playing = moves && !paused;
  useEffect(() => {
    if (!playing) return;
    const timer = setInterval(() => setFrame((value) => value + 1), 2500);
    return () => clearInterval(timer);
  }, [playing]);
  const agents = crewDemoFrame(frame, character);
  const others = crewCharacters
    .filter((kind) => kind !== character)
    .reverse()
    .map((kind) => ({ id: kind, kind }));
  return (
    <Modal
      title="Harbor Crew 미리보기"
      subtitle="캐릭터들이 함께 일하고 쉬는 모습을 둘러보세요."
      onClose={onClose}
      wide
      isolateEvents
      backdropClassName="crew-demo-backdrop"
    >
      <div
        className="crew-demo"
        data-motion={playing ? "on" : "off"}
        data-frame={frame}
      >
        <div className="crew-demo-notice">
          <strong>DEMO</strong>
          <span>
            샘플 작업 · 가상 토큰
            <br />
            실제 에이전트 실행이나 토큰 사용 없이 재생됩니다.
          </span>
        </div>
        <div className="crew-demo-toolbar">
          <span>메인 + 7명 · 작업 / 대기 / 완료</span>
          <div>
            <button
              type="button"
              disabled={!moves}
              onClick={() => setPaused((value) => !value)}
            >
              {paused ? "재생" : "일시정지"}
            </button>
            <button
              type="button"
              onClick={() => setFrame((value) => value + 1)}
            >
              다음 장면
            </button>
            <button type="button" onClick={() => setFrame(0)}>
              처음부터
            </button>
          </div>
        </div>
        <div className="crew-demo-grid">
          {agents.map((agent) => (
            <article
              key={agent.id}
              className={`crew-demo-card${agent.leader ? " leader" : ""}`}
              data-state={agent.state}
            >
              <div className="crew-demo-card-heading">
                <strong>{agent.name}</strong>
                <span className="crew-state">{crewStatus[agent.state]}</span>
              </div>
              <CrewCharacter
                character={agent.character}
                state={agent.state}
                pose={agent.pose}
                // The one who leads does a little of everything.
                activity={agent.leader ? undefined : agent.activity}
                seed={agent.id}
                leader={agent.leader}
              />
              <CrewAgentFacts agent={agent} />
            </article>
          ))}
        </div>
        <div className="crew-demo-breaks">
          {crewDemoPlays(frame).map((play, nth) => (
            <figure key={nth}>
              <CrewScene
                play={play}
                members={
                  nth
                    ? others.slice(2, play === "gym" ? 6 : 5)
                    : others.slice(0, 2)
                }
              />
              <figcaption>{playNames[play]}</figcaption>
            </figure>
          ))}
        </div>
        <p className="crew-demo-footnote">
          실제 화면에서도 같은 캐릭터가 CLI가 알려준 상태에 맞춰 움직입니다.
          커피, 운동, 책, 낮잠은 할 일이 없을 때이고, 손을 들면 답을 기다리는
          것입니다. 함께 노는 모습은 팀 화면에서 볼 수 있습니다.
        </p>
      </div>
    </Modal>
  );
}
