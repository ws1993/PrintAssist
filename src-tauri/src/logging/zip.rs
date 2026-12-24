//! 极简 ZIP 写入器：仅用于「导出日志包」。
//!
//! 只支持单卷、deflate（方法 8）、UTF-8 文件名，足以产出资源管理器与
//! 7-Zip / Expand-Archive 都能直接解压的归档；不引入额外的 zip 依赖。

use std::io::{self, Write};

use chrono::{Datelike, Local, Timelike};
use flate2::write::DeflateEncoder;
use flate2::Compression;

const LOCAL_FILE_HEADER_SIGNATURE: u32 = 0x0403_4b50;
const CENTRAL_DIRECTORY_SIGNATURE: u32 = 0x0201_4b50;
const END_OF_CENTRAL_DIRECTORY_SIGNATURE: u32 = 0x0605_4b50;
const METHOD_DEFLATE: u16 = 8;
const FLAG_UTF8_NAMES: u16 = 0x0800;
const VERSION: u16 = 20;

struct CentralRecord {
    name: Vec<u8>,
    crc: u32,
    compressed_size: u32,
    uncompressed_size: u32,
    dos_time: u16,
    dos_date: u16,
    local_header_offset: u32,
}

fn dos_datetime() -> (u16, u16) {
    let now = Local::now();
    let year = now.year().clamp(1980, 2107) as u16;
    let date = ((year - 1980) << 9) | ((now.month() as u16) << 5) | (now.day() as u16);
    let time =
        ((now.hour() as u16) << 11) | ((now.minute() as u16) << 5) | ((now.second() as u16) / 2);
    (time, date)
}

