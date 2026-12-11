import { invoke } from "@tauri-apps/api/core";
import { open, save } from "@tauri-apps/plugin-dialog";
import type {
  CompileReport,
  ExportSummary,
  FsmProgram,
  LoadedProgram,
  RomSpanEntry,
  SimulationResponse,
} from "../types/fsm";

export async function loadExample(name: string): Promise<LoadedProgram> {
  return invoke("load_example", { name });
}

export async function parseProgramToml(tomlText: string): Promise<FsmProgram> {
  return invoke("parse_program_toml", { tomlText });
}

export async function serializeProgramToml(program: FsmProgram): Promise<string> {
  return invoke("serialize_program_toml", { program });
}

export async function compileProgram(program: FsmProgram): Promise<CompileReport> {
  return invoke("compile_program_cmd", { program });
}

export async function simulateProgram(
  program: FsmProgram,
  uioInTrace: number[],
  includeBoot: boolean,
  busMode: boolean,
): Promise<SimulationResponse> {
  return invoke("simulate_program_cmd", {
    program,
    uioInTrace,
    includeBoot,
    busMode,
  });
}

export async function getRomSlice(stateId: number): Promise<RomSpanEntry[]> {
  return invoke("get_rom_slice", { stateId });
}

export async function previewExport(
  program: FsmProgram,
  format: string,
): Promise<string> {
  return invoke("preview_export", { program, format });
}

export async function exportBitstream(
  program: FsmProgram,
  format: string,
  path: string,
): Promise<ExportSummary> {
  return invoke("export_bitstream", { program, format, path });
}

export async function exportVcd(
  program: FsmProgram,
  uioInTrace: number[],
  includeBoot: boolean,
  busMode: boolean,
  path: string,
): Promise<string> {
  return invoke("export_vcd", {
    program,
    uioInTrace,
    includeBoot,
    busMode,
    path,
  });
}

export async function openProgramDialog(): Promise<LoadedProgram | null> {
  const selected = await open({
    multiple: false,
    filters: [
      { name: "FSM Program", extensions: ["toml"] },
      { name: "All Files", extensions: ["*"] },
    ],
  });
  if (!selected || typeof selected !== "string") {
    return null;
  }
  return invoke("open_program_file", { path: selected });
}

export async function saveProgramToPath(
  path: string,
  tomlText: string,
): Promise<void> {
  return invoke("save_program_file", { path, tomlText });
}

export async function saveProgramAsDialog(
  defaultName: string,
  tomlText: string,
): Promise<string | null> {
  const path = await save({
    defaultPath: defaultName,
    filters: [{ name: "FSM Program (.fsm.toml)", extensions: ["toml"] }],
  });
  if (!path) {
    return null;
  }
  await saveProgramToPath(path, tomlText);
  return path;
}

export async function pickExportPath(
  defaultName: string,
  filterName: string,
  extensions: string[],
): Promise<string | null> {
  return save({
    defaultPath: defaultName,
    filters: [{ name: filterName, extensions }],
  });
}
