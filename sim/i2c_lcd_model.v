`timescale 1ns/1ps

// =============================================================================
// Emulated Classic Arduino I2C LCD Module (PCF8574 @ 0x27 + HD44780 4-bit LCD)
// =============================================================================
// PCF8574 -> HD44780 standard backpack pinout:
//   P7..P4 = D7..D4 (4-bit data nibble)
//   P3     = Backlight (1 = ON)
//   P2     = EN (latched on falling edge 1 -> 0)
//   P1     = RW (0 = Write, 1 = Read)
//   P0     = RS (0 = Command, 1 = Data)
// =============================================================================

module i2c_lcd_model #(
    parameter [6:0] I2C_ADDR = 7'h27
) (
    input  wire scl,
    inout  wire sda
);

    reg sda_drive_low;
    assign sda = sda_drive_low ? 1'b0 : 1'bz;

    wire sda_in = (sda !== 1'b0);
    wire scl_in = (scl !== 1'b0);

    // I2C Slave FSM
    localparam [1:0] ST_IDLE     = 2'd0;
    localparam [1:0] ST_ADDR     = 2'd1;
    localparam [1:0] ST_ADDR_ACK = 2'd2;
    localparam [1:0] ST_DATA     = 2'd3;

    reg [1:0] state;
    reg [3:0] bit_cnt;
    reg [7:0] shift_reg;
    reg       addr_match;
    reg       in_data_ack;

    // PCF8574 & HD44780 state
    reg [7:0] pcf_port;
    reg       prev_en;
    reg       mode_4bit;
    reg       expect_low_nib;
    reg [3:0] high_nib;
    reg       display_on;
    reg       backlight_on;
    reg [6:0] ddram_addr;

    // Captured LCD display state for testbench verification
    reg [7:0] ddram    [0:127];
    reg [7:0] char_log [0:255];
    integer   char_count;
    integer   cmd_count;

    integer i;
    task reset_lcd;
        begin
            sda_drive_low  = 1'b0;
            state          = ST_IDLE;
            bit_cnt        = 4'd0;
            shift_reg      = 8'd0;
            addr_match     = 1'b0;
            in_data_ack    = 1'b0;
            pcf_port       = 8'd0;
            prev_en        = 1'b0;
            mode_4bit      = 1'b0;
            expect_low_nib = 1'b0;
            high_nib       = 4'd0;
            display_on     = 1'b0;
            backlight_on   = 1'b0;
            ddram_addr     = 7'd0;
            char_count     = 0;
            cmd_count      = 0;
            for (i = 0; i < 128; i = i + 1) ddram[i]    = 8'h20;
            for (i = 0; i < 256; i = i + 1) char_log[i] = 8'h00;
        end
    endtask

    initial begin
        reset_lcd();
    end

    // Process a newly latched 8-bit PCF8574 port byte
    task process_pcf_byte(input [7:0] val);
        reg       rs, rw, en, bl;
        reg [3:0] nib;
        reg [7:0] full_byte;
        begin
            rs  = val[0];
            rw  = val[1];
            en  = val[2];
            bl  = val[3];
            nib = val[7:4];

            backlight_on = bl;

            // HD44780 latches data on EN falling edge (1 -> 0) when RW == 0
            if (prev_en && !en && !rw) begin
                if (!mode_4bit) begin
                    // Still in 8-bit startup sequence; 0x2 switches to 4-bit mode
                    if (!rs && nib == 4'h2) begin
                        mode_4bit      = 1'b1;
                        expect_low_nib = 1'b0;
                        cmd_count      = cmd_count + 1;
                    end
                end else begin
                    if (!expect_low_nib) begin
                        high_nib       = nib;
                        expect_low_nib = 1'b1;
                    end else begin
                        full_byte      = {high_nib, nib};
                        expect_low_nib = 1'b0;
                        if (!rs) begin
                            // HD44780 Command
                            cmd_count = cmd_count + 1;
                            if (full_byte == 8'h01) begin
                                // Clear Display
                                ddram_addr = 7'd0;
                                char_count = 0;
                                for (i = 0; i < 128; i = i + 1) ddram[i] = 8'h20;
                                for (i = 0; i < 256; i = i + 1) char_log[i] = 8'h00;
                            end else if (full_byte == 8'h02) begin
                                // Return Home
                                ddram_addr = 7'd0;
                            end else if (full_byte[7:4] == 4'h0 && full_byte[3] == 1'b1) begin
                                // Display ON/OFF control
                                display_on = full_byte[2];
                            end else if (full_byte[7] == 1'b1) begin
                                // Set DDRAM address
                                ddram_addr = full_byte[6:0];
                            end
                        end else begin
                            // HD44780 Data (ASCII character)
                            ddram[ddram_addr] = full_byte;
                            ddram_addr        = ddram_addr + 7'd1;
                            if (char_count < 256) begin
                                char_log[char_count] = full_byte;
                                char_count           = char_count + 1;
                            end
                        end
                    end
                end
            end

            prev_en  = en;
            pcf_port = val;
        end
    endtask

    // Detect I2C START
    always @(negedge sda_in) begin
        if (scl_in) begin
            state         <= ST_ADDR;
            bit_cnt       <= 4'd0;
            shift_reg     <= 8'd0;
            addr_match    <= 1'b0;
            in_data_ack   <= 1'b0;
            sda_drive_low <= 1'b0;
        end
    end

    // Detect I2C STOP
    always @(posedge sda_in) begin
        if (scl_in) begin
            state         <= ST_IDLE;
            in_data_ack   <= 1'b0;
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
                    // Match 7-bit address and Write bit (sda_in == 0)
                    addr_match <= ({shift_reg[6:0]} == I2C_ADDR) && (sda_in == 1'b0);
                    state      <= ST_ADDR_ACK;
                    bit_cnt    <= 4'd0;
                end else begin
                    bit_cnt <= bit_cnt + 4'd1;
                end
            end

            ST_ADDR_ACK: begin
                if (addr_match) begin
                    state       <= ST_DATA;
                    bit_cnt     <= 4'd0;
                    in_data_ack <= 1'b0;
                end else begin
                    state <= ST_IDLE;
                end
            end

            ST_DATA: begin
                if (in_data_ack) begin
                    in_data_ack <= 1'b0;
                    bit_cnt     <= 4'd0;
                end else begin
                    shift_reg <= {shift_reg[6:0], sda_in};
                    if (bit_cnt == 4'd7) begin
                        process_pcf_byte({shift_reg[6:0], sda_in});
                        in_data_ack <= 1'b1;
                        bit_cnt     <= 4'd0;
                    end else begin
                        bit_cnt <= bit_cnt + 4'd1;
                    end
                end
            end

            default: ;
        endcase
    end

    // Drive ACK on SCL falling edge
    always @(negedge scl_in) begin
        if (state == ST_ADDR_ACK && addr_match) begin
            sda_drive_low <= 1'b1;
        end else if (state == ST_DATA && in_data_ack) begin
            sda_drive_low <= 1'b1;
        end else begin
            sda_drive_low <= 1'b0;
        end
    end

endmodule
