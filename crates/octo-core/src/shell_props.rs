//! The shell's own property list for a file, as Explorer's Details tab shows it:
//! group headings ("Description", "Origin", "Image", "File"…) and the filled-in
//! properties under each, formatted the way Windows formats them.

use std::path::Path;

use crate::error::{Error, Result};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DetailGroup {
    pub title: String,
    /// (property name, display value), in the shell's order.
    pub rows: Vec<(String, String)>,
}

/// Groups that have at least one value, in Explorer's order.
pub fn details(path: &Path) -> Result<Vec<DetailGroup>> {
    imp::details(path)
}

/// Drops the bidi marks Windows puts around formatted dates.
fn clean(s: &str) -> String {
    s.chars().filter(|c| !matches!(c, '\u{200e}' | '\u{200f}' | '\u{202a}'..='\u{202e}')).collect::<String>().trim().to_string()
}

/// Appends a row, starting a group first when the property is a heading.
fn push(groups: &mut Vec<DetailGroup>, heading: Option<String>, row: Option<(String, String)>) {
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

#[cfg(windows)]
mod imp {
    use super::*;
    use crate::thumbs::StaApartment;
    use windows::Win32::Foundation::PROPERTYKEY;
    use windows::Win32::System::Com::CoTaskMemFree;
    use windows::Win32::System::Com::StructuredStorage::PropVariantClear;
    use windows::Win32::System::Variant::VT_EMPTY;
    use windows::Win32::UI::Shell::PropertiesSystem::{IPropertyDescription, IPropertyDescriptionList, PDFF_DEFAULT};
    use windows::Win32::UI::Shell::{IShellItem2, SHCreateItemFromParsingName};
    use windows::core::{GUID, PCWSTR, PWSTR};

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

    pub fn details(path: &Path) -> Result<Vec<DetailGroup>> {
        let _com = StaApartment::enter();
        let fail = |e: windows::core::Error| Error::Io { path: path.to_path_buf(), source: std::io::Error::other(e.message()) };
        let wide: Vec<u16> = path.as_os_str().encode_wide_nul();
        // SAFETY: plain shell calls on a NUL-terminated path; COM is initialised above.
        let item: IShellItem2 = unsafe { SHCreateItemFromParsingName(PCWSTR(wide.as_ptr()), None) }.map_err(fail)?;
        let list: IPropertyDescriptionList = unsafe { item.GetPropertyDescriptionList(&FULL_DETAILS) }.map_err(fail)?;
        let mut groups = Vec::new();
        for i in 0..unsafe { list.GetCount() }.map_err(fail)? {
            let Ok(desc) = (unsafe { list.GetAt::<IPropertyDescription>(i) }) else { continue };
            let name = clean(&take(unsafe { desc.GetDisplayName() }.unwrap_or(PWSTR::null())));
            if take(unsafe { desc.GetCanonicalName() }.unwrap_or(PWSTR::null())).starts_with("System.PropGroup.") {
                push(&mut groups, Some(name), None);
                continue;
            }
            let mut key = PROPERTYKEY::default();
            if unsafe { desc.GetPropertyKey(&mut key) }.is_err() || name.is_empty() {
                continue;
            }
            let Ok(mut value) = (unsafe { item.GetProperty(&key) }) else { continue };
            // SAFETY: reading the tag of a PROPVARIANT the shell filled in.
            let empty = unsafe { value.Anonymous.Anonymous.vt } == VT_EMPTY;
            let text = if empty { String::new() } else { clean(&take(unsafe { desc.FormatForDisplay(&value, PDFF_DEFAULT) }.unwrap_or(PWSTR::null()))) };
            // SAFETY: frees what GetProperty allocated.
            let _ = unsafe { PropVariantClear(&mut value) };
            if !text.is_empty() {
                push(&mut groups, None, Some((name, text)));
            }
        }
        groups.retain(|g| !g.rows.is_empty());
        Ok(groups)
    }

    trait WideNul {
        fn encode_wide_nul(&self) -> Vec<u16>;
    }
    impl WideNul for std::ffi::OsStr {
        fn encode_wide_nul(&self) -> Vec<u16> {
            use std::os::windows::ffi::OsStrExt;
            self.encode_wide().chain(Some(0)).collect()
        }
    }
}

#[cfg(not(windows))]
mod imp {
    use super::*;
    pub fn details(_path: &Path) -> Result<Vec<DetailGroup>> {
        Ok(Vec::new())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clean_drops_bidi_marks() {
        assert_eq!(clean("\u{200e}12/10/2026 \u{200f}\u{200e}5:28 am "), "12/10/2026 5:28 am");
    }

    #[test]
    fn rows_join_the_latest_heading() {
        let mut g = Vec::new();
        push(&mut g, None, Some(("Name".into(), "a".into())));
        push(&mut g, Some("File".into()), None);
        push(&mut g, None, Some(("Size".into(), "1 KB".into())));
        assert_eq!(g.len(), 2);
        assert_eq!(g[0].title, "");
        assert_eq!(g[1].rows, vec![("Size".to_string(), "1 KB".to_string())]);
    }

    #[cfg(windows)]
    #[test]
    fn reads_a_real_file() {
        let dir = tempfile::tempdir().unwrap();
        let f = dir.path().join("a.txt");
        std::fs::write(&f, "hello").unwrap();
        let groups = details(&f).unwrap();
        assert!(groups.iter().flat_map(|g| &g.rows).any(|(_, v)| v == "a.txt"), "{groups:?}");
    }
}
