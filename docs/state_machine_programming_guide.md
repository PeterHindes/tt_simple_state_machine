# Programming Guide: Table-Driven Architectural State Machine Core

This guide documents how to program `state_machine_core.v` as a traditional finite state machine (state bubbles and conditional transitions) without modifying the core RTL. There are **no opcodes, no instruction decoder, and no call stack**—every clock cycle is a direct lookup into a 65,536-entry state transition table (`state_table.hex`).

## 1. How a Clock Cycle Works

On every clock cycle, the core forms a 16-bit table address by concatenating the selected 8-bit input with the current 8-bit state bubble:

```
rom_addr[15:0] = { cond_byte[7:0], state_reg[7:0] }

```

* **Lower 8 bits (`state_reg[7:0]`)**: The current state bubble (`0`–`255`).

* **Upper 8 bits (`cond_byte[7:0]`)**: The input selected on the **previous clock cycle** by `rd_mux_sel_reg` / `in_mux_sel_reg` / `cond_sel_reg` (eliminating combinational loops while ensuring every instance of a bubble sees the exact same selected input source).

* **Table Output (`rom_word[35:0]`)**: Directly drives `next_state` (same bubble to stay, or a new bubble to transition), the `R Bank` write port, the `Adder`, and the mux selects for the next clock cycle.

### Architectural State

| Resource | Width | Reset Value | Description | 
| ----- | ----- | ----- | ----- | 
| `state_reg` | 8 bits | `0x00` | Current state bubble index (lower 8 bits of ROM address). | 
| `R0` – `R15` | 8 bits × 16 | `0x00` | General-purpose register bank (`R Bank`). | 
| `rd_mux_sel_reg` | 4 bits | `0` (`R0`) | Selects which `R Bank` register feeds `State Block` (`rbank_rd_mux`). | 
| `out_mux_sel_reg` | 4 bits | `0` (`R0`) | Selects which `R Bank` register drives `world_out` (`out_mux`). | 
| `in_mux_sel_reg` | 3 bits | `0` (`bit 0`) | Selects which `world_in` bit drives `world_bit` (`in_mux`). | 
| `cond_sel_reg` | 2 bits | `0` | Selects what drives `cond_byte[7:0]` (upper 8 bits of ROM address). | 
| `op_b_reg` | 8 bits | `0x00` | Internal operand B latch for two-register `Adder` ops (`a +/- op_b_reg`). | 
| `flag_c` | 1 bit | `0` | Registered carry/borrow output from the `Adder`. | 

## 2. State Table Word Layout (36 Bits)

Every entry in `state_table.hex` is a 36-bit word (9 hex digits) that directly controls the hardware blocks:

| Bits | Field | Width | Function | 
| ----- | ----- | ----- | ----- | 
| `[7:0]` | `next_state` | 8 | Next state bubble (`state_reg <= next_state`). | 
| `[15:8]` | `imm8` | 8 | 8-bit constant for `wr_mux` or `Adder` B operand. | 
| `[19:16]` | `wr_reg` | 4 | Target register in `R Bank` (`R0`–`R15`), or mux select when `io_sel_mode != 0`. | 
| `[20]` | `wr_en` | 1 | Write enable for `r_bank[wr_reg] <= wr_mux_out`. | 
| `[22:21]` | `wr_mux_sel` | 2 | Middle Mux (`State Block -> R Bank`) source. | 
| `[25:23]` | `adder_mode` | 3 | Operation for the `Adder` block (`a = rbank_rd_val`). | 
| `[29:26]` | `next_rd_mux_sel` | 4 | `R Bank` register selected for the **next** clock cycle. | 
| `[31:30]` | `next_cond_sel` | 2 | `cond_byte[7:0]` source for the **next** clock cycle. | 
| `[33:32]` | `io_sel_mode` | 2 | Updates `out_mux_sel_reg` or `in_mux_sel_reg`. | 
| `[34]` | `flag_we` | 1 | When `1`, latches `adder_cout` into `flag_c`. | 
| `[35]` | `reserved` | 1 | Reserved (`0`). | 

### Field Encodings

#### `wr_mux_sel` (Middle Mux: State Block $\rightarrow$ R Bank)

