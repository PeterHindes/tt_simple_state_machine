use crate::model::ConditionSource;
use std::collections::HashMap;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum GuardExpr {
    Wildcard,
    Bool(bool),
    Number(u16),
    CondByte,
    FlagC,
    Ident(String),
    Bit(u8),
    Not(Box<GuardExpr>),
    BinOp {
        op: BinOp,
        left: Box<GuardExpr>,
        right: Box<GuardExpr>,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BinOp {
    Or,
    And,
    BitOr,
    BitXor,
    BitAnd,
    Eq,
    Ne,
    Lt,
    Le,
    Gt,
    Ge,
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum Token {
    Ident(String),
    Number(u16),
    LParen,
    RParen,
    Bang,
    AndAnd,
    OrOr,
    Amp,
    Pipe,
    Caret,
    EqEq,
    BangEq,
    Lt,
    Le,
    Gt,
    Ge,
    Star,
}

fn tokenize(input: &str) -> Result<Vec<Token>, String> {
    let bytes = input.as_bytes();
    let mut i = 0;
    let mut tokens = Vec::new();

    while i < bytes.len() {
        let b = bytes[i];
        if b.is_ascii_whitespace() {
            i += 1;
            continue;
        }
        match b {
            b'(' => {
                tokens.push(Token::LParen);
                i += 1;
            }
            b')' => {
                tokens.push(Token::RParen);
                i += 1;
            }
            b'*' => {
                tokens.push(Token::Star);
                i += 1;
            }
            b'^' => {
                tokens.push(Token::Caret);
                i += 1;
            }
            b'&' => {
                if i + 1 < bytes.len() && bytes[i + 1] == b'&' {
                    tokens.push(Token::AndAnd);
                    i += 2;
                } else {
                    tokens.push(Token::Amp);
                    i += 1;
                }
            }
            b'|' => {
                if i + 1 < bytes.len() && bytes[i + 1] == b'|' {
                    tokens.push(Token::OrOr);
                    i += 2;
                } else {
                    tokens.push(Token::Pipe);
                    i += 1;
                }
            }
            b'!' => {
                if i + 1 < bytes.len() && bytes[i + 1] == b'=' {
                    tokens.push(Token::BangEq);
                    i += 2;
                } else {
                    tokens.push(Token::Bang);
                    i += 1;
                }
            }
            b'=' => {
                if i + 1 < bytes.len() && bytes[i + 1] == b'=' {
                    tokens.push(Token::EqEq);
                    i += 2;
                } else {
                    return Err("Use '==' for equality comparison in guard expressions".into());
                }
            }
            b'<' => {
                if i + 1 < bytes.len() && bytes[i + 1] == b'=' {
                    tokens.push(Token::Le);
                    i += 2;
                } else {
                    tokens.push(Token::Lt);
                    i += 1;
                }
            }
            b'>' => {
                if i + 1 < bytes.len() && bytes[i + 1] == b'=' {
                    tokens.push(Token::Ge);
                    i += 2;
                } else {
                    tokens.push(Token::Gt);
                    i += 1;
                }
            }
            b'0'..=b'9' => {
                let start = i;
                while i < bytes.len()
                    && (bytes[i].is_ascii_alphanumeric() || bytes[i] == b'_')
                {
                    i += 1;
                }
                let raw = &input[start..i].replace('_', "");
                let val = if let Some(hex) = raw.strip_prefix("0x").or_else(|| raw.strip_prefix("0X")) {
                    u16::from_str_radix(hex, 16)
                } else if let Some(bin) = raw.strip_prefix("0b").or_else(|| raw.strip_prefix("0B")) {
                    u16::from_str_radix(bin, 2)
                } else {
                    raw.parse::<u16>()
                }
                .map_err(|_| format!("Invalid numeric literal '{raw}'"))?;
                tokens.push(Token::Number(val));
            }
            b'a'..=b'z' | b'A'..=b'Z' | b'_' => {
                let start = i;
                while i < bytes.len()
                    && (bytes[i].is_ascii_alphanumeric() || bytes[i] == b'_')
                {
                    i += 1;
                }
                let ident = &input[start..i];
                match ident.to_ascii_lowercase().as_str() {
                    "and" => tokens.push(Token::AndAnd),
                    "or" => tokens.push(Token::OrOr),
                    "not" => tokens.push(Token::Bang),
                    _ => tokens.push(Token::Ident(ident.to_string())),
                }
            }
            other => {
                return Err(format!("Unexpected character '{}' in guard expression", other as char));
            }
        }
    }
    Ok(tokens)
}

struct Parser {
    tokens: Vec<Token>,
    pos: usize,
}

impl Parser {
    fn peek(&self) -> Option<&Token> {
        self.tokens.get(self.pos)
    }

    fn next(&mut self) -> Option<Token> {
        let tok = self.tokens.get(self.pos).cloned();
        if tok.is_some() {
            self.pos += 1;
        }
        tok
    }

    fn parse_or(&mut self) -> Result<GuardExpr, String> {
        let mut left = self.parse_and()?;
        while matches!(self.peek(), Some(Token::OrOr)) {
            self.next();
            let right = self.parse_and()?;
            left = GuardExpr::BinOp {
                op: BinOp::Or,
                left: Box::new(left),
                right: Box::new(right),
            };
        }
        Ok(left)
    }

    fn parse_and(&mut self) -> Result<GuardExpr, String> {
        let mut left = self.parse_bitor()?;
        while matches!(self.peek(), Some(Token::AndAnd)) {
            self.next();
            let right = self.parse_bitor()?;
            left = GuardExpr::BinOp {
                op: BinOp::And,
                left: Box::new(left),
                right: Box::new(right),
            };
        }
        Ok(left)
    }

    fn parse_bitor(&mut self) -> Result<GuardExpr, String> {
        let mut left = self.parse_bitxor()?;
        while matches!(self.peek(), Some(Token::Pipe)) {
            self.next();
            let right = self.parse_bitxor()?;
            left = GuardExpr::BinOp {
                op: BinOp::BitOr,
                left: Box::new(left),
                right: Box::new(right),
            };
        }
        Ok(left)
    }

    fn parse_bitxor(&mut self) -> Result<GuardExpr, String> {
        let mut left = self.parse_bitand()?;
        while matches!(self.peek(), Some(Token::Caret)) {
            self.next();
            let right = self.parse_bitand()?;
            left = GuardExpr::BinOp {
                op: BinOp::BitXor,
                left: Box::new(left),
                right: Box::new(right),
            };
        }
        Ok(left)
    }

    fn parse_bitand(&mut self) -> Result<GuardExpr, String> {
        let mut left = self.parse_cmp()?;
        while matches!(self.peek(), Some(Token::Amp)) {
            self.next();
            let right = self.parse_cmp()?;
            left = GuardExpr::BinOp {
                op: BinOp::BitAnd,
                left: Box::new(left),
                right: Box::new(right),
            };
        }
        Ok(left)
    }

    fn parse_cmp(&mut self) -> Result<GuardExpr, String> {
        let mut left = self.parse_unary()?;
        loop {
            let op = match self.peek() {
                Some(Token::EqEq) => BinOp::Eq,
                Some(Token::BangEq) => BinOp::Ne,
                Some(Token::Lt) => BinOp::Lt,
                Some(Token::Le) => BinOp::Le,
                Some(Token::Gt) => BinOp::Gt,
                Some(Token::Ge) => BinOp::Ge,
                _ => break,
            };
            self.next();
            let right = self.parse_unary()?;
            left = GuardExpr::BinOp {
                op,
                left: Box::new(left),
                right: Box::new(right),
            };
        }
        Ok(left)
    }

    fn parse_unary(&mut self) -> Result<GuardExpr, String> {
        if matches!(self.peek(), Some(Token::Bang)) {
            self.next();
            let inner = self.parse_unary()?;
            return Ok(GuardExpr::Not(Box::new(inner)));
        }
        self.parse_primary()
    }

    fn parse_primary(&mut self) -> Result<GuardExpr, String> {
        match self.next() {
            Some(Token::LParen) => {
                let expr = self.parse_or()?;
                if !matches!(self.next(), Some(Token::RParen)) {
                    return Err("Expected closing ')' in guard expression".into());
                }
                Ok(expr)
            }
            Some(Token::Number(n)) => Ok(GuardExpr::Number(n)),
            Some(Token::Star) => Ok(GuardExpr::Wildcard),
            Some(Token::Ident(id)) => match id.to_ascii_lowercase().as_str() {
                "true" => Ok(GuardExpr::Bool(true)),
                "false" => Ok(GuardExpr::Bool(false)),
                "default" | "otherwise" | "always" => Ok(GuardExpr::Wildcard),
                "cond" | "cond_byte" => Ok(GuardExpr::CondByte),
                "carry" | "flag_c" => Ok(GuardExpr::FlagC),
                "bit" => {
                    if !matches!(self.next(), Some(Token::LParen)) {
                        return Err("Expected '(' after bit".into());
                    }
                    let idx = match self.next() {
                        Some(Token::Number(n)) if n <= 7 => n as u8,
                        _ => return Err("bit(n) requires an integer index 0..7".into()),
                    };
                    if !matches!(self.next(), Some(Token::RParen)) {
                        return Err("Expected ')' after bit(n)".into());
                    }
                    Ok(GuardExpr::Bit(idx))
                }
                _ => Ok(GuardExpr::Ident(id)),
            },
            Some(other) => Err(format!("Unexpected token {other:?} in guard expression")),
            None => Err("Unexpected end of guard expression".into()),
        }
    }
}

pub fn parse_guard(expr: &str) -> Result<GuardExpr, String> {
    let trimmed = expr.trim();
    if trimmed.is_empty() || trimmed == "*" {
        return Ok(GuardExpr::Wildcard);
    }
    let tokens = tokenize(trimmed)?;
    if tokens.is_empty() {
        return Ok(GuardExpr::Wildcard);
    }
    let mut parser = Parser { tokens, pos: 0 };
    let ast = parser.parse_or()?;
    if parser.pos < parser.tokens.len() {
        return Err(format!(
            "Unexpected trailing token {:?} in guard '{}'",
            parser.tokens[parser.pos], expr
        ));
    }
    Ok(ast)
}

fn eval_value(
    ast: &GuardExpr,
    cond: u8,
    pin_bits: &HashMap<String, u8>,
    cond_src: ConditionSource,
) -> Result<u16, String> {
    match ast {
        GuardExpr::Wildcard => Ok(1),
        GuardExpr::Bool(b) => Ok(if *b { 1 } else { 0 }),
        GuardExpr::Number(n) => Ok(*n),
        GuardExpr::CondByte => Ok(cond as u16),
        GuardExpr::FlagC => Ok((cond & 1) as u16),
        GuardExpr::Bit(b) => Ok(((cond >> b) & 1) as u16),
        GuardExpr::Ident(name) => {
            if let Some(bit_idx) = pin_bits.get(name) {
                match cond_src {
                    ConditionSource::World => Ok(((cond >> bit_idx) & 1) as u16),
                    ConditionSource::WorldBit => Ok((cond & 1) as u16),
                    _ => Ok(((cond >> bit_idx) & 1) as u16),
                }
            } else if let Some(idx_str) = name.strip_prefix("uio") {
                if let Ok(bit_idx) = idx_str.parse::<u8>() {
                    if bit_idx < 8 {
                        return Ok(((cond >> bit_idx) & 1) as u16);
                    }
                }
                Err(format!("Unknown signal '{name}' in guard expression"))
            } else {
                Err(format!("Unknown signal '{name}' in guard expression"))
            }
        }
        GuardExpr::Not(inner) => {
            let v = eval_value(inner, cond, pin_bits, cond_src)?;
            Ok(if v == 0 { 1 } else { 0 })
        }
        GuardExpr::BinOp { op, left, right } => {
            if *op == BinOp::And {
                let l = eval_value(left, cond, pin_bits, cond_src)?;
                if l == 0 {
                    return Ok(0);
                }
                let r = eval_value(right, cond, pin_bits, cond_src)?;
                return Ok(if r != 0 { 1 } else { 0 });
            }
            if *op == BinOp::Or {
                let l = eval_value(left, cond, pin_bits, cond_src)?;
                if l != 0 {
                    return Ok(1);
                }
                let r = eval_value(right, cond, pin_bits, cond_src)?;
                return Ok(if r != 0 { 1 } else { 0 });
            }

            let l = eval_value(left, cond, pin_bits, cond_src)?;
            let r = eval_value(right, cond, pin_bits, cond_src)?;
            let out = match op {
                BinOp::BitOr => l | r,
                BinOp::BitXor => l ^ r,
                BinOp::BitAnd => l & r,
                BinOp::Eq => u16::from(l == r),
                BinOp::Ne => u16::from(l != r),
                BinOp::Lt => u16::from(l < r),
                BinOp::Le => u16::from(l <= r),
                BinOp::Gt => u16::from(l > r),
                BinOp::Ge => u16::from(l >= r),
                BinOp::And | BinOp::Or => unreachable!(),
            };
            Ok(out)
        }
    }
}

pub fn eval_guard(
    ast: &GuardExpr,
    cond: u8,
    pin_bits: &HashMap<String, u8>,
    cond_src: ConditionSource,
) -> Result<bool, String> {
    Ok(eval_value(ast, cond, pin_bits, cond_src)? != 0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn guard_eval_turnstile() {
        let mut pins = HashMap::new();
        pins.insert("Coin".to_string(), 0);
        pins.insert("Push".to_string(), 1);

        let coin = parse_guard("Coin == 1").unwrap();
        let push_only = parse_guard("Push == 1 && Coin == 0").unwrap();
        let cmp = parse_guard("cond >= 128 || bit(2) == 1").unwrap();

        assert!(eval_guard(&coin, 0b01, &pins, ConditionSource::World).unwrap());
        assert!(!eval_guard(&coin, 0b10, &pins, ConditionSource::World).unwrap());
        assert!(eval_guard(&push_only, 0b10, &pins, ConditionSource::World).unwrap());
        assert!(!eval_guard(&push_only, 0b11, &pins, ConditionSource::World).unwrap());
        assert!(eval_guard(&cmp, 0x80, &pins, ConditionSource::RBank).unwrap());
        assert!(eval_guard(&cmp, 0x04, &pins, ConditionSource::World).unwrap());
        assert!(!eval_guard(&cmp, 0x01, &pins, ConditionSource::World).unwrap());
    }
}
