# SPDX-FileCopyrightText: © 2026 Peter Hindes
# SPDX-License-Identifier: Apache-2.0

import cocotb
from cocotb.clock import Clock
from cocotb.triggers import ClockCycles, FallingEdge, Timer

# Write Mux Sources (wr_mux_sel)
WR_IMM = 0
WR_ADDER = 1
WR_RBANK = 2
WR_WORLD = 3

# Adder Modes (adder_mode)
ADD_IMM = 0
SUB_IMM = 1
SHL_0 = 2
SHL_C = 3
SHL_WBIT = 4
ADD_OP_B = 5
SUB_OP_B = 6
LOAD_OP_B = 7

# Condition Sources (next_cond_sel)
COND_RBANK = 0
COND_WORLD = 1
COND_WBIT = 2
COND_FLAG_C = 3

# IO Mux Select Modes (io_sel_mode)
IO_HOLD = 0
IO_SET_OUT = 1
IO_SET_IN = 2
IO_SET_OE = 3


def encode_word(
    next_state=0,
    imm8=0,
    wr_reg=0,
    wr_en=0,
    wr_mux_sel=WR_IMM,
    adder_mode=ADD_IMM,
    next_rd_mux_sel=0,
    next_cond_sel=COND_RBANK,
    io_sel_mode=IO_HOLD,
    flag_we=0,
):
    return (
        (next_state & 0xFF)
        | ((imm8 & 0xFF) << 8)
        | ((wr_reg & 0xF) << 16)
        | ((1 if wr_en else 0) << 20)
        | ((wr_mux_sel & 0x3) << 21)
        | ((adder_mode & 0x7) << 23)
        | ((next_rd_mux_sel & 0xF) << 26)
        | ((next_cond_sel & 0x3) << 30)
        | ((io_sel_mode & 0x3) << 32)
        | ((1 if flag_we else 0) << 34)
    )


async def reset_dut(dut):
    clock = Clock(dut.clk, 20, unit="ns")
    cocotb.start_soon(clock.start())

    dut.ena.value = 1
    dut.ui_in.value = 0
    dut.uio_in.value = 0
    dut.rst_n.value = 0
    await ClockCycles(dut.clk, 4)
    await Timer(2, unit="ns")

    assert int(dut.uo_out.value) == 0
    assert int(dut.uio_out.value) == 0
    assert int(dut.uio_oe.value) == 0

    dut.rst_n.value = 1
    await FallingEdge(dut.clk)


async def step_state(dut, lookup_fn):
    """Execute one 9-cycle RP2040 state-table fetch + transition."""
    rom_addr = 0
    word = 0

    for expected_phase in range(9):
        uo = int(dut.uo_out.value)
        got_phase = (uo >> 4) & 0xF
        assert got_phase == expected_phase, (
            f"Expected phase {expected_phase}, got {got_phase} (uo_out=0x{uo:02x})"
        )

        if expected_phase < 4:
            dut.ui_in.value = 0
            rom_addr |= (uo & 0xF) << (4 * expected_phase)
        elif expected_phase < 8:
            if expected_phase == 4:
                state = rom_addr & 0xFF
                cond = (rom_addr >> 8) & 0xFF
                word = lookup_fn(state, cond)
            dut.ui_in.value = (word >> (8 * (expected_phase - 4))) & 0xFF
        else:
            dut.ui_in.value = (word >> 32) & 0xF

        await FallingEdge(dut.clk)

    return rom_addr & 0xFF, (rom_addr >> 8) & 0xFF


