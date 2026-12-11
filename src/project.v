/*
 * Copyright (c) 2026 Peter Hindes
 * SPDX-License-Identifier: Apache-2.0
 */

`default_nettype none

// =============================================================================
// Tiny Tapeout Top-Level: General-Purpose Architectural State Machine
// =============================================================================
// Pinout:
//   ui_in[7:0]  : RP2040 -> ASIC (state table word bytes, phases 4..8)
//   uo_out[7:0] : ASIC -> RP2040 ({phase[3:0], addr_nibble[3:0]})
//                   phase 0..3 : sends rom_addr[3:0], [7:4], [11:8], [15:12]
//                   phase 4..7 : receives rom_word[7:0] .. [31:24] on ui_in
//                   phase 8    : receives rom_word[35:32] on ui_in[3:0] & EXEC
//   uio_in[7:0] : Bidirectional World inputs  (World -> State Block via in_mux)
//   uio_out[7:0]: Bidirectional World outputs (R Bank -> World via out_mux)
//   uio_oe[7:0] : Bidirectional World directions (R Bank -> World via oe_mux)
//                   1 = drive uio_out[i], 0 = Hi-Z / input (open-drain safe!)
// =============================================================================

module tt_um_peterhindes_state_machine #(
    parameter integer DATA_WIDTH  = 8,
    parameter integer REG_ADDR_W  = 3,   // 8 registers (R0..R7) for 1x1 tile; set 4 for 16 regs (1x2)
    parameter integer STATE_WIDTH = 8,
    parameter integer COND_WIDTH  = 8
) (
    input  wire [7:0] ui_in,
    output wire [7:0] uo_out,
    input  wire [7:0] uio_in,
    output wire [7:0] uio_out,
    output wire [7:0] uio_oe,
    input  wire       ena,
    input  wire       clk,
    input  wire       rst_n
);

    localparam integer NUM_REGS = (1 << REG_ADDR_W);

    // -------------------------------------------------------------------------
    // State Block Registers
    // -------------------------------------------------------------------------
    reg [STATE_WIDTH-1:0] state_reg;
    reg [REG_ADDR_W-1:0]  rd_mux_sel_reg;
    reg [REG_ADDR_W-1:0]  out_mux_sel_reg;
    reg [REG_ADDR_W-1:0]  oe_mux_sel_reg;
    reg [2:0]             in_mux_sel_reg;
    reg [1:0]             cond_sel_reg;
    reg [DATA_WIDTH-1:0]  op_b_reg;
    reg                   flag_c;

    // RP2040 9-cycle state-table fetch engine
    reg [3:0]  phase;
    reg [31:0] rom_buf;

    // -------------------------------------------------------------------------
    // 1. Bottom Mux (in_mux): World (uio_in) -> State Block
    // -------------------------------------------------------------------------
    wire world_bit = uio_in[in_mux_sel_reg];

    // -------------------------------------------------------------------------
    // 2. R Bank (Register Bank)
    // -------------------------------------------------------------------------
    reg [DATA_WIDTH-1:0] r_bank [0:NUM_REGS-1];

    // -------------------------------------------------------------------------
    // 3. Top-Left Mux (rbank_rd_mux): R Bank -> State Block
    // -------------------------------------------------------------------------
    wire [DATA_WIDTH-1:0] rbank_rd_val = r_bank[rd_mux_sel_reg];

    // -------------------------------------------------------------------------
    // 4. Top-Right Muxes (out_mux & oe_mux): R Bank -> World (uio_out, uio_oe)
    // -------------------------------------------------------------------------
    assign uio_out = r_bank[out_mux_sel_reg];
    assign uio_oe  = r_bank[oe_mux_sel_reg];

    // -------------------------------------------------------------------------
    // State Table Address: { cond_byte[7:0], state_reg[7:0] }
    // -------------------------------------------------------------------------
    reg [COND_WIDTH-1:0] cond_byte;
    always @(*) begin
        case (cond_sel_reg)
            2'd0:    cond_byte = rbank_rd_val;
            2'd1:    cond_byte = uio_in;
            2'd2:    cond_byte = {7'b0, world_bit};
            2'd3:    cond_byte = {7'b0, flag_c};
            default: cond_byte = 8'd0;
        endcase
    end

    wire [15:0] rom_addr = {cond_byte, state_reg};

    // Drive RP2040 bus: uo_out = {phase[3:0], addr_nibble[3:0]}
    reg [3:0] addr_nibble;
    always @(*) begin
        case (phase[1:0])
            2'd0: addr_nibble = rom_addr[3:0];
            2'd1: addr_nibble = rom_addr[7:4];
            2'd2: addr_nibble = rom_addr[11:8];
            2'd3: addr_nibble = rom_addr[15:12];
        endcase
    end
    assign uo_out = {phase, addr_nibble};

    // Full 36-bit state table word assembled on phase == 8
    wire [35:0] rom_word = {ui_in[3:0], rom_buf};

    // Direct field extraction (no opcode decoder)
    wire [7:0]            next_state      = rom_word[7:0];
    wire [7:0]            imm8            = rom_word[15:8];
    wire [REG_ADDR_W-1:0] wr_reg          = rom_word[16 + REG_ADDR_W - 1 : 16];
    wire                  wr_en           = rom_word[20];
    wire [1:0]            wr_mux_sel      = rom_word[22:21];
    wire [2:0]            adder_mode      = rom_word[25:23];
    wire [REG_ADDR_W-1:0] next_rd_mux_sel = rom_word[26 + REG_ADDR_W - 1 : 26];
    wire [1:0]            next_cond_sel   = rom_word[31:30];
    wire [1:0]            io_sel_mode     = rom_word[33:32];
    wire                  flag_we         = rom_word[34];

    // -------------------------------------------------------------------------
    // 5. Adder Block (right of State Block)
    // -------------------------------------------------------------------------
    reg [7:0] adder_b;
    reg       adder_sub;
    reg       adder_cin;

    always @(*) begin
        adder_b   = imm8;
        adder_sub = 1'b0;
        adder_cin = 1'b0;
        case (adder_mode)
            3'd0: begin adder_b = imm8;         adder_sub = 1'b0; adder_cin = 1'b0;      end
            3'd1: begin adder_b = imm8;         adder_sub = 1'b1; adder_cin = 1'b1;      end
            3'd2: begin adder_b = rbank_rd_val; adder_sub = 1'b0; adder_cin = 1'b0;      end
            3'd3: begin adder_b = rbank_rd_val; adder_sub = 1'b0; adder_cin = flag_c;    end
            3'd4: begin adder_b = rbank_rd_val; adder_sub = 1'b0; adder_cin = world_bit; end
            3'd5: begin adder_b = op_b_reg;     adder_sub = 1'b0; adder_cin = 1'b0;      end
            3'd6: begin adder_b = op_b_reg;     adder_sub = 1'b1; adder_cin = 1'b1;      end
            default: begin adder_b = 8'd0;      adder_sub = 1'b0; adder_cin = 1'b0;      end
        endcase
    end

    wire [7:0] adder_b_eff = adder_sub ? ~adder_b : adder_b;
    wire [8:0] adder_full  = {1'b0, rbank_rd_val} + {1'b0, adder_b_eff} + {8'b0, adder_cin};
    wire [7:0] adder_sum   = adder_full[7:0];
    wire       adder_cout  = adder_full[8];

    // -------------------------------------------------------------------------
    // 6. Middle Mux (wr_mux): State Block -> R Bank
    // -------------------------------------------------------------------------
    reg [7:0] wr_mux_out;
    always @(*) begin
        case (wr_mux_sel)
            2'd0:    wr_mux_out = imm8;
            2'd1:    wr_mux_out = adder_sum;
            2'd2:    wr_mux_out = rbank_rd_val;
            2'd3:    wr_mux_out = uio_in;
            default: wr_mux_out = 8'd0;
        endcase
    end

    // -------------------------------------------------------------------------
    // Sequential State, Fetch Engine, and R Bank Updates
    // -------------------------------------------------------------------------
    wire _unused = &{1'b0, ui_in[7:4], rom_word[35], rom_word[29], rom_word[19]};
    integer i;

    always @(posedge clk or negedge rst_n) begin
        if (!rst_n) begin
            phase           <= 4'd0;
            rom_buf         <= 32'd0;
            state_reg       <= 8'd0;
            rd_mux_sel_reg  <= {REG_ADDR_W{1'b0}};
            out_mux_sel_reg <= {REG_ADDR_W{1'b0}};
            oe_mux_sel_reg  <= {REG_ADDR_W{1'b0}};
            in_mux_sel_reg  <= 3'd0;
            cond_sel_reg    <= 2'd0;
            op_b_reg        <= 8'd0;
            flag_c          <= 1'b0;
            for (i = 0; i < NUM_REGS; i = i + 1)
                r_bank[i] <= 8'd0;
        end else if (ena) begin
            if (phase < 4'd8) begin
                phase <= phase + 4'd1;
                case (phase)
                    4'd4: rom_buf[7:0]   <= ui_in;
                    4'd5: rom_buf[15:8]  <= ui_in;
                    4'd6: rom_buf[23:16] <= ui_in;
                    4'd7: rom_buf[31:24] <= ui_in;
                    default: ;
                endcase
            end else begin
                // Phase 8: Execute state transition with assembled 36-bit rom_word
                phase          <= 4'd0;
                state_reg      <= next_state;
                rd_mux_sel_reg <= next_rd_mux_sel;
                cond_sel_reg   <= next_cond_sel;

                case (io_sel_mode)
                    2'd1: out_mux_sel_reg <= wr_reg;
                    2'd2: in_mux_sel_reg  <= wr_reg[2:0];
                    2'd3: oe_mux_sel_reg  <= wr_reg;
                    default: ;
                endcase

                if (adder_mode == 3'd7)
                    op_b_reg <= rbank_rd_val;

                if (flag_we)
                    flag_c <= adder_cout;

                if (wr_en)
                    r_bank[wr_reg] <= wr_mux_out;
            end
        end
    end

endmodule
