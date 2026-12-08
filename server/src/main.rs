// Copyright (C) 2026 Jean Collonvillé
// SPDX-License-Identifier: AGPL-3.0-only

//! Binary of the Tailsa server (tailsa-server).

use std::process::ExitCode;

#[tokio::main]
async fn main() -> ExitCode {
    match tailsa_server::cli::run().await {
        Ok(()) => ExitCode::SUCCESS,
        Err(err) => {
            eprintln!("error: {err}");
            ExitCode::FAILURE
        }
    }
}
