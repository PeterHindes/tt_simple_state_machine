#!/usr/bin/env python3
"""
State-Machine Compiler for state_machine_core.v.

Programs the core as a traditional finite state machine (state bubbles +
transitions on the selected input register/world/flag) and emits a 65536-entry
state transition table (state_table.hex) indexed by {cond[7:0], state[7:0]}.
"""

import os

# Write Mux Sources (wr_mux_sel)
WR_IMM   = 0
WR_ADDER = 1
WR_RBANK = 2
WR_WORLD = 3

# Adder Modes (adder_mode)
ADD_IMM      = 0  # a + imm8
SUB_IMM      = 1  # a - imm8
SHL_0        = 2  # a + a + 0
SHL_C        = 3  # a + a + flag_c
SHL_WBIT     = 4  # a + a + world_bit
ADD_OP_B     = 5  # a + op_b_reg
SUB_OP_B     = 6  # a - op_b_reg
LOAD_OP_B    = 7  # op_b_reg <= a

# Condition Sources (next_cond_sel -> upper 8 bits of ROM address)
COND_RBANK   = 0  # r_bank[rd_mux_sel]
COND_WORLD   = 1  # world_in[7:0]
COND_WBIT    = 2  # {7'b0, world_in[in_mux_sel]}
COND_FLAG_C  = 3  # {7'b0, flag_c}

# IO Mux Select Modes (io_sel_mode)
IO_HOLD      = 0
IO_SET_OUT   = 1  # out_mux_sel <= wr_reg
IO_SET_IN    = 2  # in_mux_sel  <= wr_reg[2:0]

# Register Allocation (application-level convention in R Bank)
R_IO      = 0   # [0]=SDA, [1]=SCL, [2]=DONE
R_TXRX    = 1   # I2C TX/RX shift byte
R_CNT     = 2   # Bit / nibble loop counter
R_CTR     = 3   # Counter value from EEPROM[0x00]
R_LEN     = 4   # String length from EEPROM[0x01] (0..128)
R_IDX     = 5   # String index / ASCII decimal digit
R_ARG     = 6   # EEPROM address / LCD byte / low nibble
R_RS      = 7   # LCD RS flag (0=cmd, 1=data)
R_NIB_HI  = 8   # Saved high nibble for LCD
R_NIB_CUR = 9   # Current nibble being pulsed to LCD
R_RET_TOP = 10  # Return state ID for EEPROM_READ / LCD_SEND
R_RET_NIB = 11  # Return state ID for LCD_PULSE_NIB
R_RET_I2C = 12  # Return state ID for I2C_TX_BYTE


class FSMCompiler:
    def __init__(self):
        self.states = {}       # name -> id
        self.order = []        # ordered list of state names
        self.specs = {}        # name -> (rd_reg, cond_src, fn(cond)->action_dict)

    def add_state(self, name, rd_reg=0, cond_src=COND_RBANK, fn=None):
        if name in self.states:
            raise ValueError(f"Duplicate state: {name}")
        sid = len(self.order)
        if sid >= 256:
            raise ValueError("Exceeded 256 state bubbles (8-bit state_reg)")
        self.states[name] = sid
        self.order.append(name)
        self.specs[name] = (rd_reg, cond_src, fn)
        return sid

    def seq(self, name, next_name, rd_reg=0, **action):
        """Helper for an unconditional state bubble."""
        act = dict(action)
        act["next"] = next_name
        return self.add_state(name, rd_reg=rd_reg, cond_src=COND_RBANK, fn=lambda c: act)

    def compile(self):
        # 65536 entries indexed by (cond << 8) | state_id
        table = [0] * 65536

        for sname in self.order:
            sid = self.states[sname]
            _, _, fn = self.specs[sname]
            for cond in range(256):
                act = fn(cond)
                nxt_name = act["next"]
                if nxt_name not in self.states:
                    raise KeyError(f"State '{sname}' references unknown next state '{nxt_name}'")
                nxt_id = self.states[nxt_name]
                nxt_rd_reg, nxt_cond_src, _ = self.specs[nxt_name]

                imm        = act.get("imm", 0) & 0xFF
                wr_reg     = act.get("wr_reg", 0) & 0xF
                wr_en      = 1 if act.get("wr_en", False) else 0
                wr_mux_sel = act.get("wr_src", WR_IMM) & 0x3
                adder_mode = act.get("adder", ADD_IMM) & 0x7
                io_mode    = act.get("io_mode", IO_HOLD) & 0x3
                flag_we    = 1 if act.get("flag_we", False) else 0

                word = (
                    (nxt_id & 0xFF)
                    | (imm << 8)
                    | (wr_reg << 16)
                    | (wr_en << 20)
                    | (wr_mux_sel << 21)
                    | (adder_mode << 23)
                    | ((nxt_rd_reg & 0xF) << 26)
                    | ((nxt_cond_src & 0x3) << 30)
                    | (io_mode << 32)
                    | (flag_we << 34)
                )
                table[(cond << 8) | sid] = word

        return table


