import React, { useEffect, useRef, useState } from "react";
import { Download, X } from "lucide-react";
import {
  exportBitstream,
  exportVcd,
  pickExportPath,
  previewExport,
} from "../api/tauri";
import type { FsmProgram } from "../types/fsm";

interface ExportDialogProps {
  open: boolean;
  onClose: () => void;
  program: FsmProgram;
  uioInTrace: number[];
  includeBoot: boolean;
  busMode: boolean;
}

type ExportFormat = "hex" | "bin" | "c_header" | "rp2040_py" | "vcd";

const FORMAT_META: Record<
  ExportFormat,
  { title: string; ext: string[]; defaultSuffix: string; desc: string }
> = {
  hex: {
    title: "Verilog $readmemh State Table (.hex)",
    ext: ["hex"],
    defaultSuffix: "_state_table.hex",
    desc: "65,536 × 9-hex-digit 36-bit words ready for state_machine_core.v or tb_tt_system.v.",
  },
  bin: {
    title: "Raw Packed 40-bit Binary Image (.bin)",
    ext: ["bin"],
    defaultSuffix: "_state_table.bin",
    desc: "320 KiB little-endian binary image (5 bytes per 36-bit ROM word) for flash programming.",
  },
  c_header: {
    title: "RP2040 C/C++ Firmware Header (.h)",
    ext: ["h"],
    defaultSuffix: "_fsm_table.h",
    desc: "Compact 256 × active-states C table + tt_fsm_lookup() for Tiny Tapeout RP2040 SDK.",
  },
  rp2040_py: {
    title: "RP2040 MicroPython State Table (.py)",
    ext: ["py"],
    defaultSuffix: "_fsm_table.py",
    desc: "Compressed MicroPython dictionary (collapses condition-invariant bubbles) for demo board.",
  },
  vcd: {
    title: "IEEE 1364 Simulation Waveform (.vcd)",
    ext: ["vcd"],
    defaultSuffix: "_waveform.vcd",
    desc: "Value Change Dump of clk, state_reg, uio_in, uio_out, uio_oe, rom_addr, and named pins.",
  },
};

export const ExportDialog: React.FC<ExportDialogProps> = ({
  open,
  onClose,
  program,
  uioInTrace,
  includeBoot,
  busMode,
}) => {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [format, setFormat] = useState<ExportFormat>("hex");
  const [preview, setPreview] = useState<string>("Loading preview…");
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    if (open && !dlg.open) {
      setStatusMsg(null);
      dlg.showModal();
    } else if (!open && dlg.open) {
      dlg.close();
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    if (format === "vcd") {
      setPreview(
        `// VCD trace preview\n// Cycles: ${uioInTrace.length} (${busMode ? "9-phase TT bus" : "FSM cycles"})\n// Pins: ${Object.values(program.pins).map((p) => p.name).join(", ")}`,
      );
      return;
    }
    let cancelled = false;
    previewExport(program, format)
      .then((text) => {
        if (!cancelled) setPreview(text);
      })
      .catch((err) => {
        if (!cancelled) setPreview(`Error: ${String(err)}`);
      });
    return () => {
      cancelled = true;
    };
  }, [open, format, program, uioInTrace.length, busMode]);

  const handleSave = async () => {
    const meta = FORMAT_META[format];
    const slug = program.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_|_$/g, "");
    const defaultName = `${slug || "fsm"}${meta.defaultSuffix}`;
    const path = await pickExportPath(defaultName, meta.title, meta.ext);
    if (!path) return;

    setBusy(true);
    setStatusMsg(null);
    try {
      if (format === "vcd") {
        await exportVcd(program, uioInTrace, includeBoot, busMode, path);
        setStatusMsg(`Saved VCD waveform to ${path}`);
      } else {
        const res = await exportBitstream(program, format, path);
        setStatusMsg(
          `Saved ${res.bytes_written.toLocaleString()} bytes (${res.non_zero_words.toLocaleString()} active words) to ${res.path}`,
        );
      }
    } catch (err) {
      setStatusMsg(`Export failed: ${String(err)}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="export-dialog-title"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <div className="modal-header">
        <h1 id="export-dialog-title">Compile &amp; Export Bitstream</h1>
        <button
          type="button"
          className="btn icon-only"
          onClick={onClose}
          aria-label="Close export dialog"
        >
          <X size={15} />
        </button>
      </div>

      <div className="modal-body">
        <div className="field-row">
          <label className="field-label" htmlFor="export-format-select">
            Output Target Format
          </label>
          <select
            id="export-format-select"
            className="select"
            value={format}
            onChange={(e) => setFormat(e.target.value as ExportFormat)}
          >
            {(Object.keys(FORMAT_META) as ExportFormat[]).map((key) => (
              <option key={key} value={key}>
                {FORMAT_META[key].title}
              </option>
            ))}
          </select>
          <span className="muted" style={{ fontSize: 12 }}>
            {FORMAT_META[format].desc}
          </span>
        </div>

        <div className="field-row">
          <span className="field-label">Preview</span>
          <pre className="code-preview scroller">{preview}</pre>
        </div>

        {statusMsg && (
          <div
            style={{
              padding: "8px 10px",
              borderRadius: 6,
              background: "var(--accent-soft)",
              fontSize: 12,
            }}
          >
            {statusMsg}
          </div>
        )}
      </div>

      <div className="modal-footer">
        <button type="button" className="btn" onClick={onClose} autoFocus>
          Close
        </button>
        <button
          type="button"
          className="btn primary"
          onClick={handleSave}
          disabled={busy}
        >
          <Download size={14} />
          {busy ? "Writing…" : "Save File…"}
        </button>
      </div>
    </dialog>
  );
};
