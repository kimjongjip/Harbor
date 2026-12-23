import { useId, useState, type FormEvent, type ReactNode } from "react";
import { Modal } from "./Dialogs";
import { AgentPicker, FlatSelect, type AgentChoice } from "./AgentPicker";
import { keepChoices, memberChoices, tooLong } from "./team-start";
import { useFeed } from "./team-data";
import { Text, useRoom } from "./team-parts";
import { overLimit } from "./team-words";
import {
  TEAM_AT_ONCE_MAX,
  TEAM_DUTY_SIZE,
  TEAM_JOB_SIZE,
  teamAccessNames,
  teamAccesses,
  teamRoleNames,
  teamRoles,
  type TeamAccess,
  type TeamRole,
} from "../shared/team";
import "./team-page.css";

const Field = ({
  title,
  wide,
  children,
}: {
  title: string;
  wide?: boolean;
  children: ReactNode;
}) => (
  <div className="team-field" data-wide={wide || undefined}>
    <small>{title}</small>
    {children}
  </div>
);
const numbers = (choices: readonly number[], now: number) =>
  [...new Set([...choices, now])].sort((a, b) => a - b);
/** A moment as `<input type="datetime-local">` writes it. */
const local = (at: number | undefined) =>
  at ? new Date(at - new Date(at).getTimezoneOffset() * 60_000).toISOString().slice(0, 16) : "";

