fn main() {
  // tauri-build embeds the bundle icons at compile time (the Windows .ico / macOS
  // .icns end up in the linked resource.lib) but never watches them, so changing an
  // icon does not rerun this build script and stale binaries keep the old icon.
  // Watch every icon listed in tauri.conf.json bundle.icon explicitly.
  for icon in [
    "icons/32x32.png",
    "icons/128x128.png",
    "icons/128x128@2x.png",
    "icons/icon.icns",
    "icons/icon.ico",
  ] {
    println!("cargo:rerun-if-changed={icon}");
  }
  tauri_build::build()
}
