fn main() {
    // Naming the command here puts it behind the permission system: only a window that is given
    // `allow-native` can call it. See `src/main.rs`.
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(tauri_build::AppManifest::new().commands(&["native"]))).expect("tauri build");
}
