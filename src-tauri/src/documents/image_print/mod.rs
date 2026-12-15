//! Native image printing that preserves source orientation.
//!
//! Shell `printto` often routes through Photos/Paint, which may force portrait
//! paper and draw a small centered preview. This path:
//! 1. Decodes the image with WIC (applies EXIF orientation for visual layout)
//! 2. Sets printer DEVMODE orientation from the resulting aspect ratio
//! 3. Scales the bitmap to fill the printable area as much as possible

mod decode;
mod devmode;
mod diagnostics;
mod gdi;
mod geometry;
mod pipeline;

#[cfg(test)]
mod tests;

pub use decode::{decode_image_bgra, DecodedImage};
pub use devmode::describe_print_sides;
pub use diagnostics::{
    probe_devmode_dump, probe_duplex_devmode, probe_paper_source_devmode, probe_print_capabilities,
    DevmodeDumpReport, DuplexProbeReport, PaperSourceProbeReport,
};
pub use gdi::query_printer_logical_dpi;
pub use geometry::{
    compute_destination_rect, compute_page_destination_rect, handout_cell_rect, PrinterPageMetrics,
    HANDOUT_PAGES_PER_SHEET,
};
pub use pipeline::{print_decoded_pages, print_image_to_printer, print_page_stream};
