import { providerName as agentLabel } from "../shared/agent-provider";
import { useEffect, useState } from "react";
import {
  BookOpen,
  Check,
  Copy,
  Download,
  LoaderCircle,
  RefreshCw,
  Search,
} from "lucide-react";
import type { HostView } from "../shared/types";
import {
  SKILL_CATALOG,
  skillFolder,
  skillInvocation,
  type SkillProvider,
  type SkillLibraryStatus,
  type SkillInstallResult,
} from "../shared/skill-catalog";
import {
  SKILL_SOURCES,
  skillSource,
  skillSourceUrl,
} from "../shared/skill-sources";
import { Modal } from "./Dialogs";
import { api, ApiError } from "./api";
import "./skill-library.css";
import { CodexContextSettings } from "./HostInsights";

export function SkillLibraryButton({ host }: { host: HostView }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        className="host-skills-button"
        aria-label={`${host.name} 스킬 설치·사용법`}
        title="스킬 설치·사용법"
        onDoubleClick={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation();
          setOpen(true);
        }}
      >
        <BookOpen size={15} />
        <span>스킬</span>
      </button>
      {open && (
        <SkillLibraryDialog
          key={host.id}
          host={host}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

export function SkillLibraryDialog({
  host,
  onClose,
}: {
  host: HostView;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("전체");
  const [sourceFilter, setSourceFilter] = useState("all");
  const [sort, setSort] = useState("research");
  const [target, setTarget] = useState("both");
  const [selected, setSelected] = useState<string[]>([]);
  const [status, setStatus] = useState<SkillLibraryStatus>();
  const [refresh, setRefresh] = useState(0);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [results, setResults] = useState<SkillInstallResult[]>([]);
  const [copied, setCopied] = useState("");
  const providers: SkillProvider[] =
    target === "all" ? ["claude","codex","antigravity"] : target === "both" ? ["claude", "codex"] : [target as SkillProvider];
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError("");
    api<SkillLibraryStatus>(
      `/hosts/${encodeURIComponent(host.id)}/skills`,
      undefined,
      "GET",
      controller.signal,
    )
      .then(setStatus)
      .catch((e) => {
        if (controller.signal.aborted) return;
        setStatus(undefined);
        setError(
          e instanceof SyntaxError ||
            (e instanceof ApiError && e.status === 404)
            ? "작업을 마친 뒤 Harbor를 다시 실행하면 스킬을 설치할 수 있습니다."
            : (e as Error).message,
        );
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [host.id, refresh]);
  const filtered = SKILL_CATALOG.filter(
    (skill) =>
      (category === "전체" || skill.category === category) &&
      (sourceFilter === "all" ||
        (skill.source || "anthropic") === sourceFilter) &&
      `${skill.title} ${skill.id} ${skill.description} ${skillSource(skill.source).name}`
        .toLowerCase()
        .includes(query.toLowerCase()),
  ).sort((a, b) =>
    sort === "stars"
      ? skillSource(b.source).stars - skillSource(a.source).stars
      : sort === "name"
        ? a.title.localeCompare(b.title, "ko")
        : Number(b.category.includes("연구")) -
          Number(a.category.includes("연구")),
  );
  const installable = selected.filter((id) =>
    providers.some(
      (provider) => status?.skills[id]?.[provider] === "available",
    ),
  );
  const copy = async (text: string, key: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(key);
    } catch {
      setError("복사하지 못했습니다. 표시된 예시를 직접 선택해 복사하세요.");
    }
  };
  const install = async () => {
    setBusy(true);
    setError("");
    setResults([]);
    try {
      const response = await api<{ results: SkillInstallResult[] }>(
        `/hosts/${encodeURIComponent(host.id)}/skills/install`,
        { ids: installable, providers },
      );
      setResults(response.results);
      setRefresh((value) => value + 1);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title="스킬 라이브러리"
      subtitle={host.name}
      wide
      isolateEvents
      backdropClassName="skill-library-backdrop"
      onClose={() => {
        if (!busy) onClose();
      }}
    >
      <div className="skill-library-body">
        <CodexContextSettings hostId={host.id} compact />
        <div className="skill-utilities">
          <details className="skill-help">
            <summary>사용법</summary>
            <div className="skill-help-grid">
              <section>
                <h4>직접 지정</h4>
                <p>
                  <strong>Claude Code</strong>{" "}
                  <code>/pdf 이 문서의 표를 추출해줘</code>
                </p>
                <p>
                  <strong>Codex CLI</strong>{" "}
                  <code>$pdf 이 문서의 표를 추출해줘</code>
                </p>
                <p>설치한 스킬이 보이지 않으면 CLI를 새로 여세요.</p>
              </section>
              <section>
                <h4>로그인</h4>
                <p>
                  <strong>Claude Code</strong> <code>claude auth login</code>
                </p>
                <p>
                  <strong>Codex CLI</strong>{" "}
                  <code>codex login --device-auth</code>
                </p>
              </section>
            </div>
            <div className="skill-help-links">
              <a
                href="https://code.claude.com/docs/en/skills"
                target="_blank"
                rel="noreferrer"
              >
                Claude 스킬 안내 ↗
              </a>
              <a
                href="https://learn.chatgpt.com/docs/build-skills"
                target="_blank"
                rel="noreferrer"
              >
                Codex 스킬 안내 ↗
              </a>
              <a
                href="https://code.claude.com/docs/en/authentication"
                target="_blank"
                rel="noreferrer"
              >
                Claude 로그인 ↗
              </a>
              <a
                href="https://learn.chatgpt.com/docs/auth"
                target="_blank"
                rel="noreferrer"
              >
                Codex 로그인 ↗
              </a>
            </div>
          </details>
        </div>
        <div className="skill-install-settings">
          <label>
            설치할 AI
            <select
              aria-label="설치할 AI"
              value={target}
              disabled={busy}
              onChange={(e) => setTarget(e.target.value)}
            >
              <option value="both">Claude + Codex 둘 다</option>
              {status?.roots.antigravity && <option value="all">Claude + Codex + Antigravity</option>}
              <option value="claude">Claude Code</option>
              <option value="codex">Codex CLI</option>
              {status?.roots.antigravity && (
                <option value="antigravity">Antigravity CLI</option>
              )}
            </select>
          </label>
          <details className="skill-install-roots">
            <summary>설치 위치</summary>
            {providers.map((provider) => (
              <div key={provider}>
                <strong>{agentLabel(provider)}</strong>
                <code>
                  {status?.roots[provider] ||
                    (provider === "claude"
                      ? "~/.claude/skills"
                      : provider === "antigravity"
                        ? "~/.gemini/antigravity-cli/skills"
                        : "~/.agents/skills")}
                </code>
              </div>
            ))}
            <p>모든 프로젝트에 적용됩니다.</p>
          </details>
          <button
            className="icon-button"
            type="button"
            aria-label="스킬 설치 상태 새로고침"
            title="설치 상태 새로고침"
            disabled={busy || loading}
            onClick={() => setRefresh((value) => value + 1)}
          >
            <RefreshCw size={16} />
          </button>
        </div>
        {error && (
          <div className="form-error" role="alert">
            {error}
          </div>
        )}
        {status?.errors &&
          providers.map(
            (provider) =>
              status.errors?.[provider] && (
                <div key={provider} className="form-error" role="alert">
                  {agentLabel(provider)}: {status.errors[provider]}
                </div>
              ),
          )}
        {loading && (
          <div className="skill-feedback" role="status">
            <LoaderCircle size={15} className="skill-spinner" />
            불러오는 중…
          </div>
        )}
        {!!results.length && (
          <section
            className="skill-results"
            role="status"
            aria-label="스킬 설치 결과"
          >
            <strong>설치 결과</strong>
            {results.map((r) => (
              <div
                key={`${r.id}-${r.provider}`}
                className={r.state === "error" ? "skill-result-error" : ""}
              >
                {r.state === "installed"
                  ? "설치 완료"
                  : r.state === "existing"
                    ? "기존 폴더 보존"
                    : "설치 실패"}{" "}
                · {r.id} ({agentLabel(r.provider)})
                {r.message && `: ${r.message}`}
              </div>
            ))}
          </section>
        )}
        <div className="skill-filters">
          <label>
            <Search size={17} />
            <input
              aria-label="스킬 검색"
              placeholder="스킬 검색"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
          <select
            aria-label="스킬 분야"
            value={category}
            onChange={(e) => setCategory(e.target.value)}
          >
            {[
              "전체",
              "연구",
              "AI·시스템 연구",
              "문서·데이터",
              "디자인",
              "개발",
              "업무·학습",
            ].map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
          <select
            aria-label="스킬 출처"
            value={sourceFilter}
            onChange={(e) => setSourceFilter(e.target.value)}
          >
            <option value="all">모든 출처</option>
            {SKILL_SOURCES.map((source) => (
              <option key={source.id} value={source.id}>
                {source.name}
              </option>
            ))}
          </select>
          <select
            aria-label="스킬 정렬"
            value={sort}
            onChange={(e) => setSort(e.target.value)}
          >
            <option value="research">연구 우선</option>
            <option value="stars">저장소 별 수순</option>
            <option value="name">이름순</option>
          </select>
        </div>
        <div className="skill-cards">
          {filtered.map((skill) => {
            const origin = skillSource(skill.source),
              guide = skill.kind === "guide";
            const checked = selected.includes(skill.id),
              available = providers.some(
                (provider) =>
                  status?.skills[skill.id]?.[provider] === "available",
              );
            return (
              <article
                key={skill.id}
                className={`skill-card ${checked ? "selected" : ""}`}
                data-skill-id={skill.id}
              >
                <label className="skill-card-heading">
                  {!guide && (
                    <input
                      type="checkbox"
                      aria-label={`${skill.title} 선택`}
                      checked={checked}
                      disabled={busy || !available}
                      onChange={() =>
                        setSelected((current) =>
                          checked
                            ? current.filter((id) => id !== skill.id)
                            : [...current, skill.id],
                        )
                      }
                    />
                  )}
                  <div>
                    <h4>{skill.title}</h4>
                  </div>
                </label>
                <div className="skill-card-source">
                  <a
                    href={skillSourceUrl(skill.source)}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {origin.name} ↗
                  </a>
                  <span title="저장소의 별 수">
                    ★{" "}
                    {new Intl.NumberFormat("en", {
                      notation: "compact",
                      maximumFractionDigits: 1,
                    }).format(origin.stars)}
                  </span>
                </div>
                <p>{skill.description}</p>
                <div className="skill-badges">
                  {guide ? (
                    <span>직접 설치</span>
                  ) : (
                    providers.map((provider) => {
                      const state = status?.skills[skill.id]?.[provider];
                      if (state !== "installed" && state !== "existing")
                        return null;
                      return (
                        <span key={provider} data-state={state}>
                          {state === "installed" && <Check size={12} />}
                          {agentLabel(provider)} ·{" "}
                          {state === "installed" ? "설치됨" : "기존 폴더 있음"}
                        </span>
                      );
                    })
                  )}
                  {skill.source === "openrig" && (
                    <span>OpenRig 별도 설치</span>
                  )}
                </div>
                <details className="skill-card-details">
                  <summary>사용법</summary>
                  <div>
                    {guide ? (
                      <>
                        <p>프로젝트의 터미널에서 직접 실행하세요.</p>
                        <div className="skill-example">
                          <span>터미널</span>
                          <code>{skill.guideCommands?.join("\n")}</code>
                          <button
                            type="button"
                            className="icon-button"
                            aria-label={`${skill.title} 연결 명령 복사`}
                            onClick={() =>
                              void copy(
                                skill.guideCommands?.join("\n") || "",
                                `${skill.id}-guide`,
                              )
                            }
                          >
                            {copied === `${skill.id}-guide` ? (
                              <Check size={14} />
                            ) : (
                              <Copy size={14} />
                            )}
                          </button>
                        </div>
                      </>
                    ) : (
                      (status?.roots.antigravity
                        ? (["claude", "codex", "antigravity"] as const)
                        : (["claude", "codex"] as const)
                      ).map((provider) => (
                        <div className="skill-example" key={provider}>
                          <span>{agentLabel(provider)}</span>
                          <code>{skillInvocation(skill, provider)}</code>
                          <button
                            type="button"
                            className="icon-button"
                            aria-label={`${skill.title} ${provider} 예시 복사`}
                            onClick={() =>
                              void copy(
                                skillInvocation(skill, provider),
                                `${skill.id}-${provider}`,
                              )
                            }
                          >
                            {copied === `${skill.id}-${provider}` ? (
                              <Check size={14} />
                            ) : (
                              <Copy size={14} />
                            )}
                          </button>
                        </div>
                      ))
                    )}
                    {skill.requirements && <p>{skill.requirements}</p>}
                    {skill.caveat && (
                      <p className="skill-caveat">{skill.caveat}</p>
                    )}
                    <a
                      href={`${skillSourceUrl(skill.source)}/tree/${origin.commit}${guide ? "" : `/${skillFolder(skill)}`}`}
                      title={`${origin.commit.slice(0, 7)} · ${origin.license}`}
                      target="_blank"
                      rel="noreferrer"
                    >
                      {guide ? "공식 연결 안내" : "원본 지침"} ↗
                    </a>
                  </div>
                </details>
              </article>
            );
          })}
        </div>
        {!filtered.length && (
          <p className="skill-empty">검색에 맞는 스킬이 없습니다.</p>
        )}
      </div>
      <footer className="modal-footer skill-footer">
        {!!installable.length && <strong>{installable.length}개 선택</strong>}
        <button className="button ghost" disabled={busy} onClick={onClose}>
          닫기
        </button>
        <button
          type="button"
          className="button primary"
          disabled={busy || loading || !status || !installable.length}
          onClick={() => void install()}
        >
          {busy ? (
            <LoaderCircle className="skill-spinner" size={16} />
          ) : (
            <Download size={16} />
          )}
          {busy ? "설치 중…" : "선택한 스킬 설치"}
        </button>
      </footer>
    </Modal>
  );
}