/// 把一组 `(文件名, 内容)` 打包成 zip 字节。
pub fn build_zip(files: &[(String, Vec<u8>)]) -> io::Result<Vec<u8>> {
    let (dos_time, dos_date) = dos_datetime();
    let mut out: Vec<u8> = Vec::new();
    let mut records: Vec<CentralRecord> = Vec::with_capacity(files.len());

    for (name, data) in files {
        let name_bytes = name.as_bytes().to_vec();
        if name_bytes.is_empty() || name_bytes.len() > u16::MAX as usize {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "zip entry name is empty or too long",
            ));
        }
        if data.len() > u32::MAX as usize {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "zip entry is too large",
            ));
        }

        let mut hasher = crc32fast::Hasher::new();
        hasher.update(data);
        let crc = hasher.finalize();

        let mut encoder = DeflateEncoder::new(Vec::new(), Compression::default());
        encoder.write_all(data)?;
        let compressed = encoder.finish()?;

        let local_header_offset = out.len() as u32;
        out.extend_from_slice(&LOCAL_FILE_HEADER_SIGNATURE.to_le_bytes());
        out.extend_from_slice(&VERSION.to_le_bytes());
        out.extend_from_slice(&FLAG_UTF8_NAMES.to_le_bytes());
        out.extend_from_slice(&METHOD_DEFLATE.to_le_bytes());
        out.extend_from_slice(&dos_time.to_le_bytes());
        out.extend_from_slice(&dos_date.to_le_bytes());
        out.extend_from_slice(&crc.to_le_bytes());
        out.extend_from_slice(&(compressed.len() as u32).to_le_bytes());
        out.extend_from_slice(&(data.len() as u32).to_le_bytes());
        out.extend_from_slice(&(name_bytes.len() as u16).to_le_bytes());
        out.extend_from_slice(&0_u16.to_le_bytes());
        out.extend_from_slice(&name_bytes);
        out.extend_from_slice(&compressed);

        records.push(CentralRecord {
            name: name_bytes,
            crc,
            compressed_size: compressed.len() as u32,
            uncompressed_size: data.len() as u32,
            dos_time,
            dos_date,
            local_header_offset,
        });
    }

    let central_directory_offset = out.len() as u32;
    for record in &records {
        out.extend_from_slice(&CENTRAL_DIRECTORY_SIGNATURE.to_le_bytes());
        out.extend_from_slice(&VERSION.to_le_bytes());
        out.extend_from_slice(&VERSION.to_le_bytes());
        out.extend_from_slice(&FLAG_UTF8_NAMES.to_le_bytes());
        out.extend_from_slice(&METHOD_DEFLATE.to_le_bytes());
        out.extend_from_slice(&record.dos_time.to_le_bytes());
        out.extend_from_slice(&record.dos_date.to_le_bytes());
        out.extend_from_slice(&record.crc.to_le_bytes());
        out.extend_from_slice(&record.compressed_size.to_le_bytes());
        out.extend_from_slice(&record.uncompressed_size.to_le_bytes());
        out.extend_from_slice(&(record.name.len() as u16).to_le_bytes());
        out.extend_from_slice(&0_u16.to_le_bytes());
        out.extend_from_slice(&0_u16.to_le_bytes());
        out.extend_from_slice(&0_u16.to_le_bytes());
        out.extend_from_slice(&0_u16.to_le_bytes());
        out.extend_from_slice(&0_u32.to_le_bytes());
        out.extend_from_slice(&record.local_header_offset.to_le_bytes());
        out.extend_from_slice(&record.name);
    }
    let central_directory_size = out.len() as u32 - central_directory_offset;

    let entry_count = records.len() as u16;
    out.extend_from_slice(&END_OF_CENTRAL_DIRECTORY_SIGNATURE.to_le_bytes());
    out.extend_from_slice(&0_u16.to_le_bytes());
    out.extend_from_slice(&0_u16.to_le_bytes());
    out.extend_from_slice(&entry_count.to_le_bytes());
    out.extend_from_slice(&entry_count.to_le_bytes());
    out.extend_from_slice(&central_directory_size.to_le_bytes());
    out.extend_from_slice(&central_directory_offset.to_le_bytes());
    out.extend_from_slice(&0_u16.to_le_bytes());

    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn u16_at(bytes: &[u8], offset: usize) -> u16 {
        u16::from_le_bytes([bytes[offset], bytes[offset + 1]])
    }

    fn u32_at(bytes: &[u8], offset: usize) -> u32 {
        u32::from_le_bytes([
            bytes[offset],
            bytes[offset + 1],
            bytes[offset + 2],
            bytes[offset + 3],
        ])
    }

    #[test]
    fn builds_archive_with_local_header_central_directory_and_eocd() {
        let files = vec![
            ("a.log".to_string(), b"hello log\n".to_vec()),
            (
                "中文/diagnostics.txt".to_string(),
                "日志包".as_bytes().to_vec(),
            ),
        ];
        let zip = build_zip(&files).expect("build zip");

        assert_eq!(u32_at(&zip, 0), LOCAL_FILE_HEADER_SIGNATURE);
        assert_eq!(u16_at(&zip, 8), METHOD_DEFLATE);
        let name_len = u16_at(&zip, 26) as usize;
        assert_eq!(&zip[30..30 + name_len], b"a.log");
        let compressed_size = u32_at(&zip, 18) as usize;
        let uncompressed_size = u32_at(&zip, 22) as usize;
        assert_eq!(uncompressed_size, b"hello log\n".len());
        assert!(compressed_size > 0);
        let first_entry_end = 30 + name_len + compressed_size;
        assert_eq!(
            u32_at(&zip, first_entry_end),
            LOCAL_FILE_HEADER_SIGNATURE,
            "第二个条目的本地头应紧跟在第一段压缩数据之后"
        );

        let eocd_offset = zip.len() - 22;
        assert_eq!(
            u32_at(&zip, eocd_offset),
            END_OF_CENTRAL_DIRECTORY_SIGNATURE
        );
        assert_eq!(u16_at(&zip, eocd_offset + 10), 2, "条目总数");
        let central_offset = u32_at(&zip, eocd_offset + 16) as usize;
        assert_eq!(u32_at(&zip, central_offset), CENTRAL_DIRECTORY_SIGNATURE);
        let cd_name_len = u16_at(&zip, central_offset + 28) as usize;
        assert_eq!(
            &zip[central_offset + 46..central_offset + 46 + cd_name_len],
            b"a.log"
        );
    }

    #[test]
    fn rejects_empty_or_overlong_names() {
        assert!(build_zip(&[(String::new(), vec![1])]).is_err());
        assert!(build_zip(&[("x".repeat(70_000), vec![1])]).is_err());
    }
}
