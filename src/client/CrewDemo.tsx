import { useEffect, useState } from "react";
import { Modal } from "./Dialogs";
import { CrewCharacter, crewCharacters, type CrewCharacterKind } from "./CrewCharacter";
import { CrewScene } from "./CrewScene";
import { CrewMotion, useCrewMotion } from "./crew-motion";
import { crewRests, type CrewPlay, type CrewPose } from "./crew-poses";

const span = (minutes: number) =>
  !minutes
    ? "방금"
    : minutes < 60
      ? `${minutes}분`
      : minutes < 24 * 60
        ? `${minutes / 60}시간`
        : "하루 넘게";
/** Every rest with how long it has been when it begins. */
const rests = crewRests.flatMap(([, ...poses], i) =>
  poses.map((pose): [CrewPose, string] => [pose, span(i ? crewRests[i - 1][0] : 0)]),
);
export const crewGallery: readonly (readonly [title: string, readonly [CrewPose, string][]])[] = [
  [
    "일할 때",
    [
      ["think", "생각"],
      ["search", "찾기"],
      ["read", "읽기"],
      ["write", "고치기"],
      ["run", "실행"],
      ["type", "답 쓰기"],
      ["talk", "다른 AI와 대화"],
    ],
  ],
  [
    "알릴 때",
    [
      ["call", "질문 있음"],
      ["cheer", "끝남"],
      ["oops", "실패"],
    ],
  ],
  ["쉴 때 · 쉰 시간", rests],
];
const playNames: Record<CrewPlay, string> = { pingpong: "탁구", chat: "수다" };

/** What the pictures mean, with the chosen character. Nothing is started for it. */
export function CrewDemo({
  onClose,
  character = "cat",
}: {
  onClose: () => void;
  character?: CrewCharacterKind;
}) {
  const [kind, setKind] = useState(character);
  useEffect(() => setKind(character), [character]);
  const others = crewCharacters.filter((one) => one !== kind).map((one) => ({ id: one, kind: one }));
  const me = { id: kind, kind };
  return (
    <Modal
      title="캐릭터 미리보기"
      onClose={onClose}
      wide
      isolateEvents
      backdropClassName="crew-demo-backdrop"
    >
      <CrewMotion.Provider value={useCrewMotion(true)}>
        <div className="crew-demo">
          {crewGallery.map(([title, poses]) => (
            <section key={title}>
              <h3>{title}</h3>
              <div className="crew-demo-grid">
                {poses.map(([pose, name]) => (
                  <figure key={pose}>
                    <CrewCharacter character={kind} pose={pose} seed={pose} />
                    <figcaption>{name}</figcaption>
                  </figure>
                ))}
              </div>
            </section>
          ))}
          <section>
            <h3>여럿이 쉴 때</h3>
            <div className="crew-demo-plays">
              {(["pingpong", "chat"] as const).map((play) => (
                <figure key={play}>
                  <CrewScene
                    play={play}
                    members={
                      play === "pingpong" ? [me, others[0]] : [others[1], others[2], others[3]]
                    }
                  />
                  <figcaption>{playNames[play]}</figcaption>
                </figure>
              ))}
            </div>
          </section>
        </div>
      </CrewMotion.Provider>
    </Modal>
  );
}
