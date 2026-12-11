import React from "react";
import { AlignLeft, GitBranch } from "lucide-react";

interface TextEditorPaneProps {
  tomlText: string;
  parseError: string | null;
  onChangeText: (nextText: string) => void;
  onCanonicalize: () => void;
}

export const TextEditorPane: React.FC<TextEditorPaneProps> = ({
  tomlText,
  parseError,
  onChangeText,
  onCanonicalize,
}) => {
  const lineCount = tomlText.split("\n").length;

  return (
    <section className="text-pane" aria-label="Git-friendly TOML source editor">
      <div className="pane-header">
        <div className="toolbar-group">
          <GitBranch size={13} />
          <span>.fsm.toml Source</span>
          <span className="muted mono" style={{ fontWeight: 400, fontSize: 11 }}>
            ({lineCount} lines)
          </span>
        </div>
        <button
          type="button"
          className="btn"
          style={{ height: 24, padding: "0 8px", fontSize: 11 }}
          onClick={onCanonicalize}
          title="Format TOML deterministically for clean Git diffs"
        >
          <AlignLeft size={12} />
          Format for Git
        </button>
      </div>

      <div className="toml-editor-wrap">
        <textarea
          className="toml-textarea scroller"
          spellCheck={false}
          value={tomlText}
          onChange={(e) => onChangeText(e.target.value)}
          aria-label="FSM TOML program text"
        />
      </div>

      {parseError && (
        <div className="error-banner scroller" role="status">
          {parseError}
        </div>
      )}
    </section>
  );
};