/** The goal, and what the user can still change about the team. */
export function TeamSettings({ hosts, onClose }: { hosts: string; onClose(): void }) {
  const { feed, over } = useRoom();
  const team = useFeed(feed, (feed) => feed.team!);
  const form = useId();
  const [limits, setLimits] = useState(team.limits);
  const [until, setUntil] = useState(() => local(team.limits.until));
  const [rules, setRules] = useState(team.rules || "");
  const [check, setCheck] = useState(team.check || "");
  const [access, setAccess] = useState<TeamAccess>(team.access);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const wrong = tooLong({ rules, check });
  const here = team.members.filter((member) => member.state !== "left").length;
  const host = hosts
    .split("\n")
    .find((line) => line.startsWith(`${team.hostId}\t`))
    ?.split("\t")[1];
  async function save(event: FormEvent) {
    event.preventDefault();
    const end = until ? new Date(until).getTime() : undefined;
    // An end that has passed is refused only when it is a new one.
    if (end && end <= Date.now() && until !== local(team.limits.until))
      return setError("끝낼 시각이 이미 지났습니다.");
    const { members, atOnce, keep } = limits;
    const changed = {
      ...(rules.trim() === (team.rules || "") ? {} : { rules: rules.trim() }),
      ...(check.trim() === (team.check || "") ? {} : { check: check.trim() }),
      ...(access === team.access ? {} : { access }),
      limits: {
        members,
        atOnce: Math.min(atOnce, members),
        keep,
        ...(until === local(team.limits.until) ? {} : { until: end ?? null }),
      },
    };
    setBusy(true);
    setError("");
    try {
      await feed.act("", changed, "PATCH");
      onClose();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }
  const keep = (provider: "claude" | "codex", name: string) => (
    <Field title={`${name} 남길 사용량`}>
      <FlatSelect
        label={`${name} 남길 사용량`}
        value={String(limits.keep[provider])}
        disabled={over}
        onChange={(value) =>
          setLimits({ ...limits, keep: { ...limits.keep, [provider]: Number(value) } })
        }
      >
        {numbers(keepChoices, limits.keep[provider]).map((n) => (
          <option key={n} value={n}>
            {n ? `${n}%` : "안 남김"}
          </option>
        ))}
      </FlatSelect>
    </Field>
  );
  return (
    <Modal title="목표와 설정" onClose={onClose} wide>
      <form id={form} className="modal-body team-settings" onSubmit={save}>
        <Field title="목표" wide>
          <Text text={team.goal} lines={8} />
        </Field>
        <Field title="일하는 곳" wide>
          <p>
            {host && `${host} · `}
            <code>{team.cwd}</code>
          </p>
        </Field>
        <Field title="바꿀 수 없는 조건" wide>
          <textarea
            className="flat-input"
            aria-label="바꿀 수 없는 조건"
            placeholder="없음"
            rows={1}
            disabled={over}
            value={rules}
            onChange={(event) => setRules(event.target.value)}
          />
        </Field>
        <Field title="검사 명령" wide>
          <input
            className="flat-input"
            aria-label="검사 명령"
            placeholder="리더가 정함"
            spellCheck={false}
            disabled={over}
            value={check}
            onChange={(event) => setCheck(event.target.value)}
          />
        </Field>
        <Field title="인원">
          <FlatSelect
            label="인원"
            value={String(limits.members)}
            disabled={over}
            onChange={(value) => setLimits({ ...limits, members: Number(value) })}
          >
            {numbers(memberChoices, limits.members).map((n) => (
              <option key={n} value={n}>{`최대 ${n}명`}</option>
            ))}
          </FlatSelect>
          {!over && limits.members < here && (
            <small>지금 {here}명입니다. 줄이려면 팀원을 눌러 내보내세요.</small>
          )}
        </Field>
        <Field title="동시에">
          <FlatSelect
            label="동시에"
            value={String(Math.min(limits.atOnce, limits.members))}
            disabled={over}
            onChange={(value) => setLimits({ ...limits, atOnce: Number(value) })}
          >
            {Array.from({ length: Math.min(TEAM_AT_ONCE_MAX, limits.members) }, (_, n) => (
              <option key={n} value={n + 1}>{`${n + 1}명`}</option>
            ))}
          </FlatSelect>
        </Field>
        {keep("claude", "Claude")}
        {keep("codex", "Codex")}
        <Field title="끝낼 시각">
          <input
            className="flat-input"
            type="datetime-local"
            aria-label="끝낼 시각"
            disabled={over}
            value={until}
            onChange={(event) => setUntil(event.target.value)}
          />
        </Field>
        <Field title="할 수 있는 일">
          <FlatSelect
            label="할 수 있는 일"
            value={access}
            disabled={over}
            onChange={(value) => setAccess(value as TeamAccess)}
          >
            {teamAccesses.map((one) => (
              <option key={one} value={one}>
                {teamAccessNames[one]}
              </option>
            ))}
          </FlatSelect>
        </Field>
        {(wrong || error) && <p role="alert">{wrong || error}</p>}
      </form>
      <footer className="modal-footer">
        <button type="button" className="button" onClick={onClose}>
          닫기
        </button>
        {!over && (
          <button className="button primary" form={form} disabled={busy || !!wrong}>
            저장
          </button>
        )}
      </footer>
    </Modal>
  );
}

/** A member the user brings in himself. */
export function AddMember({ onClose }: { onClose(): void }) {
  const { feed, hostId } = useRoom();
  const form = useId();
  const [role, setRole] = useState<TeamRole>("maker");
  const [job, setJob] = useState("");
  const [duty, setDuty] = useState("");
  const [choice, setChoice] = useState<AgentChoice>({ provider: "claude" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const long = overLimit(job, TEAM_JOB_SIZE) || overLimit(duty, TEAM_DUTY_SIZE);
  async function add(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await feed.act("/members", {
        role,
        ...(job.trim() ? { job: job.trim() } : {}),
        ...(duty.trim() ? { duty: duty.trim() } : {}),
        ...choice,
      });
      onClose();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }
  return (
    <Modal title="팀원 더하기" onClose={onClose}>
      <form id={form} className="modal-body team-settings" onSubmit={add}>
        <Field title="역할">
          <FlatSelect label="역할" value={role} onChange={(value) => setRole(value as TeamRole)}>
            {teamRoles
              .filter((one) => one !== "leader")
              .map((one) => (
                <option key={one} value={one}>
                  {teamRoleNames[one]}
                </option>
              ))}
          </FlatSelect>
        </Field>
        <Field title="한마디로">
          <input
            className="flat-input"
            aria-label="맡을 일을 한마디로"
            placeholder="예: 화면 만들기"
            value={job}
            onChange={(event) => setJob(event.target.value)}
          />
        </Field>
        <Field title="맡을 일" wide>
          <textarea
            className="flat-input"
            aria-label="맡을 일"
            placeholder="무엇을 책임지는지 한두 문장"
            rows={2}
            value={duty}
            onChange={(event) => setDuty(event.target.value)}
          />
        </Field>
        <div className="team-field" data-wide>
          <AgentPicker hostId={hostId} value={choice} onChange={setChoice} label="새 팀원" />
        </div>
        {(long || error) && <p role="alert">{long || error}</p>}
      </form>
      <footer className="modal-footer">
        <button type="button" className="button" onClick={onClose}>
          취소
        </button>
        <button className="button primary" form={form} disabled={!!long || busy}>
          더하기
        </button>
      </footer>
    </Modal>
  );
}
