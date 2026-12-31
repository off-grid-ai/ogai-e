//! Gives the Windows program the name, company and version that Windows shows for it.
use std::{env, fs, path::Path, process::Command};

fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    if env::var("CARGO_CFG_WINDOWS").is_err() {
        return;
    }
    let version = env::var("CARGO_PKG_VERSION").unwrap();
    let numbers = version.replace('.', ",");
    let out = env::var("OUT_DIR").unwrap();
    let (script, object) = (Path::new(&out).join("version.rc"), Path::new(&out).join("version.o"));
    let details = format!(
        r#"#include <winver.h>
1 VERSIONINFO
FILEVERSION {numbers},0
PRODUCTVERSION {numbers},0
FILEOS VOS_NT_WINDOWS32
FILETYPE VFT_APP
BEGIN
  BLOCK "StringFileInfo"
  BEGIN
    BLOCK "040904B0"
    BEGIN
      VALUE "CompanyName", "Off Grid AI"
      VALUE "FileDescription", "Tells the people in a recording apart"
      VALUE "FileVersion", "{version}"
      VALUE "InternalName", "speaker-diarize"
      VALUE "OriginalFilename", "speaker-diarize.exe"
      VALUE "ProductName", "OGAI-E"
      VALUE "ProductVersion", "{version}"
    END
  END
  BLOCK "VarFileInfo"
  BEGIN
    VALUE "Translation", 0x409, 1200
  END
END
"#
    );
    fs::write(&script, details).unwrap();
    // llvm-mingw's, on the PATH as its linker is.
    let windres = format!("{}-w64-mingw32-windres", env::var("CARGO_CFG_TARGET_ARCH").unwrap());
    let made = Command::new(&windres).arg(&script).arg(&object).status();
    assert!(made.is_ok_and(|status| status.success()), "{windres} could not add the version details");
    println!("cargo:rustc-link-arg-bins={}", object.display());
}