@cocotb.test()
async def test_reset_and_io_control(dut):
    """Verify reset defaults and R-Bank driven uio_out / uio_oe control."""
    await reset_dut(dut)

    # State 0 -> 1: R13 = 0x04
    # State 1 -> 2: IO_SET_OUT = R13
    # State 2 -> 3: IO_SET_OE  = R0
    # State 3 -> 4: R0 = 0x01
    # State 4 -> 5: R0 = 0x02
    # State 5 -> 5: R0 = 0x04
    table = {
        0: encode_word(next_state=1, imm8=0x04, wr_reg=13, wr_en=1, wr_mux_sel=WR_IMM),
        1: encode_word(next_state=2, wr_reg=13, io_sel_mode=IO_SET_OUT),
        2: encode_word(next_state=3, wr_reg=0, io_sel_mode=IO_SET_OE),
        3: encode_word(next_state=4, imm8=0x01, wr_reg=0, wr_en=1, wr_mux_sel=WR_IMM),
        4: encode_word(next_state=5, imm8=0x02, wr_reg=0, wr_en=1, wr_mux_sel=WR_IMM),
        5: encode_word(next_state=5, imm8=0x04, wr_reg=0, wr_en=1, wr_mux_sel=WR_IMM),
    }

    def lookup(state, _cond):
        return table[state]

    await step_state(dut, lookup)  # 0 -> 1
    await step_state(dut, lookup)  # 1 -> 2
    assert int(dut.uio_out.value) == 0x04
    assert int(dut.uio_oe.value) == 0x00

    await step_state(dut, lookup)  # 2 -> 3
    await step_state(dut, lookup)  # 3 -> 4
    assert int(dut.uio_out.value) == 0x04
    assert int(dut.uio_oe.value) == 0x01

    await step_state(dut, lookup)  # 4 -> 5
    assert int(dut.uio_out.value) == 0x04
    assert int(dut.uio_oe.value) == 0x02

    await step_state(dut, lookup)  # 5 -> 5
    assert int(dut.uio_out.value) == 0x04
    assert int(dut.uio_oe.value) == 0x04


@cocotb.test()
async def test_adder_flags_and_branching(dut):
    """Verify 8-bit adder modes, carry flag branching, and register branching."""
    await reset_dut(dut)

    def lookup(state, cond):
        if state == 0:
            return encode_word(next_state=1, imm8=0xFF, wr_reg=11, wr_en=1, wr_mux_sel=WR_IMM)
        if state == 1:
            return encode_word(next_state=2, wr_reg=11, io_sel_mode=IO_SET_OE)
        if state == 2:
            return encode_word(next_state=3, wr_reg=12, io_sel_mode=IO_SET_OUT)
        if state == 3:
            # R12 = 0xA5
            return encode_word(next_state=4, imm8=0xA5, wr_reg=12, wr_en=1, wr_mux_sel=WR_IMM)
        if state == 4:
            # R13 = 0x01, prepare rd_mux -> R13
            return encode_word(
                next_state=5, imm8=0x01, wr_reg=13, wr_en=1, wr_mux_sel=WR_IMM,
                next_rd_mux_sel=13,
            )
        if state == 5:
            # op_b_reg <= R13 (0x01), prepare rd_mux -> R12
            return encode_word(
                next_state=6, adder_mode=LOAD_OP_B, next_rd_mux_sel=12
            )
        if state == 6:
            # R12 = R12 + op_b_reg (0xA6), keep rd_mux -> R12
            return encode_word(
                next_state=7, wr_reg=12, wr_en=1, wr_mux_sel=WR_ADDER,
                adder_mode=ADD_OP_B, next_rd_mux_sel=12,
            )
        if state == 7:
            # R12 = R12 - op_b_reg (0xA5, flag_c=1), next cond = COND_FLAG_C
            return encode_word(
                next_state=8, wr_reg=12, wr_en=1, wr_mux_sel=WR_ADDER,
                adder_mode=SUB_OP_B, flag_we=1, next_cond_sel=COND_FLAG_C,
            )
        if state == 8:
            # Branch on flag_c == 1; set R12 = 0x80 and prepare rd_mux -> R12
            nxt = 9 if (cond & 1) else 0xFE
            return encode_word(
                next_state=nxt, imm8=0x80, wr_reg=12, wr_en=1, wr_mux_sel=WR_IMM,
                next_rd_mux_sel=12, next_cond_sel=COND_RBANK,
            )
        if state == 9:
            # SHL_0 on R12 (0x80 << 1 = 0x00, flag_c = 1)
            return encode_word(
                next_state=10, wr_reg=12, wr_en=1, wr_mux_sel=WR_ADDER,
                adder_mode=SHL_0, flag_we=1, next_rd_mux_sel=12,
            )
        if state == 10:
            # SHL_C on R12 (0x00 << 1 | flag_c = 0x01)
            return encode_word(
                next_state=11, wr_reg=12, wr_en=1, wr_mux_sel=WR_ADDER,
                adder_mode=SHL_C, next_rd_mux_sel=12,
            )
        if state == 11:
            # R12 = 0x05
            return encode_word(
                next_state=12, imm8=0x05, wr_reg=12, wr_en=1, wr_mux_sel=WR_IMM,
                next_rd_mux_sel=12,
            )
        if state == 12:
            # R12 = R12 - 0x02 = 0x03
            return encode_word(
                next_state=13, imm8=0x02, wr_reg=12, wr_en=1, wr_mux_sel=WR_ADDER,
                adder_mode=SUB_IMM, next_rd_mux_sel=12,
            )
        if state == 13:
            # R12 = R12 + 0x10 = 0x13, next cond = COND_RBANK(R12)
            return encode_word(
                next_state=14, imm8=0x10, wr_reg=12, wr_en=1, wr_mux_sel=WR_ADDER,
                adder_mode=ADD_IMM, next_rd_mux_sel=12, next_cond_sel=COND_RBANK,
            )
        if state == 14:
            # Branch on R12 == 0x13, copy R12 -> R14 via WR_RBANK
            nxt = 15 if cond == 0x13 else 0xFE
            return encode_word(
                next_state=nxt, wr_reg=14, wr_en=1, wr_mux_sel=WR_RBANK,
                next_rd_mux_sel=14,
            )
        if state == 15:
            # Switch uio_out to R14
            return encode_word(next_state=16, wr_reg=14, io_sel_mode=IO_SET_OUT)
        return encode_word(next_state=state)

    for _ in range(7):
        await step_state(dut, lookup)
    assert int(dut.uio_oe.value) == 0xFF
    assert int(dut.uio_out.value) == 0xA6  # After state 6

    await step_state(dut, lookup)  # state 7
    assert int(dut.uio_out.value) == 0xA5

    st, _ = await step_state(dut, lookup)  # state 8
    assert st == 8

    await step_state(dut, lookup)  # state 9
    assert int(dut.uio_out.value) == 0x00

    await step_state(dut, lookup)  # state 10
    assert int(dut.uio_out.value) == 0x01

    for _ in range(5):  # states 11..15
        st, _ = await step_state(dut, lookup)
        assert st != 0xFE

    assert int(dut.uio_out.value) == 0x13


