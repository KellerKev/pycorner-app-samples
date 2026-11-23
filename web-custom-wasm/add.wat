;; The source of add.wasm. Build it with wabt:  wat2wasm add.wat -o add.wasm
;; Any compiler that emits .wasm works the same way (Rust, C via Emscripten, Zig, Go, AssemblyScript).
(module
  (func (export "add") (param i32 i32) (result i32)
    local.get 0
    local.get 1
    i32.add))
