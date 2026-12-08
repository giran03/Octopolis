//! The shell's own property list for a file, as Explorer's Details tab shows it:
//! group headings ("Description", "Origin", "Image", "File"…) and the filled-in
//! properties under each, formatted the way Windows formats them. A few common
//! descriptive properties (title, tags, rating…) can be written back.

use std::path::Path;

use crate::error::{Error, Result};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DetailRow {
    /// The property's canonical name, such as `System.Title`.
    pub key: String,
    /// Its name as Explorer shows it.
    pub name: String,
    /// Its value formatted as Explorer shows it.
    pub value: String,
    /// The value as text that can be edited and written back (only for `editable` rows).
    pub raw: String,
    pub editable: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DetailGroup {
    pub title: String,
    pub rows: Vec<DetailRow>,
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Details {
    pub groups: Vec<DetailGroup>,
    /// True when only the quick properties were read, because opening the file
    /// would download it (cloud files) or could take long (network shares).
    pub quick_only: bool,
}

/// Properties that can be edited, when the file type's property handler stores them.
pub const WRITABLE: &[&str] = &[
    "System.Title",
    "System.Subject",
    "System.Keywords",
    "System.Comment",
    "System.Author",
    "System.Rating",
    "System.Copyright",
    "System.Category",
    "System.Music.Artist",
    "System.Music.AlbumTitle",
    "System.Music.Genre",
    "System.Media.Year",
];

/// Groups that have at least one value, in Explorer's order.
pub fn details(path: &Path) -> Result<Details> {
    imp::details(path)
}

/// Writes `(canonical name, value)` pairs; an empty value clears the property.
/// Values for multi-value properties (tags, authors) are separated by semicolons.
pub fn set_details(path: &Path, values: &[(String, String)]) -> Result<()> {
    if let Some((k, _)) = values.iter().find(|(k, _)| !WRITABLE.contains(&k.as_str())) {
        return Err(Error::InvalidName(format!("{k} can't be edited")));
    }
    imp::set_details(path, values)
}

/// Drops the bidi marks Windows puts around formatted dates.
fn clean(s: &str) -> String {
    s.chars().filter(|c| !matches!(c, '\u{200e}' | '\u{200f}' | '\u{202a}'..='\u{202e}')).collect::<String>().trim().to_string()
}

/// Appends a row, starting a group first when the property is a heading.
fn push(groups: &mut Vec<DetailGroup>, heading: Option<String>, row: Option<DetailRow>) {
    if let Some(title) = heading {
        groups.push(DetailGroup { title, rows: Vec::new() });
    }
    if let Some(row) = row {
        if groups.is_empty() {
            groups.push(DetailGroup { title: String::new(), rows: Vec::new() });
        }
        groups.last_mut().expect("a group").rows.push(row);
    }
}

/// Files whose contents would have to be downloaded or fetched slowly to read their properties.
fn is_slow(path: &Path, attributes: u32) -> bool {
    const OFFLINE: u32 = 0x1000;
    const RECALL_ON_OPEN: u32 = 0x4_0000;
    const RECALL_ON_DATA_ACCESS: u32 = 0x40_0000;
    let s = path.to_string_lossy();
    let network = s.starts_with(r"\\") && !s.starts_with(r"\\?\") && !s.starts_with(r"\\.\");
    network || attributes & (OFFLINE | RECALL_ON_OPEN | RECALL_ON_DATA_ACCESS) != 0
}

#[cfg(windows)]
mod imp {
    use super::*;
    use crate::thumbs::StaApartment;
    use std::os::windows::fs::MetadataExt;
    use windows::Win32::Foundation::PROPERTYKEY;
    use windows::Win32::System::Com::CoTaskMemFree;
    use windows::Win32::System::Com::StructuredStorage::{InitPropVariantFromStringAsVector, PROPVARIANT, PVCHF_DEFAULT, PropVariantChangeType, PropVariantClear, PropVariantToStringAlloc};
    use windows::Win32::System::Variant::{VARENUM, VT_EMPTY, VT_LPWSTR};
    use windows::Win32::UI::Shell::PropertiesSystem::{
        GPS_DEFAULT, GPS_FASTPROPERTIESONLY, GPS_READWRITE, IPropertyDescription, IPropertyDescriptionList, IPropertyStore, PDFF_DEFAULT, PDTF_MULTIPLEVALUES, PSGetPropertyDescription,
        PSGetPropertyKeyFromName,
    };
    use windows::Win32::UI::Shell::{IShellItem2, SHCreateItemFromParsingName, SHStrDupW};
    use windows::core::{GUID, Interface, PCWSTR, PWSTR};

    /// PKEY_PropList_FullDetails: the list behind Explorer's Details tab.
    const FULL_DETAILS: PROPERTYKEY = PROPERTYKEY { fmtid: GUID::from_u128(0xc9944a21_a406_48fe_8225_aec7e24c211b), pid: 2 };

    fn take(p: PWSTR) -> String {
        if p.is_null() {
            return String::new();
        }
        // SAFETY: a CoTaskMem string returned by the shell; freed right after reading.
        let s = unsafe { p.to_string() }.unwrap_or_default();
        unsafe { CoTaskMemFree(Some(p.0 as _)) };
        s
    }

    fn wide(path: &Path) -> Vec<u16> {
        use std::os::windows::ffi::OsStrExt;
        path.as_os_str().encode_wide().chain(Some(0)).collect()
    }

    fn fail(path: &Path) -> impl Fn(windows::core::Error) -> Error + '_ {
        move |e| Error::Io { path: path.to_path_buf(), source: std::io::Error::other(e.message()) }
    }

    /// A PROPVARIANT that frees what it holds when dropped.
    struct Value(PROPVARIANT);
    impl Drop for Value {
        fn drop(&mut self) {
            // SAFETY: frees whatever the shell or we put in it.
            let _ = unsafe { PropVariantClear(&mut self.0) };
        }
    }
    impl Value {
        fn is_empty(&self) -> bool {
            // SAFETY: reading the tag of an initialised PROPVARIANT.
            unsafe { self.0.Anonymous.Anonymous.vt == VT_EMPTY }
        }
    }

    pub fn details(path: &Path) -> Result<Details> {
        let _com = StaApartment::enter();
        let attributes = std::fs::metadata(path).map(|m| m.file_attributes()).unwrap_or(0);
        let quick_only = is_slow(path, attributes);
        let w = wide(path);
        // SAFETY: plain shell calls on a NUL-terminated path; COM is initialised above.
        let item: IShellItem2 = unsafe { SHCreateItemFromParsingName(PCWSTR(w.as_ptr()), None) }.map_err(fail(path))?;
        let store: IPropertyStore = unsafe { item.GetPropertyStore(if quick_only { GPS_FASTPROPERTIESONLY } else { GPS_DEFAULT }) }.map_err(fail(path))?;
        let list: IPropertyDescriptionList = unsafe { item.GetPropertyDescriptionList(&FULL_DETAILS) }.map_err(fail(path))?;
        let is_dir = attributes & 0x10 != 0;
        let mut groups = Vec::new();
        for i in 0..unsafe { list.GetCount() }.map_err(fail(path))? {
            let Ok(desc) = (unsafe { list.GetAt::<IPropertyDescription>(i) }) else { continue };
            let name = clean(&take(unsafe { desc.GetDisplayName() }.unwrap_or(PWSTR::null())));
            let key_name = take(unsafe { desc.GetCanonicalName() }.unwrap_or(PWSTR::null()));
            if key_name.starts_with("System.PropGroup.") {
                push(&mut groups, Some(name), None);
                continue;
            }
            let mut key = PROPERTYKEY::default();
            if unsafe { desc.GetPropertyKey(&mut key) }.is_err() || name.is_empty() {
                continue;
            }
            let Ok(value) = (unsafe { store.GetValue(&key) }).map(Value) else { continue };
            let editable = !is_dir && !quick_only && WRITABLE.contains(&key_name.as_str());
            let text = if value.is_empty() { String::new() } else { clean(&take(unsafe { desc.FormatForDisplay(&value.0, PDFF_DEFAULT) }.unwrap_or(PWSTR::null()))) };
            // Editable properties are listed even when empty, so they can be filled in.
            if text.is_empty() && !editable {
                continue;
            }
            let raw = if editable && !value.is_empty() { take(unsafe { PropVariantToStringAlloc(&value.0) }.unwrap_or(PWSTR::null())) } else { String::new() };
            push(&mut groups, None, Some(DetailRow { key: key_name, name, value: text, raw, editable }));
        }
        groups.retain(|g| !g.rows.is_empty());
        Ok(Details { groups, quick_only })
    }

    /// A text PROPVARIANT, converted to the property's own type (a number for a rating, a list for tags).
    fn value_for(key: &PROPERTYKEY, text: &str) -> windows::core::Result<Value> {
        if text.trim().is_empty() {
            return Ok(Value(PROPVARIANT::default()));
        }
        let desc: IPropertyDescription = unsafe {
            let mut raw = std::ptr::null_mut();
            PSGetPropertyDescription(key, &IPropertyDescription::IID, &mut raw)?;
            // SAFETY: on success `raw` is an owned IPropertyDescription.
            IPropertyDescription::from_raw(raw)
        };
        let multi = unsafe { desc.GetTypeFlags(PDTF_MULTIPLEVALUES) }.map(|f| f.0 != 0).unwrap_or(false);
        let w: Vec<u16> = text.encode_utf16().chain(Some(0)).collect();
        if multi {
            return Ok(Value(unsafe { InitPropVariantFromStringAsVector(PCWSTR(w.as_ptr())) }?));
        }
        let mut src = Value(PROPVARIANT::default());
        // SAFETY: a VT_LPWSTR owning a CoTaskMem copy of the text; freed by Value's drop.
        unsafe {
            let copy = SHStrDupW(PCWSTR(w.as_ptr()))?;
            let inner = &mut src.0.Anonymous.Anonymous;
            inner.vt = VT_LPWSTR;
            inner.Anonymous.pwszVal = copy;
        }
        let vt = VARENUM(unsafe { desc.GetPropertyType() }?);
        if vt == VT_LPWSTR {
            return Ok(src);
        }
        let mut out = Value(PROPVARIANT::default());
        unsafe { PropVariantChangeType(&mut out.0, &src.0, PVCHF_DEFAULT, vt) }?;
        Ok(out)
    }

    pub fn set_details(path: &Path, values: &[(String, String)]) -> Result<()> {
        let _com = StaApartment::enter();
        let w = wide(path);
        let item: IShellItem2 = unsafe { SHCreateItemFromParsingName(PCWSTR(w.as_ptr()), None) }.map_err(fail(path))?;
        let store: IPropertyStore = unsafe { item.GetPropertyStore(GPS_READWRITE) }.map_err(fail(path))?;
        for (name, text) in values {
            let n: Vec<u16> = name.encode_utf16().chain(Some(0)).collect();
            let mut key = PROPERTYKEY::default();
            unsafe { PSGetPropertyKeyFromName(PCWSTR(n.as_ptr()), &mut key) }.map_err(fail(path))?;
            let value = value_for(&key, text).map_err(fail(path))?;
            unsafe { store.SetValue(&key, &value.0) }.map_err(fail(path))?;
        }
        unsafe { store.Commit() }.map_err(fail(path))
    }
}

#[cfg(not(windows))]
mod imp {
    use super::*;
    pub fn details(_path: &Path) -> Result<Details> {
        Ok(Details::default())
    }
    pub fn set_details(_path: &Path, _values: &[(String, String)]) -> Result<()> {
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(name: &str, value: &str) -> DetailRow {
        DetailRow { key: String::new(), name: name.into(), value: value.into(), raw: String::new(), editable: false }
    }

    #[test]
    fn clean_drops_bidi_marks() {
        assert_eq!(clean("\u{200e}12/10/2026 \u{200f}\u{200e}5:28 am "), "12/10/2026 5:28 am");
    }

    #[test]
    fn rows_join_the_latest_heading() {
        let mut g = Vec::new();
        push(&mut g, None, Some(row("Name", "a")));
        push(&mut g, Some("File".into()), None);
        push(&mut g, None, Some(row("Size", "1 KB")));
        assert_eq!(g.len(), 2);
        assert_eq!(g[0].title, "");
        assert_eq!(g[1].rows, vec![row("Size", "1 KB")]);
    }

    #[test]
    fn cloud_and_network_files_are_read_quickly() {
        assert!(is_slow(Path::new(r"C:\a.txt"), 0x40_0000));
        assert!(is_slow(Path::new(r"\\server\share\a.txt"), 0));
        assert!(!is_slow(Path::new(r"\\?\C:\a.txt"), 0));
        assert!(!is_slow(Path::new(r"C:\a.txt"), 0x20));
    }

    #[test]
    fn only_known_properties_can_be_written() {
        assert!(set_details(Path::new("x"), &[("System.ItemNameDisplay".into(), "x".into())]).is_err());
    }

    #[cfg(windows)]
    #[test]
    fn reads_a_real_file() {
        let dir = tempfile::tempdir().unwrap();
        let f = dir.path().join("a.txt");
        std::fs::write(&f, "hello").unwrap();
        let d = details(&f).unwrap();
        assert!(!d.quick_only);
        assert!(d.groups.iter().flat_map(|g| &g.rows).any(|r| r.value == "a.txt"), "{d:?}");
    }

    #[cfg(windows)]
    #[test]
    fn writes_and_reads_back_a_title() {
        // Office and media handlers store titles; a .txt has none, so use a picture.
        let dir = tempfile::tempdir().unwrap();
        let f = dir.path().join("a.jpg");
        let img = image::RgbImage::new(4, 4);
        img.save(&f).unwrap();
        set_details(&f, &[("System.Title".into(), "Hello there".into()), ("System.Keywords".into(), "one; two".into())]).unwrap();
        let d = details(&f).unwrap();
        let rows: Vec<_> = d.groups.iter().flat_map(|g| &g.rows).collect();
        assert!(rows.iter().any(|r| r.key == "System.Title" && r.raw == "Hello there" && r.editable), "{rows:?}");
        assert!(rows.iter().any(|r| r.key == "System.Keywords" && r.raw.contains("one") && r.raw.contains("two")), "{rows:?}");
    }
}

