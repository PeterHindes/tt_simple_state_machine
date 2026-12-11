pub mod compiler;
pub mod guard;
pub mod model;
pub mod simulator;

use compiler::{
    compile_program, format_bin, format_hex, format_rp2040_c_header, format_rp2040_py,
    get_decoded_state_ranges, CompileReport, CompiledArtifact, RomSpanEntry,
};
use model::{parse_fsm_toml, serialize_fsm_toml, FsmProgram};
use serde::{Deserialize, Serialize};
use simulator::{export_vcd as build_vcd, simulate_program as run_sim, SimulationResponse};
use std::fs;
use std::path::PathBuf;
use std::sync::Mutex;
use tauri::State;

const EXAMPLE_COIN_TURNSTILE: &str = include_str!("../../../examples/coin_turnstile.fsm.toml");
const EXAMPLE_LED_COUNTER: &str = include_str!("../../../examples/led_counter.fsm.toml");

pub struct AppState {
    pub last_compiled: Mutex<Option<CompiledArtifact>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LoadedProgram {
    pub program: FsmProgram,
    pub toml_text: String,
    pub file_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExportSummary {
    pub path: String,
    pub format: String,
    pub bytes_written: usize,
    pub non_zero_words: usize,
}

#[tauri::command]
fn load_example(name: String) -> Result<LoadedProgram, String> {
    let (file_name, embedded) = match name.as_str() {
        "coin_turnstile" => ("coin_turnstile.fsm.toml", EXAMPLE_COIN_TURNSTILE),
        "led_counter" => ("led_counter.fsm.toml", EXAMPLE_LED_COUNTER),
        _ => return Err(format!("Unknown example '{name}'")),
    };

    // Prefer live workspace file if available, fallback to embedded copy
    let candidate_paths = [
        PathBuf::from("examples").join(file_name),
        PathBuf::from("..").join("examples").join(file_name),
    ];
    let mut text = embedded.to_string();
    let mut resolved_path = None;
    for p in candidate_paths {
        if let Ok(content) = fs::read_to_string(&p) {
            text = content;
            if let Ok(abs) = fs::canonicalize(&p) {
                resolved_path = Some(abs.to_string_lossy().to_string());
            }
            break;
        }
    }

    let program = parse_fsm_toml(&text)?;
    Ok(LoadedProgram {
        program,
        toml_text: text,
        file_path: resolved_path,
    })
}

#[tauri::command]
fn parse_program_toml(toml_text: String) -> Result<FsmProgram, String> {
    parse_fsm_toml(&toml_text)
}

#[tauri::command]
fn serialize_program_toml(program: FsmProgram) -> String {
    serialize_fsm_toml(&program)
}

#[tauri::command]
fn compile_program_cmd(program: FsmProgram, state: State<AppState>) -> CompileReport {
    let compiled = compile_program(&program);
    let report = compiled.report.clone();
    if let Ok(mut guard) = state.last_compiled.lock() {
        *guard = Some(compiled);
    }
    report
}

#[tauri::command]
fn simulate_program_cmd(
    program: FsmProgram,
    uio_in_trace: Vec<u8>,
    include_boot: bool,
    bus_mode: bool,
    state: State<AppState>,
) -> Result<SimulationResponse, String> {
    let compiled = compile_program(&program);
    let res = run_sim(&program, &compiled, &uio_in_trace, include_boot, bus_mode);
    if let Ok(mut guard) = state.last_compiled.lock() {
        *guard = Some(compiled);
    }
    res
}

#[tauri::command]
fn get_rom_slice(state_id: u8, state: State<AppState>) -> Result<Vec<RomSpanEntry>, String> {
    let guard = state
        .last_compiled
        .lock()
        .map_err(|_| "Failed to lock compiler state".to_string())?;
    let compiled = guard
        .as_ref()
        .ok_or_else(|| "No compiled bitstream available yet".to_string())?;
    Ok(get_decoded_state_ranges(&compiled.table, state_id))
}

#[tauri::command]
fn preview_export(program: FsmProgram, format: String) -> Result<String, String> {
    let compiled = compile_program(&program);
    if !compiled.report.ok {
        return Err(compiled.report.errors.join("\n"));
    }
    let preview = match format.as_str() {
        "hex" => {
            let lines: Vec<String> = compiled
                .table
                .iter()
                .take(24)
                .enumerate()
                .map(|(i, w)| format!("{i:04x}: {w:09x}"))
                .collect();
            format!(
                "// Preview of first 24 of 65,536 36-bit words (Verilog $readmemh)\n{}",
                lines.join("\n")
            )
        }
        "bin" => format!(
            "Packed 40-bit little-endian binary image\nTotal words: 65,536\nTotal bytes: {} bytes (320 KiB)\nFirst 4 words: {}",
            compiled.table.len() * 5,
            compiled
                .table
                .iter()
                .take(4)
                .map(|w| format!("{w:09x}"))
                .collect::<Vec<_>>()
                .join(" ")
        ),
        "c_header" => format_rp2040_c_header(&program, &compiled)
            .lines()
            .take(36)
            .collect::<Vec<_>>()
            .join("\n"),
        "rp2040_py" => format_rp2040_py(&program, &compiled)
            .lines()
            .take(36)
            .collect::<Vec<_>>()
            .join("\n"),
        _ => return Err(format!("Unsupported export format '{format}'")),
    };
    Ok(preview)
}

#[tauri::command]
fn export_bitstream(
    program: FsmProgram,
    format: String,
    path: String,
) -> Result<ExportSummary, String> {
    let compiled = compile_program(&program);
    if !compiled.report.ok {
        return Err(compiled.report.errors.join("\n"));
    }

    let bytes_written = match format.as_str() {
        "hex" => {
            let content = format_hex(&compiled.table);
            let len = content.len();
            fs::write(&path, content).map_err(|e| format!("Write error: {e}"))?;
            len
        }
        "bin" => {
            let bytes = format_bin(&compiled.table);
            let len = bytes.len();
            fs::write(&path, bytes).map_err(|e| format!("Write error: {e}"))?;
            len
        }
        "c_header" => {
            let content = format_rp2040_c_header(&program, &compiled);
            let len = content.len();
            fs::write(&path, content).map_err(|e| format!("Write error: {e}"))?;
            len
        }
        "rp2040_py" => {
            let content = format_rp2040_py(&program, &compiled);
            let len = content.len();
            fs::write(&path, content).map_err(|e| format!("Write error: {e}"))?;
            len
        }
        _ => return Err(format!("Unsupported export format '{format}'")),
    };

    Ok(ExportSummary {
        path,
        format,
        bytes_written,
        non_zero_words: compiled.report.non_zero_words,
    })
}

#[tauri::command]
fn export_vcd(
    program: FsmProgram,
    uio_in_trace: Vec<u8>,
    include_boot: bool,
    bus_mode: bool,
    path: String,
) -> Result<String, String> {
    let compiled = compile_program(&program);
    let sim = run_sim(&program, &compiled, &uio_in_trace, include_boot, bus_mode)?;
    let vcd = build_vcd(&program, &sim);
    fs::write(&path, vcd).map_err(|e| format!("Failed to write VCD file: {e}"))?;
    Ok(path)
}

#[tauri::command]
fn open_program_file(path: String) -> Result<LoadedProgram, String> {
    let toml_text =
        fs::read_to_string(&path).map_err(|e| format!("Failed to read '{path}': {e}"))?;
    let program = parse_fsm_toml(&toml_text)?;
    Ok(LoadedProgram {
        program,
        toml_text,
        file_path: Some(path),
    })
}

#[tauri::command]
fn save_program_file(path: String, toml_text: String) -> Result<(), String> {
    fs::write(&path, toml_text).map_err(|e| format!("Failed to save '{path}': {e}"))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(AppState {
            last_compiled: Mutex::new(None),
        })
        .invoke_handler(tauri::generate_handler![
            load_example,
            parse_program_toml,
            serialize_program_toml,
            compile_program_cmd,
            simulate_program_cmd,
            get_rom_slice,
            preview_export,
            export_bitstream,
            export_vcd,
            open_program_file,
            save_program_file,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