def build_eeprom_lcd_fsm():
    f = FSMCompiler()

    # Return-state tables for shared sub-FSMs (dispatched by R_RET_*)
    ret_top_map = {}  # id -> state_name
    ret_nib_map = {}  # id -> state_name
    ret_i2c_map = {}  # id -> state_name

    def reg_ret(rmap, target_name):
        rid = len(rmap)
        rmap[rid] = target_name
        return rid

    # =========================================================================
    # 1. MAIN APPLICATION BUBBLES
    # =========================================================================
    # State 0 (reset): select R_IO for out_mux, world_in[0] for in_mux
    f.seq("S_RST_OUT", "S_RST_IN",  wr_reg=R_IO, io_mode=IO_SET_OUT)
    f.seq("S_RST_IN",  "S_I2C_IDL0", wr_reg=0,   io_mode=IO_SET_IN)
    f.seq("S_I2C_IDL0","S_I2C_IDL1", wr_en=True, wr_reg=R_IO, wr_src=WR_IMM, imm=0x02) # SCL=1,SDA=0
    f.seq("S_I2C_IDL1","S_RD_CTR0",  wr_en=True, wr_reg=R_IO, wr_src=WR_IMM, imm=0x03) # SCL=1,SDA=1

    # Read counter from EEPROM[0x00]
    rid_ctr = reg_ret(ret_top_map, "S_SAVE_CTR")
    f.seq("S_RD_CTR0", "S_RD_CTR1",   wr_en=True, wr_reg=R_ARG,     wr_src=WR_IMM, imm=0x00)
    f.seq("S_RD_CTR1", "EE_START0",   wr_en=True, wr_reg=R_RET_TOP, wr_src=WR_IMM, imm=rid_ctr)
    f.seq("S_SAVE_CTR","S_RD_LEN0",   rd_reg=R_TXRX, wr_en=True, wr_reg=R_CTR, wr_src=WR_RBANK)

    # Read string length from EEPROM[0x01]
    rid_len = reg_ret(ret_top_map, "S_SAVE_LEN")
    f.seq("S_RD_LEN0", "S_RD_LEN1",   wr_en=True, wr_reg=R_ARG,     wr_src=WR_IMM, imm=0x01)
    f.seq("S_RD_LEN1", "EE_START0",   wr_en=True, wr_reg=R_RET_TOP, wr_src=WR_IMM, imm=rid_len)
    f.seq("S_SAVE_LEN","S_CLAMP_LEN", rd_reg=R_TXRX, wr_en=True, wr_reg=R_LEN, wr_src=WR_RBANK)

    # Clamp R_LEN to max 128 in 1 bubble using direct cond lookup on R_LEN!
    f.add_state("S_CLAMP_LEN", rd_reg=R_LEN, cond_src=COND_RBANK, fn=lambda c:
        dict(next="LCD_INIT_ST0", wr_en=True, wr_reg=R_LEN, wr_src=WR_IMM, imm=128)
        if c > 128 else
        dict(next="LCD_INIT_ST0")
    )

    # LCD 4-bit initialization: send 0x30, 0x30, 0x30, 0x20 over one I2C frame
    f.seq("LCD_INIT_ST0", "LCD_INIT_ST1", wr_en=True, wr_reg=R_RS, wr_src=WR_IMM, imm=0)
    f.seq("LCD_INIT_ST1", "LCD_INIT_ST2", wr_en=True, wr_reg=R_IO, wr_src=WR_IMM, imm=0x01)
    f.seq("LCD_INIT_ST2", "LCD_INIT_ST3", wr_en=True, wr_reg=R_IO, wr_src=WR_IMM, imm=0x03)
    f.seq("LCD_INIT_ST3", "LCD_INIT_ST4", wr_en=True, wr_reg=R_IO, wr_src=WR_IMM, imm=0x02)
    f.seq("LCD_INIT_ST4", "LCD_INIT_ADDR0", wr_en=True, wr_reg=R_IO, wr_src=WR_IMM, imm=0x00)

    rid_i2c_init = reg_ret(ret_i2c_map, "LCD_INIT_N0A")
    f.seq("LCD_INIT_ADDR0", "LCD_INIT_ADDR1", wr_en=True, wr_reg=R_TXRX,    wr_src=WR_IMM, imm=0x4E)
    f.seq("LCD_INIT_ADDR1", "I2C_TX_INIT",    wr_en=True, wr_reg=R_RET_I2C, wr_src=WR_IMM, imm=rid_i2c_init)

    init_nibs = [(0x30, "N0", "N1"), (0x30, "N1", "N2"), (0x30, "N2", "N3"), (0x20, "N3", "STOP")]
    for nib, cur_tag, nxt_tag in init_nibs:
        nxt_state = "LCD_INIT_STOP0" if nxt_tag == "STOP" else f"LCD_INIT_{nxt_tag}A"
        rid = reg_ret(ret_nib_map, nxt_state)
        f.seq(f"LCD_INIT_{cur_tag}A", f"LCD_INIT_{cur_tag}B", wr_en=True, wr_reg=R_NIB_CUR, wr_src=WR_IMM, imm=nib)
        f.seq(f"LCD_INIT_{cur_tag}B", "LCD_PULSE_EN1",        wr_en=True, wr_reg=R_RET_NIB, wr_src=WR_IMM, imm=rid)

    f.seq("LCD_INIT_STOP0", "LCD_INIT_STOP1", wr_en=True, wr_reg=R_IO, wr_src=WR_IMM, imm=0x00)
    f.seq("LCD_INIT_STOP1", "LCD_INIT_STOP2", wr_en=True, wr_reg=R_IO, wr_src=WR_IMM, imm=0x02)
    f.seq("LCD_INIT_STOP2", "LCD_CMD_0A",     wr_en=True, wr_reg=R_IO, wr_src=WR_IMM, imm=0x03)

    # HD44780 4-bit configuration commands: 0x28, 0x0C, 0x06, 0x01
    init_cmds = [(0x28, 0), (0x0C, 1), (0x06, 2), (0x01, 3)]
    for cmd_val, ci in init_cmds:
        nxt_after = "S_HUND_INIT" if ci == 3 else f"LCD_CMD_{ci+1}A"
        rid = reg_ret(ret_top_map, nxt_after)
        f.seq(f"LCD_CMD_{ci}A", f"LCD_CMD_{ci}B", wr_en=True, wr_reg=R_ARG,     wr_src=WR_IMM, imm=cmd_val)
        f.seq(f"LCD_CMD_{ci}B", "LCD_SEND_CMD",   wr_en=True, wr_reg=R_RET_TOP, wr_src=WR_IMM, imm=rid)

    # Convert R_CTR (0..255) to 3 decimal ASCII digits using direct cond range checks!
    # Hundreds digit
    f.seq("S_HUND_INIT", "S_HUND_LOOP", wr_en=True, wr_reg=R_IDX, wr_src=WR_IMM, imm=ord('0'))
    f.add_state("S_HUND_LOOP", rd_reg=R_CTR, cond_src=COND_RBANK, fn=lambda c:
        dict(next="S_HUND_INC", wr_en=True, wr_reg=R_CTR, wr_src=WR_ADDER, adder=SUB_IMM, imm=100)
        if c >= 100 else
        dict(next="S_HUND_SEND0")
    )
    f.seq("S_HUND_INC", "S_HUND_LOOP", rd_reg=R_IDX, wr_en=True, wr_reg=R_IDX, wr_src=WR_ADDER, adder=ADD_IMM, imm=1)
    rid_hund = reg_ret(ret_top_map, "S_TENS_INIT")
    f.seq("S_HUND_SEND0", "S_HUND_SEND1", rd_reg=R_IDX, wr_en=True, wr_reg=R_ARG,     wr_src=WR_RBANK)
    f.seq("S_HUND_SEND1", "LCD_SEND_DATA",              wr_en=True, wr_reg=R_RET_TOP, wr_src=WR_IMM, imm=rid_hund)

    # Tens digit
    f.seq("S_TENS_INIT", "S_TENS_LOOP", wr_en=True, wr_reg=R_IDX, wr_src=WR_IMM, imm=ord('0'))
    f.add_state("S_TENS_LOOP", rd_reg=R_CTR, cond_src=COND_RBANK, fn=lambda c:
        dict(next="S_TENS_INC", wr_en=True, wr_reg=R_CTR, wr_src=WR_ADDER, adder=SUB_IMM, imm=10)
        if c >= 10 else
        dict(next="S_TENS_SEND0")
    )
    f.seq("S_TENS_INC", "S_TENS_LOOP", rd_reg=R_IDX, wr_en=True, wr_reg=R_IDX, wr_src=WR_ADDER, adder=ADD_IMM, imm=1)
    rid_tens = reg_ret(ret_top_map, "S_ONES_SEND0")
    f.seq("S_TENS_SEND0", "S_TENS_SEND1", rd_reg=R_IDX, wr_en=True, wr_reg=R_ARG,     wr_src=WR_RBANK)
    f.seq("S_TENS_SEND1", "LCD_SEND_DATA",              wr_en=True, wr_reg=R_RET_TOP, wr_src=WR_IMM, imm=rid_tens)

    # Ones digit
    rid_ones = reg_ret(ret_top_map, "S_COLON_0")
    f.seq("S_ONES_SEND0", "S_ONES_SEND1", rd_reg=R_CTR, wr_en=True, wr_reg=R_ARG,     wr_src=WR_ADDER, adder=ADD_IMM, imm=ord('0'))
    f.seq("S_ONES_SEND1", "LCD_SEND_DATA",              wr_en=True, wr_reg=R_RET_TOP, wr_src=WR_IMM, imm=rid_ones)

    # Separator ": "
    rid_colon = reg_ret(ret_top_map, "S_SPACE_0")
    f.seq("S_COLON_0", "S_COLON_1", wr_en=True, wr_reg=R_ARG,     wr_src=WR_IMM, imm=ord(':'))
    f.seq("S_COLON_1", "LCD_SEND_DATA", wr_en=True, wr_reg=R_RET_TOP, wr_src=WR_IMM, imm=rid_colon)

    rid_space = reg_ret(ret_top_map, "S_STR_INIT")
    f.seq("S_SPACE_0", "S_SPACE_1", wr_en=True, wr_reg=R_ARG,     wr_src=WR_IMM, imm=ord(' '))
    f.seq("S_SPACE_1", "LCD_SEND_DATA", wr_en=True, wr_reg=R_RET_TOP, wr_src=WR_IMM, imm=rid_space)

    # Stream ASCII string EEPROM[2 .. 2+R_LEN-1] -> I2C LCD
    f.seq("S_STR_INIT",     "S_STR_LOAD_LEN", wr_en=True, wr_reg=R_IDX, wr_src=WR_IMM, imm=0)
    f.seq("S_STR_LOAD_LEN", "S_STR_CMP",      rd_reg=R_LEN, adder=LOAD_OP_B)
    f.seq("S_STR_CMP",      "S_STR_BRANCH",   rd_reg=R_IDX, adder=SUB_OP_B, flag_we=True)
    f.add_state("S_STR_BRANCH", rd_reg=0, cond_src=COND_FLAG_C, fn=lambda c:
        dict(next="S_DONE") if (c & 1) else dict(next="S_STR_EE0")
    )

    rid_str_ee  = reg_ret(ret_top_map, "S_STR_LCD0")
    rid_str_lcd = reg_ret(ret_top_map, "S_STR_INC")
    f.seq("S_STR_EE0",  "S_STR_EE1",    rd_reg=R_IDX,  wr_en=True, wr_reg=R_ARG,     wr_src=WR_ADDER, adder=ADD_IMM, imm=2)
    f.seq("S_STR_EE1",  "EE_START0",                   wr_en=True, wr_reg=R_RET_TOP, wr_src=WR_IMM,   imm=rid_str_ee)
    f.seq("S_STR_LCD0", "S_STR_LCD1",   rd_reg=R_TXRX, wr_en=True, wr_reg=R_ARG,     wr_src=WR_RBANK)
    f.seq("S_STR_LCD1", "LCD_SEND_DATA",               wr_en=True, wr_reg=R_RET_TOP, wr_src=WR_IMM,   imm=rid_str_lcd)
    f.seq("S_STR_INC",  "S_STR_LOAD_LEN", rd_reg=R_IDX, wr_en=True, wr_reg=R_IDX,    wr_src=WR_ADDER, adder=ADD_IMM, imm=1)

    # Done & Halt bubble (self-loop!)
    f.seq("S_DONE", "S_HALT", wr_en=True, wr_reg=R_IO, wr_src=WR_IMM, imm=0x07) # SCL=1, SDA=1, DONE=1
    f.seq("S_HALT", "S_HALT")

    # =========================================================================
    # 2. SUB-FSM: EEPROM RANDOM READ (0x50)
    #    Input : R_ARG = memory address, R_RET_TOP = return ID
    #    Output: R_TXRX = byte read
    # =========================================================================
    f.seq("EE_START0", "EE_START1", wr_en=True, wr_reg=R_IO, wr_src=WR_IMM, imm=0x01)
    f.seq("EE_START1", "EE_START2", wr_en=True, wr_reg=R_IO, wr_src=WR_IMM, imm=0x03)
    f.seq("EE_START2", "EE_START3", wr_en=True, wr_reg=R_IO, wr_src=WR_IMM, imm=0x02)
    f.seq("EE_START3", "EE_WADDR0", wr_en=True, wr_reg=R_IO, wr_src=WR_IMM, imm=0x00)

    rid_ee_waddr = reg_ret(ret_i2c_map, "EE_PTR0")
    f.seq("EE_WADDR0", "EE_WADDR1",  wr_en=True, wr_reg=R_TXRX,    wr_src=WR_IMM, imm=0xA0)
    f.seq("EE_WADDR1", "I2C_TX_INIT",wr_en=True, wr_reg=R_RET_I2C, wr_src=WR_IMM, imm=rid_ee_waddr)

    rid_ee_ptr = reg_ret(ret_i2c_map, "EE_RSTART0")
    f.seq("EE_PTR0",   "EE_PTR1",    rd_reg=R_ARG, wr_en=True, wr_reg=R_TXRX,    wr_src=WR_RBANK)
    f.seq("EE_PTR1",   "I2C_TX_INIT",              wr_en=True, wr_reg=R_RET_I2C, wr_src=WR_IMM, imm=rid_ee_ptr)

    # Repeated START + Read address 0xA1
    f.seq("EE_RSTART0","EE_RSTART1", wr_en=True, wr_reg=R_IO, wr_src=WR_IMM, imm=0x01)
    f.seq("EE_RSTART1","EE_RSTART2", wr_en=True, wr_reg=R_IO, wr_src=WR_IMM, imm=0x03)
    f.seq("EE_RSTART2","EE_RSTART3", wr_en=True, wr_reg=R_IO, wr_src=WR_IMM, imm=0x02)
    f.seq("EE_RSTART3","EE_RADDR0",  wr_en=True, wr_reg=R_IO, wr_src=WR_IMM, imm=0x00)

    rid_ee_raddr = reg_ret(ret_i2c_map, "EE_RX_INIT0")
    f.seq("EE_RADDR0", "EE_RADDR1",  wr_en=True, wr_reg=R_TXRX,    wr_src=WR_IMM, imm=0xA1)
    f.seq("EE_RADDR1", "I2C_TX_INIT",wr_en=True, wr_reg=R_RET_I2C, wr_src=WR_IMM, imm=rid_ee_raddr)

    # Read 8 bits MSB-first from world_in[0] (SDA_in) + NACK + STOP
    f.seq("EE_RX_INIT0","EE_RX_INIT1", wr_en=True, wr_reg=R_TXRX, wr_src=WR_IMM, imm=0)
    f.seq("EE_RX_INIT1","EE_RX_SCL0",  wr_en=True, wr_reg=R_CNT,  wr_src=WR_IMM, imm=8)
    f.seq("EE_RX_SCL0", "EE_RX_SCL1",  wr_en=True, wr_reg=R_IO,   wr_src=WR_IMM, imm=0x01)
    f.seq("EE_RX_SCL1", "EE_RX_SAMP",  wr_en=True, wr_reg=R_IO,   wr_src=WR_IMM, imm=0x03)
    f.seq("EE_RX_SAMP", "EE_RX_LOW",   rd_reg=R_TXRX, wr_en=True, wr_reg=R_TXRX, wr_src=WR_ADDER, adder=SHL_WBIT)
    f.seq("EE_RX_LOW",  "EE_RX_DEC",   wr_en=True, wr_reg=R_IO,   wr_src=WR_IMM, imm=0x01)
    f.seq("EE_RX_DEC",  "EE_RX_CHK",   rd_reg=R_CNT,  wr_en=True, wr_reg=R_CNT,  wr_src=WR_ADDER, adder=SUB_IMM, imm=1)
    f.add_state("EE_RX_CHK", rd_reg=R_CNT, cond_src=COND_RBANK, fn=lambda c:
        dict(next="EE_RX_NACK0") if c == 0 else dict(next="EE_RX_SCL0")
    )
    f.seq("EE_RX_NACK0","EE_RX_NACK1", wr_en=True, wr_reg=R_IO, wr_src=WR_IMM, imm=0x01)
    f.seq("EE_RX_NACK1","EE_RX_NACK2", wr_en=True, wr_reg=R_IO, wr_src=WR_IMM, imm=0x03)
    f.seq("EE_RX_NACK2","EE_STOP0",    wr_en=True, wr_reg=R_IO, wr_src=WR_IMM, imm=0x00)
    f.seq("EE_STOP0",   "EE_STOP1",    wr_en=True, wr_reg=R_IO, wr_src=WR_IMM, imm=0x02)
    f.seq("EE_STOP1",   "RET_TOP",     wr_en=True, wr_reg=R_IO, wr_src=WR_IMM, imm=0x03)

    # =========================================================================
    # 3. SUB-FSM: LCD SEND BYTE (PCF8574 @ 0x27 -> HD44780 4-bit)
    #    Input: R_ARG = byte, R_RS = 0/1, R_RET_TOP = return ID
    # =========================================================================
    f.seq("LCD_SEND_CMD",  "LCD_START0", wr_en=True, wr_reg=R_RS, wr_src=WR_IMM, imm=0)
    f.seq("LCD_SEND_DATA", "LCD_START0", wr_en=True, wr_reg=R_RS, wr_src=WR_IMM, imm=1)

    f.seq("LCD_START0", "LCD_START1", wr_en=True, wr_reg=R_IO, wr_src=WR_IMM, imm=0x01)
    f.seq("LCD_START1", "LCD_START2", wr_en=True, wr_reg=R_IO, wr_src=WR_IMM, imm=0x03)
    f.seq("LCD_START2", "LCD_START3", wr_en=True, wr_reg=R_IO, wr_src=WR_IMM, imm=0x02)
    f.seq("LCD_START3", "LCD_ADDR0",  wr_en=True, wr_reg=R_IO, wr_src=WR_IMM, imm=0x00)

    rid_lcd_addr = reg_ret(ret_i2c_map, "LCD_SPLIT_I0")
    f.seq("LCD_ADDR0", "LCD_ADDR1",   wr_en=True, wr_reg=R_TXRX,    wr_src=WR_IMM, imm=0x4E)
    f.seq("LCD_ADDR1", "I2C_TX_INIT", wr_en=True, wr_reg=R_RET_I2C, wr_src=WR_IMM, imm=rid_lcd_addr)

    # Split R_ARG into R_NIB_HI (high nibble << 4) and R_ARG (low nibble << 4)
    f.seq("LCD_SPLIT_I0", "LCD_SPLIT_I1", wr_en=True, wr_reg=R_NIB_HI, wr_src=WR_IMM, imm=0)
    f.seq("LCD_SPLIT_I1", "LCD_SPLIT_S0", wr_en=True, wr_reg=R_CNT,    wr_src=WR_IMM, imm=4)
    f.seq("LCD_SPLIT_S0", "LCD_SPLIT_S1", rd_reg=R_ARG,    wr_en=True, wr_reg=R_ARG,    wr_src=WR_ADDER, adder=SHL_0, flag_we=True)
    f.seq("LCD_SPLIT_S1", "LCD_SPLIT_D",  rd_reg=R_NIB_HI, wr_en=True, wr_reg=R_NIB_HI, wr_src=WR_ADDER, adder=SHL_C)
    f.seq("LCD_SPLIT_D",  "LCD_SPLIT_C",  rd_reg=R_CNT,    wr_en=True, wr_reg=R_CNT,    wr_src=WR_ADDER, adder=SUB_IMM, imm=1)
    f.add_state("LCD_SPLIT_C", rd_reg=R_CNT, cond_src=COND_RBANK, fn=lambda c:
        dict(next="LCD_SHL_HI0") if c == 0 else dict(next="LCD_SPLIT_S0")
    )
    f.seq("LCD_SHL_HI0", "LCD_SHL_HI1", rd_reg=R_NIB_HI, wr_en=True, wr_reg=R_NIB_HI, wr_src=WR_ADDER, adder=SHL_0)
    f.seq("LCD_SHL_HI1", "LCD_SHL_HI2", rd_reg=R_NIB_HI, wr_en=True, wr_reg=R_NIB_HI, wr_src=WR_ADDER, adder=SHL_0)
    f.seq("LCD_SHL_HI2", "LCD_SHL_HI3", rd_reg=R_NIB_HI, wr_en=True, wr_reg=R_NIB_HI, wr_src=WR_ADDER, adder=SHL_0)
    f.seq("LCD_SHL_HI3", "LCD_HI_NIB0", rd_reg=R_NIB_HI, wr_en=True, wr_reg=R_NIB_HI, wr_src=WR_ADDER, adder=SHL_0)

    # Pulse high nibble then low nibble
    rid_nib_hi = reg_ret(ret_nib_map, "LCD_LO_NIB0")
    rid_nib_lo = reg_ret(ret_nib_map, "LCD_STOP0")
    f.seq("LCD_HI_NIB0", "LCD_HI_NIB1", rd_reg=R_NIB_HI, wr_en=True, wr_reg=R_NIB_CUR, wr_src=WR_RBANK)
    f.seq("LCD_HI_NIB1", "LCD_PULSE_EN1",                wr_en=True, wr_reg=R_RET_NIB, wr_src=WR_IMM, imm=rid_nib_hi)
    f.seq("LCD_LO_NIB0", "LCD_LO_NIB1", rd_reg=R_ARG,    wr_en=True, wr_reg=R_NIB_CUR, wr_src=WR_RBANK)
    f.seq("LCD_LO_NIB1", "LCD_PULSE_EN1",                wr_en=True, wr_reg=R_RET_NIB, wr_src=WR_IMM, imm=rid_nib_lo)

    f.seq("LCD_STOP0", "LCD_STOP1", wr_en=True, wr_reg=R_IO, wr_src=WR_IMM, imm=0x00)
    f.seq("LCD_STOP1", "LCD_STOP2", wr_en=True, wr_reg=R_IO, wr_src=WR_IMM, imm=0x02)
    f.seq("LCD_STOP2", "RET_TOP",   wr_en=True, wr_reg=R_IO, wr_src=WR_IMM, imm=0x03)

    # =========================================================================
    # 4. SUB-FSM: LCD PULSE NIBBLE (EN=1 then EN=0)
    #    Input: R_NIB_CUR = {nib, 4'b0}, R_RS = 0/1, R_RET_NIB = return ID
    # =========================================================================
    rid_en1 = reg_ret(ret_i2c_map, "LCD_PULSE_EN0")
    rid_en0 = reg_ret(ret_i2c_map, "RET_NIB")

    f.add_state("LCD_PULSE_EN1", rd_reg=R_RS, cond_src=COND_RBANK, fn=lambda c:
        dict(next="LCD_EN1_DATA") if (c & 1) else dict(next="LCD_EN1_CMD")
    )
    f.seq("LCD_EN1_CMD",  "LCD_EN1_GO", rd_reg=R_NIB_CUR, wr_en=True, wr_reg=R_TXRX, wr_src=WR_ADDER, adder=ADD_IMM, imm=0x0C)
    f.seq("LCD_EN1_DATA", "LCD_EN1_GO", rd_reg=R_NIB_CUR, wr_en=True, wr_reg=R_TXRX, wr_src=WR_ADDER, adder=ADD_IMM, imm=0x0D)
    f.seq("LCD_EN1_GO",   "I2C_TX_INIT",                  wr_en=True, wr_reg=R_RET_I2C, wr_src=WR_IMM, imm=rid_en1)

    f.add_state("LCD_PULSE_EN0", rd_reg=R_RS, cond_src=COND_RBANK, fn=lambda c:
        dict(next="LCD_EN0_DATA") if (c & 1) else dict(next="LCD_EN0_CMD")
    )
    f.seq("LCD_EN0_CMD",  "LCD_EN0_GO", rd_reg=R_NIB_CUR, wr_en=True, wr_reg=R_TXRX, wr_src=WR_ADDER, adder=ADD_IMM, imm=0x08)
    f.seq("LCD_EN0_DATA", "LCD_EN0_GO", rd_reg=R_NIB_CUR, wr_en=True, wr_reg=R_TXRX, wr_src=WR_ADDER, adder=ADD_IMM, imm=0x09)
    f.seq("LCD_EN0_GO",   "I2C_TX_INIT",                  wr_en=True, wr_reg=R_RET_I2C, wr_src=WR_IMM, imm=rid_en0)

    # =========================================================================
    # 5. SUB-FSM: I2C TX BYTE (shifts R_TXRX MSB-first + 9th ACK clock)
    #    Input: R_TXRX = byte, R_RET_I2C = return ID
    # =========================================================================
    f.seq("I2C_TX_INIT", "I2C_TX_BIT", wr_en=True, wr_reg=R_CNT, wr_src=WR_IMM, imm=8)
    # Inspect MSB of R_TXRX directly via cond lookup AND shift left in the same cycle!
    f.add_state("I2C_TX_BIT", rd_reg=R_TXRX, cond_src=COND_RBANK, fn=lambda c:
        dict(next="I2C_TX_1A", wr_en=True, wr_reg=R_TXRX, wr_src=WR_ADDER, adder=SHL_0)
        if c >= 128 else
        dict(next="I2C_TX_0A", wr_en=True, wr_reg=R_TXRX, wr_src=WR_ADDER, adder=SHL_0)
    )
    f.seq("I2C_TX_0A", "I2C_TX_0B", wr_en=True, wr_reg=R_IO, wr_src=WR_IMM, imm=0x00)
    f.seq("I2C_TX_0B", "I2C_TX_0C", wr_en=True, wr_reg=R_IO, wr_src=WR_IMM, imm=0x02)
    f.seq("I2C_TX_0C", "I2C_TX_DEC",wr_en=True, wr_reg=R_IO, wr_src=WR_IMM, imm=0x00)

    f.seq("I2C_TX_1A", "I2C_TX_1B", wr_en=True, wr_reg=R_IO, wr_src=WR_IMM, imm=0x01)
    f.seq("I2C_TX_1B", "I2C_TX_1C", wr_en=True, wr_reg=R_IO, wr_src=WR_IMM, imm=0x03)
    f.seq("I2C_TX_1C", "I2C_TX_DEC",wr_en=True, wr_reg=R_IO, wr_src=WR_IMM, imm=0x01)

    f.seq("I2C_TX_DEC", "I2C_TX_CHK", rd_reg=R_CNT, wr_en=True, wr_reg=R_CNT, wr_src=WR_ADDER, adder=SUB_IMM, imm=1)
    f.add_state("I2C_TX_CHK", rd_reg=R_CNT, cond_src=COND_RBANK, fn=lambda c:
        dict(next="I2C_TX_ACK0") if c == 0 else dict(next="I2C_TX_BIT")
    )
    f.seq("I2C_TX_ACK0", "I2C_TX_ACK1", wr_en=True, wr_reg=R_IO, wr_src=WR_IMM, imm=0x01)
    f.seq("I2C_TX_ACK1", "I2C_TX_ACK2", wr_en=True, wr_reg=R_IO, wr_src=WR_IMM, imm=0x03)
    f.seq("I2C_TX_ACK2", "RET_I2C",     wr_en=True, wr_reg=R_IO, wr_src=WR_IMM, imm=0x01)

    # =========================================================================
    # 6. RETURN DISPATCH BUBBLES (1-cycle multi-way jump via {R_RET, state})
    # =========================================================================
    f.add_state("RET_TOP", rd_reg=R_RET_TOP, cond_src=COND_RBANK,
                fn=lambda c: dict(next=ret_top_map.get(c, "S_HALT")))
    f.add_state("RET_NIB", rd_reg=R_RET_NIB, cond_src=COND_RBANK,
                fn=lambda c: dict(next=ret_nib_map.get(c, "S_HALT")))
    f.add_state("RET_I2C", rd_reg=R_RET_I2C, cond_src=COND_RBANK,
                fn=lambda c: dict(next=ret_i2c_map.get(c, "S_HALT")))

    return f


def main():
    fsm = build_eeprom_lcd_fsm()
    table = fsm.compile()
    out_dir = os.path.dirname(os.path.abspath(__file__))
    out_path = os.path.join(out_dir, "state_table.hex")

    with open(out_path, "w") as fp:
        for word in table:
            fp.write(f"{word:09x}\n")

    print(f"Compiled {len(fsm.order)} state bubbles (of 256 max) -> {out_path} ({len(table)} entries x 36 bits)")


if __name__ == "__main__":
    main()
