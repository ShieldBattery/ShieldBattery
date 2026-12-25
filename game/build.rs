//! A build script that
//! 1) Compiles d3d11 shaders for SC:R
//! 2) Gathers version information from package.json

use std::fs;
use std::path::Path;

use anyhow::{Context, Error};

use compile_shaders::{ShaderModel, ShaderType};

/// A pixel shader replacement to compile: output name, source file, defines, and the shader model
/// of its SM4 entry (see `shader_replaces.rs`).
struct Source {
    name: &'static str,
    file: &'static str,
    defines: &'static [(&'static str, &'static str)],
    sm4_model: ShaderModel,
}

static SOURCES: &[Source] = &[
    Source {
        name: "mask",
        file: "mask.hlsl",
        defines: &[],
        sm4_model: ShaderModel::Sm4,
    },
    Source {
        name: "texture",
        file: "texture.hlsl",
        defines: &[],
        sm4_model: ShaderModel::Sm4Level9,
    },
    Source {
        name: "vertex_colored",
        file: "vertex_colored.hlsl",
        defines: &[],
        sm4_model: ShaderModel::Sm4Level9,
    },
];

fn main() {
    configure_companion();
    let out_path = std::env::var("OUT_DIR").unwrap();
    let out_path = Path::new(&out_path);
    assert!(out_path.exists());
    let shader_dir = Path::new("src/bw_scr/shaders");
    for source in SOURCES {
        let out_name = source.name;
        let defines = source.defines;
        let source_path = shader_dir.join(source.file);
        println!("cargo:rerun-if-changed={}", source_path.to_str().unwrap());
        let bin_path = out_path.join(format!("{out_name}.sm5.bin"));
        let asm_path = out_path.join(format!("{out_name}.sm5.asm"));
        compile_prism_shader(
            &source_path,
            &bin_path,
            &asm_path,
            defines,
            shader_dir,
            ShaderType::Pixel,
            ShaderModel::Sm5,
        )
        .unwrap_or_else(|e| panic!("Failed to compile {out_name}: {e:?}"));

        let bin_path = out_path.join(format!("{out_name}.sm4.bin"));
        let asm_path = out_path.join(format!("{out_name}.sm4.asm"));
        compile_prism_shader(
            &source_path,
            &bin_path,
            &asm_path,
            defines,
            shader_dir,
            ShaderType::Pixel,
            source.sm4_model,
        )
        .unwrap_or_else(|e| panic!("Failed to compile {out_name}: {e:?}"));
    }
    println!(
        "cargo:rustc-env=SHIELDBATTERY_VERSION={}",
        package_json_version("../package.json")
    );
}

fn configure_companion() {
    println!("cargo:rustc-check-cfg=cfg(sb_companion)");
    println!("cargo:rerun-if-env-changed=SB_GAME_COMPANION");

    let directory = match std::env::var("SB_GAME_COMPANION") {
        Ok(value) if value.is_empty() => return,
        Ok(value) => value,
        Err(std::env::VarError::NotPresent) => return,
        Err(std::env::VarError::NotUnicode(_)) => panic!("Invalid companion configuration"),
    };
    // Read when the script runs, since a shared build cache can supply a script that was compiled in
    // another checkout.
    let manifest_dir = std::env::var("CARGO_MANIFEST_DIR").unwrap();
    let root = Path::new(&manifest_dir).parent().unwrap();
    let entry = root.join(directory).join("lib.rs");
    assert!(entry.is_file(), "Invalid companion configuration");
    let entry = entry
        .canonicalize()
        .expect("Invalid companion configuration");
    println!("cargo:rustc-cfg=sb_companion");
    println!(
        "cargo:rustc-env=SB_GAME_COMPANION_ENTRY={}",
        entry.display()
    );
}

fn package_json_version(path: &str) -> String {
    println!("cargo:rerun-if-changed={path}");
    let mut file = fs::File::open(path).unwrap();
    let json: serde_json::Value = serde_json::from_reader(&mut file).unwrap();
    json.as_object()
        .expect("package.json root not object")
        .get("version")
        .expect("package.json version not found")
        .as_str()
        .expect("package.json version not string")
        .into()
}

fn compile_prism_shader(
    source_path: &Path,
    out_path: &Path,
    disasm_path: &Path,
    defines: &[(&str, &str)],
    include_root: &Path,
    shader_type: ShaderType,
    model: ShaderModel,
) -> Result<(), Error> {
    let text_bytes = fs::read(source_path)
        .with_context(|| format!("Failed to read {}", source_path.display()))?;
    let result = compile_shaders::compile(&text_bytes, defines, include_root, shader_type, model)?;
    for path in result.include_files {
        println!("cargo:rerun-if-changed={path}");
    }
    let shader_bytes = result.shader;
    let wrapped = compile_shaders::wrap_prism_shader(&shader_bytes)?;
    fs::write(out_path, wrapped)
        .with_context(|| format!("Failed to write {}", out_path.display()))?;
    disasm_shader(&shader_bytes, disasm_path).context("Failed to disassemble the result")?;
    Ok(())
}

/// Output disassembly if needed for debugging.
/// Not necessary for actually building.
fn disasm_shader(shader_bytes: &[u8], out_path: &Path) -> Result<(), Error> {
    let disasm = compile_shaders::disassemble(shader_bytes)?;
    fs::write(out_path, disasm)
        .with_context(|| format!("Failed to write {}", out_path.display()))?;
    Ok(())
}
