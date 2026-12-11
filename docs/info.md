<!---

This file is used to generate your project datasheet. Please fill in the information below and delete any unused
sections.

You can also include images in this folder and reference them in the markdown. Each image must be less than
512 kb in size, and the combined size of all images must be less than 1 MB.
-->

## How it works

This project implements a **general-purpose, table-driven architectural state machine** with zero hardcoded application logic, no opcodes, and no instruction decoder.

Every state transition indexes an external 65,536 × 36-bit state transition table over a 9-cycle RP2040 fetch bus (`ui_in` / `uo_out`) using the 16-bit address `{cond_byte[7:0], state_reg[7:0]}`:

- **Phases 0–3 (`uo_out`)**: Outputs `{phase[3:0], addr_nibble[3:0]}` to stream `rom_addr[3:0]`, `[7:4]`, `[11:8]`, and `[15:12]` to the RP2040 host.
- **Phases 4–7 (`ui_in`)**: Receives the 32 lower bits of the 36-bit state word (`rom_word[7:0]` through `[31:24]`).
- **Phase 8 (`ui_in[3:0]`)**: Receives `rom_word[35:32]` and executes the state transition on the rising clock edge.

The datapath consists of:
- An 8 × 8-bit register bank (`r_bank[0:7]`, configurable to 16 registers via `REG_ADDR_W = 4` on `1x2` tiles)
- An 8-bit adder/subtractor with carry flag (`flag_c`) and operand B latch (`op_b_reg`)
- Input mux (`in_mux`), write mux (`wr_mux`), register read mux (`rbank_rd_mux`), and programmable output/direction muxes (`out_mux`, `oe_mux`) driving `uio_out[7:0]` and `uio_oe[7:0]` directly for open-drain protocols such as I2C.

See [the programming guide](state_machine_programming_guide.md) for full state-word bit fields and compiler details.

## How to test

1. **Cocotb Tiny Tapeout testbench (`test/`)**:
   Run `make` in `test/` with Icarus Verilog and cocotb to verify reset behavior, `uio_out` / `uio_oe` control, 8-bit adder/carry branching, and `uio_in` bit-shifting over the 9-cycle RP2040 bus.
2. **Full-system I2C EEPROM-to-LCD reference simulation (`sim/` & `tools/`)**:
   Compile the reference state table (`python3 tools/compile_tt_fsm.py`) and run `sim/tb_tt_system.v` with `rtl/tt_um_state_machine.v`, `sim/i2c_eeprom_model.v`, and `sim/i2c_lcd_model.v` to test reading an emulated AT24C02 I2C EEPROM and driving an emulated PCF8574 + HD44780 4-bit I2C LCD directly on `uio[1:0]`.

## External hardware

- **Tiny Tapeout demo board RP2040** acting as the 9-cycle state-table server over `uo_out[7:0]` and `ui_in[7:0]`.
- Optional **I2C peripherals** (e.g., AT24C02 EEPROM at `0x50` and PCF8574 + HD44780 I2C LCD at `0x27`) connected with pull-up resistors to `uio[0]` (SDA) and `uio[1]` (SCL), plus a status LED on `uio[2]` (`DONE`).
