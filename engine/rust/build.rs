use std::path::PathBuf;

fn main() {
    // Only link the native C++ kernel when explicitly opted into (`--features native`),
    // for local benchmarking. The default build links nothing from engine/cpp, so the
    // resulting binary runs on a fresh box with zero manual native-lib steps.
    if std::env::var("CARGO_FEATURE_NATIVE").is_err() {
        return;
    }
    let cpp = PathBuf::from("../cpp").canonicalize().expect("engine/cpp");
    println!("cargo:rustc-link-search=native={}", cpp.display());
    println!("cargo:rustc-link-lib=dylib=openjev");
    println!("cargo:rustc-link-arg=-Wl,-rpath,{}", cpp.display());
    println!("cargo:rerun-if-changed=../cpp/libopenjev.so");
    println!("cargo:rerun-if-changed=../cpp/openjev.cpp");
}
