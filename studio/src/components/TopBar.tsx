import React from "react";
import {
  CheckCircle2,
  Download,
  FolderOpen,
  Moon,
  Save,
  Sun,
  SunMoon,
  AlertCircle,
  Cpu,
} from "lucide-react";
import type { CompileReport, ThemePreference, ViewMode } from "../types/fsm";

interface TopBarProps {
  programName: string;
  filePath: string | null;
  dirty: boolean;
  viewMode: ViewMode;
  onChangeViewMode: (mode: ViewMode) => void;
  compileReport: CompileReport | null;
  theme: ThemePreference;
  onCycleTheme: () => void;
  onOpenFile: () => void;
  onSaveFile: () => void;
  onSaveAsFile: () => void;
  onLoadExample: (name: string) => void;
  onNewBlank: () => void;
  onOpenExport: () => void;
}

export const TopBar: React.FC<TopBarProps> = ({
  programName,
  filePath,
  dirty,
  viewMode,
  onChangeViewMode,
  compileReport,
  theme,
  onCycleTheme,
  onOpenFile,
  onSaveFile,
  onSaveAsFile,
  onLoadExample,
  onNewBlank,
  onOpenExport,
}) => {
  const fileLabel = filePath
    ? filePath.split(/[/\\]/).pop() ?? programName
    : `${programName}.fsm.toml`;

  const ok = compileReport?.ok ?? false;

  return (
    <header className="topbar">
      <div className="toolbar-group">
        <div className="brand-badge">
          <Cpu size={16} />
          <span>TT FSM Studio</span>
        </div>

        <div className="file-chip" title={filePath ?? fileLabel}>
          {dirty && <span className="dirty-dot" title="Unsaved changes" />}
          <span>{fileLabel}</span>
        </div>

        <button className="btn" type="button" onClick={onOpenFile} title="Open .fsm.toml">
          <FolderOpen size={14} />
          Open
        </button>
        <button className="btn" type="button" onClick={onSaveFile} title="Save (Cmd/Ctrl+S)">
          <Save size={14} />
          Save
        </button>
        <button className="btn" type="button" onClick={onSaveAsFile}>
          Save As
        </button>

        <select
          className="select"
          aria-label="Load starter example"
          style={{ width: "auto", minWidth: 165 }}
          value=""
          onChange={(e) => {
            const val = e.target.value;
            if (!val) return;
            if (val === "__blank__") {
              onNewBlank();
            } else {
              onLoadExample(val);
            }
          }}
        >
          <option value="" disabled>
            Examples / New…
          </option>
          <option value="coin_turnstile">Coin-Operated Turnstile (Demo)</option>
          <option value="led_counter">Button LED Counter (R-Bank)</option>
          <option value="__blank__">New Blank FSM</option>
        </select>
      </div>

      <div className="toolbar-group">
        <div className="segmented" role="group" aria-label="Workspace view mode">
          <button
            type="button"
            className={viewMode === "visual" ? "active" : ""}
            onClick={() => onChangeViewMode("visual")}
          >
            Visual
          </button>
          <button
            type="button"
            className={viewMode === "split" ? "active" : ""}
            onClick={() => onChangeViewMode("split")}
          >
            Split
          </button>
          <button
            type="button"
            className={viewMode === "text" ? "active" : ""}
            onClick={() => onChangeViewMode("text")}
          >
            Git Text
          </button>
        </div>
      </div>

      <div className="toolbar-group">
        <div
          className={`status-pill ${ok ? "ok" : "err"}`}
          title={
            ok
              ? `Compiled ${compileReport?.total_hw_states} HW states (${compileReport?.non_zero_words} active ROM words)`
              : compileReport?.errors.join("\n") ?? "Not compiled"
          }
        >
          {ok ? <CheckCircle2 size={13} /> : <AlertCircle size={13} />}
          <span>
            {ok
              ? `ROM Ready · ${compileReport?.user_states ?? 0} states`
              : `${compileReport?.errors.length ?? 1} error(s)`}
          </span>
        </div>

        <button
          className="btn primary"
          type="button"
          onClick={onOpenExport}
          disabled={!ok}
          title="Compile & export 64K x 36-bit bitstream"
        >
          <Download size={14} />
          Export Bitstream
        </button>

        <button
          className="btn icon-only"
          type="button"
          onClick={onCycleTheme}
          title={`Theme: ${theme}`}
          aria-label={`Cycle theme (current: ${theme})`}
        >
          {theme === "dark" ? (
            <Moon size={14} />
          ) : theme === "light" ? (
            <Sun size={14} />
          ) : (
            <SunMoon size={14} />
          )}
        </button>
      </div>
    </header>
  );
};
