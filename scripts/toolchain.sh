# Sourced from the repository root by the development and packaging scripts.
export CARGO_HOME="${JELLI_CARGO_HOME:-${PERSONAL_CARGO_HOME:-${CARGO_HOME:-$HOME/.cargo}}}"
export RUSTUP_HOME="${JELLI_RUSTUP_HOME:-${PERSONAL_RUSTUP_HOME:-${RUSTUP_HOME:-$HOME/.rustup}}}"
export PATH="$CARGO_HOME/bin:$PATH"
export RUSTUP_TOOLCHAIN="${RUSTUP_TOOLCHAIN:-stable}"
export MACOSX_DEPLOYMENT_TARGET=14.0
cli="${NSH_BIN:-$PWD/toolchain/nsh/target/debug/nsh}"
