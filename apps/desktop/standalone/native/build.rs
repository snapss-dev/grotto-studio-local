fn main() {
    println!("cargo:rerun-if-changed=icons/studio.ico");
    #[cfg(windows)]
    if std::env::var_os("CARGO_CFG_WINDOWS").is_some() {
        windows_details();
    }
}

#[cfg(windows)]
fn windows_details() {
    winresource::WindowsResource::new()
        .set_icon("icons/studio.ico")
        .set("ProductName", "Grotto Studio Local")
        .set("FileDescription", "Grotto Studio Local")
        .set("CompanyName", "The Grotto")
        .set("LegalCopyright", "MIT License")
        // Message boxes and dialogs in the look of this Windows, and paths of any length.
        .set_manifest(
            r#"<assembly xmlns="urn:schemas-microsoft-com:asm.v1" manifestVersion="1.0">
  <dependency>
    <dependentAssembly>
      <assemblyIdentity type="win32" name="Microsoft.Windows.Common-Controls" version="6.0.0.0" processorArchitecture="*" publicKeyToken="6595b64144ccf1df" language="*"/>
    </dependentAssembly>
  </dependency>
  <compatibility xmlns="urn:schemas-microsoft-com:compatibility.v1">
    <application>
      <supportedOS Id="{8e0f7a12-bfb3-4fe8-b9a5-48fd50a15a9a}"/>
    </application>
  </compatibility>
  <application xmlns="urn:schemas-microsoft-com:asm.v3">
    <windowsSettings>
      <longPathAware xmlns="http://schemas.microsoft.com/SMI/2016/WindowsSettings">true</longPathAware>
    </windowsSettings>
  </application>
</assembly>"#,
        )
        .compile()
        .expect("embed the Studio icon and version");
}
