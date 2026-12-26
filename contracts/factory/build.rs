//! The factory tests import the account contract wasm. A fresh tree has that
//! file in contracts/wasm, which is what deploy uses. Copy it to the path the
//! tests read, so `cargo test` works without a separate copy step.
use std::{env, fs, path::PathBuf};

fn main() {
    let manifest = PathBuf::from(env::var("CARGO_MANIFEST_DIR").unwrap());
    let src = manifest.join("../wasm/wd_account.wasm");
    let dst = manifest.join("../target/wasm32v1-none/release/wd_account.wasm");
    println!("cargo:rerun-if-changed={}", src.display());
    // Watch the copy too. If the test wasm is deleted, cargo must run this
    // script again instead of compiling against a missing file.
    println!("cargo:rerun-if-changed={}", dst.display());
    if !src.exists() {
        return;
    }
    if let Some(dir) = dst.parent() {
        fs::create_dir_all(dir).expect("create the wasm directory for factory tests");
    }
    if dst.exists() && fs::read(&dst).ok() == fs::read(&src).ok() {
        return;
    }
    fs::copy(&src, &dst).expect("copy wd_account.wasm for factory tests");
}
