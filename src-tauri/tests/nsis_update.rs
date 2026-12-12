#[test]
fn app_update_starts_nsis_in_update_mode() {
    let source = include_str!("../src/commands.rs");
    let starts_nsis_in_update_mode = source.lines().any(|line| {
        line.contains("Start-Process -FilePath $installer -ArgumentList '/UPDATE' -PassThru")
    });

    assert!(
        starts_nsis_in_update_mode,
        "application updates must pass /UPDATE to the NSIS installer"
    );
}
