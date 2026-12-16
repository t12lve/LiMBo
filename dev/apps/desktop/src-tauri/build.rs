fn main() {
    #[cfg(windows)]
    {
        let mut res = winresource::WindowsResource::new();
        res.set_icon("icons/icon.ico");
        if let Err(err) = res.compile() {
            println!("cargo:warning=failed to compile Windows icon resource: {err}");
        }
    }
}