| Value | Source Written to `r_bank[wr_reg]` | 
| ----- | ----- | 
| `0` (`WR_IMM`) | `imm8` constant from the state table | 
| `1` (`WR_ADDER`) | `adder_sum` from the `Adder` block | 
| `2` (`WR_RBANK`) | `rbank_rd_val` (register-to-register copy via `rbank_rd_mux`) | 
| `3` (`WR_WORLD`) | `world_in[7:0]` (parallel capture from `World`) | 

#### `adder_mode` (Adder Block, `a = rbank_rd_val`)

| Value | Name | Operation | Notes | 
| ----- | ----- | ----- | ----- | 
| `0` | `ADD_IMM` | `a + imm8` | Unsigned addition; `cout = overflow` | 
| `1` | `SUB_IMM` | `a - imm8` (`a + ~imm8 + 1`) | Unsigned subtraction; `cout = (a >= imm8)` | 
| `2` | `SHL_0` | `a + a + 0` | Left shift by 1; `cout = a[7]` (MSB) | 
| `3` | `SHL_C` | `a + a + flag_c` | Left shift by 1, shifting `flag_c` into bit 0 | 
| `4` | `SHL_WBIT` | `a + a + world_bit` | Left shift by 1, shifting `world_in[in_mux_sel]` into bit 0 | 
| `5` | `ADD_OP_B` | `a + op_b_reg` | Two-register addition | 
| `6` | `SUB_OP_B` | `a - op_b_reg` | Two-register subtraction/compare; `cout = (a >= op_b_reg)` | 
| `7` | `LOAD_OP_B` | `op_b_reg <= a` | Latches `rbank_rd_val` into `op_b_reg` | 

#### `next_cond_sel` (Upper 8 Bits of Next Cycle's ROM Address)

| Value | Name | `cond_byte[7:0]` Source | 
| ----- | ----- | ----- | 
| `0` | `COND_RBANK` | `r_bank[rd_mux_sel_reg]` | 
| `1` | `COND_WORLD` | `world_in[7:0]` | 
| `2` | `COND_WBIT` | `{7'b0, world_in[in_mux_sel_reg]}` | 
| `3` | `COND_FLAG_C` | `{7'b0, flag_c}` | 

#### `io_sel_mode` (World Input/Output Mux Updates)

| Value | Name | Effect on `posedge clk` | 
| ----- | ----- | ----- | 
| `0` | `IO_HOLD` | Keep `out_mux_sel_reg` and `in_mux_sel_reg` unchanged | 
| `1` | `IO_SET_OUT` | `out_mux_sel_reg <= wr_reg` (`world_out` now follows `R[wr_reg]`) | 
| `2` | `IO_SET_IN` | `in_mux_sel_reg <= wr_reg[2:0]` (`world_bit` now follows `world_in[wr_reg[2:0]]`) | 

## 3. Programming with State Bubbles (`compile_fsm.py`)

Because every bubble `S` declares which input `(rd_reg, cond_src)` it inspects, `FSMCompiler` automatically writes `next_rd_mux_sel` and `next_cond_sel` into every incoming transition targeting `S`. You never have to manually schedule the 1-cycle lookahead mux select.

### Pattern 1: Unconditional State Bubble (`f.seq`)

```
# Set R_IO = 0x03 (SCL=1, SDA=1) and move to S_NEXT
f.seq("S_I2C_IDLE", "S_NEXT", wr_en=True, wr_reg=R_IO, wr_src=WR_IMM, imm=0x03)

# Self-loop halt bubble
f.seq("S_HALT", "S_HALT")

```

### Pattern 2: Direct Range Check + Action in 1 Cycle

Because `cond_byte` is the full 8-bit register value, a single bubble can test a threshold AND perform the arithmetic in the exact same clock cycle:

```
# Clamp R_LEN to 128 in 1 state bubble
f.add_state("S_CLAMP_LEN", rd_reg=R_LEN, cond_src=COND_RBANK, fn=lambda c:
    dict(next="S_NEXT", wr_en=True, wr_reg=R_LEN, wr_src=WR_IMM, imm=128)
    if c > 128 else
    dict(next="S_NEXT")
)

# Decimal hundreds subtraction loop: if R_CTR >= 100, subtract 100 and loop
f.add_state("S_HUND_LOOP", rd_reg=R_CTR, cond_src=COND_RBANK, fn=lambda c:
    dict(next="S_HUND_INC", wr_en=True, wr_reg=R_CTR, wr_src=WR_ADDER, adder=SUB_IMM, imm=100)
    if c >= 100 else
    dict(next="S_HUND_SEND")
)

```