@cocotb.test()
async def test_world_input_and_wbit_shift(dut):
    """Verify uio_in capture, COND_WORLD, IO_SET_IN, COND_WBIT, and SHL_WBIT."""
    await reset_dut(dut)
    dut.uio_in.value = 0x5A

    def lookup(state, cond):
        if state == 0:
            # Capture uio_in -> R1, next cond = COND_WORLD
            return encode_word(
                next_state=1, wr_reg=1, wr_en=1, wr_mux_sel=WR_WORLD,
                next_cond_sel=COND_WORLD,
            )
        if state == 1:
            # Verify COND_WORLD sees 0x5A; route out_mux -> R1, in_mux -> uio_in[3]
            nxt = 2 if cond == 0x5A else 0xFE
            return encode_word(
                next_state=nxt, wr_reg=1, io_sel_mode=IO_SET_OUT,
            )
        if state == 2:
            # Select in_mux = 3, next cond = COND_WBIT
            return encode_word(
                next_state=3, wr_reg=3, io_sel_mode=IO_SET_IN,
                next_cond_sel=COND_WBIT,
            )
        if state == 3:
            # Verify COND_WBIT sees uio_in[3] == 1 (from 0x5A); clear R4 = 0
            nxt = 4 if (cond & 1) == 1 else 0xFE
            return encode_word(
                next_state=nxt, imm8=0x00, wr_reg=4, wr_en=1, wr_mux_sel=WR_IMM,
                next_rd_mux_sel=4,
            )
        if state in (4, 5, 6, 7):
            # Shift uio_in[3] into R4 LSB via SHL_WBIT
            return encode_word(
                next_state=state + 1, wr_reg=4, wr_en=1, wr_mux_sel=WR_ADDER,
                adder_mode=SHL_WBIT, next_rd_mux_sel=4,
            )
        if state == 8:
            return encode_word(next_state=9, wr_reg=4, io_sel_mode=IO_SET_OUT)
        return encode_word(next_state=state)

    await step_state(dut, lookup)  # 0
    await step_state(dut, lookup)  # 1
    assert int(dut.uio_out.value) == 0x5A
    assert int(dut.uio_oe.value) == 0x00

    await step_state(dut, lookup)  # 2
    st, _ = await step_state(dut, lookup)  # 3
    assert st == 3

    # Shift 4 serial bits on uio_in[3]: 1, 0, 1, 1 -> 0x0B
    for bit_val in (1, 0, 1, 1):
        dut.uio_in.value = bit_val << 3
        await step_state(dut, lookup)

    await step_state(dut, lookup)  # 8 -> switch out_mux to R4
    assert int(dut.uio_out.value) == 0x0B
