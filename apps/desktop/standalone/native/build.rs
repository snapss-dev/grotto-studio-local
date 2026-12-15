fn main() {
    #[cfg(windows)]
    winresource::WindowsResource::new()
        .set_icon("../../../web/public/favicon.ico")
        .set("ProductName", "Grotto Studio Local")
        .set("FileDescription", "Grotto Studio Local")
        .compile()
        .expect("embed the Studio icon and version");
}