### Pattern 3: Bit Test + Shift in 1 Cycle (I2C / SPI TX)

```
# Inspect MSB (c >= 128) and shift R_TXRX left by 1 in the same clock cycle
f.add_state("I2C_TX_BIT", rd_reg=R_TXRX, cond_src=COND_RBANK, fn=lambda c:
    dict(next="I2C_TX_1A", wr_en=True, wr_reg=R_TXRX, wr_src=WR_ADDER, adder=SHL_0)
    if c >= 128 else
    dict(next="I2C_TX_0A", wr_en=True, wr_reg=R_TXRX, wr_src=WR_ADDER, adder=SHL_0)
)

```

### Pattern 4: Shared Sub-FSMs Without a Hardware Call Stack

Load a return ID into a dedicated register (e.g., `R_RET`) before entering a shared sub-FSM. At the end of the sub-FSM, a single dispatch bubble indexes the ROM by `R_RET` and jumps directly back to the caller in **1 clock cycle**:

```
ret_map = {0: "S_AFTER_CALL_0", 1: "S_AFTER_CALL_1"}

f.add_state("RET_DISPATCH", rd_reg=R_RET, cond_src=COND_RBANK,
            fn=lambda c: dict(next=ret_map.get(c, "S_HALT")))

```

## 4. Complete Standalone Example: Button-Triggered LED Counter

This complete 4-bubble FSM increments an 8-bit LED counter on `world_out[7:0]` on every rising edge of `world_in[0]`—running on the exact same `state_machine_core.v` with zero RTL changes:

```
from compile_fsm import FSMCompiler, WR_IMM, WR_ADDER, ADD_IMM, COND_WBIT, IO_SET_OUT, IO_SET_IN

R_LED = 0

f = FSMCompiler()
f.seq("S_SET_OUT", "S_SET_IN", wr_reg=R_LED, io_mode=IO_SET_OUT)
f.seq("S_SET_IN",  "S_WAIT_1", wr_reg=0,     io_mode=IO_SET_IN)

# Stay in S_WAIT_1 while world_in[0] == 0; increment R_LED on rising edge
f.add_state("S_WAIT_1", rd_reg=R_LED, cond_src=COND_WBIT, fn=lambda c:
    dict(next="S_WAIT_0", wr_en=True, wr_reg=R_LED, wr_src=WR_ADDER, adder=ADD_IMM, imm=1)
    if (c & 1) else
    dict(next="S_WAIT_1")
)

# Stay in S_WAIT_0 while button is still held high
f.add_state("S_WAIT_0", rd_reg=R_LED, cond_src=COND_WBIT, fn=lambda c:
    dict(next="S_WAIT_0") if (c & 1) else dict(next="S_WAIT_1")
)

table = f.compile()
with open("led_counter_table.hex", "w") as fp:
    for word in table:
        fp.write(f"{word:09x}\n")

```

Instantiate the core with `.STATE_TABLE_FILE("led_counter_table.hex")`:

```
state_machine_core #(
    .STATE_TABLE_FILE("led_counter_table.hex")
) u_led_fsm (
    .clk       (clk),
    .rst_n     (rst_n),
    .world_in  ({7'b0, button_in}),
    .world_out (leds_out)
);

```

## 5. Build, Simulate, and Synthesize

1. **Compile the state table** (`state_table.hex`, 65,536 × 36-bit words):

   ```
   python3 compile_fsm.py
   
   ```

2. **Simulate with Icarus Verilog**:

   ```
   iverilog -g2005 -Wall -o sim_fsm.vvp state_machine_core.v i2c_eeprom_model.v i2c_lcd_model.v tb_fsm.v
   vvp sim_fsm.vvp
   
   ```

3. **Synthesize with Yosys** (pure LUTs via `-nobram`, or BRAM-backed by omitting `-nobram`):

   ```
   yosys -p "read_verilog state_machine_core.v; synth_ice40 -nobram -top state_machine_core; stat"
   yosys -p "read_verilog state_machine_core.v; synth_xilinx -family xc7 -nobram -top state_machine_core; stat"
   
   ```