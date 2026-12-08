use openjev::http;
use std::env;
use std::io::{self, Read};

fn main() {
    let args: Vec<String> = env::args().collect();
    if let Some(i) = args.iter().position(|a| a == "--serve") {
        let addr = args
            .get(i + 1)
            .cloned()
            .unwrap_or_else(|| "127.0.0.1:8091".to_string());
        http::serve(&addr).expect("bind");
        return;
    }

    let mut buf = String::new();
    io::stdin().read_to_string(&mut buf).expect("stdin");
    if buf.trim().is_empty() {
        eprintln!("Usage:\n  echo '{{...request...}}' | openjev\n  openjev --serve 127.0.0.1:8091");
        std::process::exit(2);
    }
    // ask_json already falls back to the pure-Rust engine internally (see lib.rs) --
    // zero manual native-lib step either way, so a plain error here is a real one
    // (invalid request JSON), not a missing-native-lib problem.
    match openjev::ask_json(&buf) {
        Ok(out) => println!("{out}"),
        Err(e) => {
            eprintln!("error: {e}");
            std::process::exit(1);
        }
    }
}
