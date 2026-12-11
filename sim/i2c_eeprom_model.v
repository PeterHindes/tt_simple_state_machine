`timescale 1ns/1ps

// =============================================================================
// Emulated I2C EEPROM (AT24C02-style, 256 bytes, 7-bit I2C addr 0x50)
// =============================================================================
// Memory Map for the test application:
//   0x00        : 8-bit counter value (0..255)
//   0x01        : string length (0..128)
//   0x02..0x81  : ASCII string characters (up to 128 chars)
// =============================================================================

module i2c_eeprom_model #(
    parameter [6:0] I2C_ADDR = 7'h50
) (
    input  wire scl,
    inout  wire sda
);

    reg [7:0] mem [0:255];

    reg sda_drive_low;
    assign sda = sda_drive_low ? 1'b0 : 1'bz;

    wire sda_in = (sda !== 1'b0);
    wire scl_in = (scl !== 1'b0);

    // I2C Slave FSM states
    localparam [2:0] ST_IDLE      = 3'd0;
    localparam [2:0] ST_ADDR      = 3'd1;
    localparam [2:0] ST_ADDR_ACK  = 3'd2;
    localparam [2:0] ST_WR_PTR    = 3'd3;
    localparam [2:0] ST_WR_ACK    = 3'd4;
    localparam [2:0] ST_RD_DATA   = 3'd5;
    localparam [2:0] ST_RD_MACK   = 3'd6;

    reg [2:0] state;
    reg [3:0] bit_cnt;
    reg [7:0] shift_reg;
    reg [7:0] mem_ptr;
    reg       rw_bit;
    reg       addr_match;
    reg       ptr_set;

    integer i;
    initial begin
        sda_drive_low = 1'b0;
        state         = ST_IDLE;
        bit_cnt       = 4'd0;
        shift_reg     = 8'd0;
        mem_ptr       = 8'd0;
        rw_bit        = 1'b0;
        addr_match    = 1'b0;
        ptr_set       = 1'b0;
        for (i = 0; i < 256; i = i + 1)
            mem[i] = 8'h00;
    end

    // Detect I2C START (SDA falling while SCL is high)
    always @(negedge sda_in) begin
        if (scl_in) begin
            state         <= ST_ADDR;
            bit_cnt       <= 4'd0;
            shift_reg     <= 8'd0;
            addr_match    <= 1'b0;
            sda_drive_low <= 1'b0;
            ptr_set       <= 1'b0;
        end
    end

    // Detect I2C STOP (SDA rising while SCL is high)
    always @(posedge sda_in) begin
        if (scl_in) begin
            state         <= ST_IDLE;
            sda_drive_low <= 1'b0;
            addr_match    <= 1'b0;
        end
    end

    // Sample SDA on SCL rising edge
    always @(posedge scl_in) begin
        case (state)
            ST_ADDR: begin
                shift_reg <= {shift_reg[6:0], sda_in};
                if (bit_cnt == 4'd7) begin
                    if ({shift_reg[6:0]} == I2C_ADDR) begin
                        addr_match <= 1'b1;
                        rw_bit     <= sda_in;
                    end else begin
                        addr_match <= 1'b0;
                    end
                    state   <= ST_ADDR_ACK;
                    bit_cnt <= 4'd0;
                end else begin
                    bit_cnt <= bit_cnt + 4'd1;
                end
            end

            ST_ADDR_ACK: begin
                if (addr_match) begin
                    if (rw_bit) begin
                        shift_reg <= mem[mem_ptr];
                        state     <= ST_RD_DATA;
                        bit_cnt   <= 4'd0;
                    end else begin
                        state   <= ST_WR_PTR;
                        bit_cnt <= 4'd0;
                    end
                end else begin
                    state <= ST_IDLE;
                end
            end

            ST_WR_PTR: begin
                shift_reg <= {shift_reg[6:0], sda_in};
                if (bit_cnt == 4'd7) begin
                    if (!ptr_set) begin
                        mem_ptr <= {shift_reg[6:0], sda_in};
                        ptr_set <= 1'b1;
                    end else begin
                        mem[mem_ptr] <= {shift_reg[6:0], sda_in};
                        mem_ptr      <= mem_ptr + 8'd1;
                    end
                    state   <= ST_WR_ACK;
                    bit_cnt <= 4'd0;
                end else begin
                    bit_cnt <= bit_cnt + 4'd1;
                end
            end

            ST_WR_ACK: begin
                state   <= ST_WR_PTR;
                bit_cnt <= 4'd0;
            end

            ST_RD_DATA: begin
                if (bit_cnt == 4'd7) begin
                    state   <= ST_RD_MACK;
                    bit_cnt <= 4'd0;
                end else begin
                    bit_cnt <= bit_cnt + 4'd1;
                end
            end

            ST_RD_MACK: begin
                if (sda_in == 1'b0) begin
                    // Master ACKed: advance pointer and send next byte
                    mem_ptr   <= mem_ptr + 8'd1;
                    shift_reg <= mem[mem_ptr + 8'd1];
                    state     <= ST_RD_DATA;
                    bit_cnt   <= 4'd0;
                end else begin
                    // Master NACKed: wait for STOP or Repeated START
                    state <= ST_IDLE;
                end
            end

            default: ;
        endcase
    end

    // Drive SDA on SCL falling edge
    always @(negedge scl_in) begin
        case (state)
            ST_ADDR_ACK: begin
                sda_drive_low <= addr_match;
            end

            ST_WR_ACK: begin
                sda_drive_low <= 1'b1;
            end

            ST_RD_DATA: begin
                sda_drive_low <= ~shift_reg[7 - bit_cnt];
            end

            default: begin
                sda_drive_low <= 1'b0;
            end
        endcase
    end

endmodule
