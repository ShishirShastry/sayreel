fn main() {
    println!("cargo:rerun-if-changed=../out/page/page.js");
    tauri_build::build()
}
