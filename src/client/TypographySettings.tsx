import { RotateCcw } from "lucide-react";
import { Modal } from "./Dialogs";
import { useTypography } from "./Typography";
import {
  terminalFontFamily,
  typographyBounds,
  type TypographySettings,
} from "./typography-settings";

export default function TypographySettingsDialog({
  onClose,
}: {
  onClose: () => void;
}) {
  const { settings, updateSettings, resetSettings } = useTypography();
  function slider(
    key: keyof typeof typographyBounds,
    name: string,
    label: string,
    unit: string,
  ) {
    return (
      <label className="typography-slider" key={key}>
        <span>
          {label}
          <output>
            {settings[key]}
            {unit}
          </output>
        </span>
        <input
          aria-label={name}
          type="range"
          {...typographyBounds[key]}
          value={settings[key]}
          onChange={(event) =>
            updateSettings({
              [key]: Number(event.target.value),
            } as Partial<TypographySettings>)
          }
        />
      </label>
    );
  }
  return (
    <Modal
      title="글꼴·읽기 설정"
      onClose={onClose}
      backdropClassName="typography-dialog"
    >
      <div className="typography-settings">
        <section>
          <h3>터미널</h3>
          <label className="typography-font-label">
            글꼴
            <select
              aria-label="터미널 글꼴"
              value={settings.terminalFont}
              onChange={(event) =>
                updateSettings({
                  terminalFont: event.target
                    .value as TypographySettings["terminalFont"],
                })
              }
            >
              <option value="d2coding">D2Coding</option>
              <option value="cascadia">Cascadia Code · 설치된 경우</option>
              <option value="consolas">Consolas · 설치된 경우</option>
            </select>
          </label>
          {slider("terminalSize", "터미널 글자 크기", "글자 크기", "px")}
          {slider("terminalLineHeight", "터미널 줄 간격", "줄 간격", "배")}
          <pre
            className="typography-terminal-sample"
            style={{
              fontFamily: terminalFontFamily(settings.terminalFont),
              fontSize: settings.terminalSize,
              lineHeight: settings.terminalLineHeight,
            }}
          >
            한글과 English가 함께 보이는 답변입니다.{"\n"}0O 1Il 0123456789 ·
            ┌──────┐{"\n"}const result = value !== null;
          </pre>
        </section>
        <section>
          <h3>문서·답변</h3>
          {slider("documentSize", "문서 글자 크기", "글자 크기", "px")}
          {slider("documentLineHeight", "문서 줄 간격", "줄 간격", "배")}
          <p className="typography-document-sample">
            한글과 English가 함께 보이는 문서입니다. 두 줄이 넘는 문장으로 글자
            크기와 줄 간격을 확인합니다. 숫자는 0123456789입니다.
          </p>
        </section>
        <section>
          <h3>메뉴·목록</h3>
          {slider("uiSize", "메뉴·목록 글자 크기", "글자 크기", "px")}
        </section>
      </div>
      <footer className="modal-footer">
        <button type="button" className="button" onClick={resetSettings}>
          <RotateCcw size={15} />
          기본값 복원
        </button>
        <button type="button" className="button primary" onClick={onClose}>
          완료
        </button>
      </footer>
    </Modal>
  );
}
