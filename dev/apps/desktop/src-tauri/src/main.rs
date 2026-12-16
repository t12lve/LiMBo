// Prevents console window on Windows (in both debug and release builds)
#![windows_subsystem = "windows"]

#[cfg(windows)]
extern "system" {
    fn FreeConsole() -> i32;
}

fn main() {
    #[cfg(windows)]
    unsafe {
        FreeConsole();
    }

    limbo_desktop_lib::run()
}
