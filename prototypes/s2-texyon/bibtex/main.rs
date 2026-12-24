use texyon_bridge_core::{CoreBridgeLauncher, MinimalDriver};
use texyon_engine_bibtex::BibtexEngine;
use texyon_io_base::{memory::MemoryIo, stack::IoStack};
use texyon_status_base::NoopStatusBackend;

/// bibtex-wasm main.aux: reads every file of the current folder, writes the .bbl and .blg.
fn main() {
    let aux = std::env::args().nth(1).expect("an aux file");
    let mut files = MemoryIo::new(true);
    for entry in std::fs::read_dir(".").unwrap().flatten() {
        if entry.file_type().unwrap().is_file() {
            files.create_entry(&entry.file_name().to_string_lossy(), std::fs::read(entry.path()).unwrap());
        }
    }
    let shared = files.share();
    let mut hooks = MinimalDriver::new(IoStack::new(vec![Box::new(files)]));
    let mut status = NoopStatusBackend::default();
    let mut launcher = CoreBridgeLauncher::new(&mut hooks, &mut status);
    let outcome = BibtexEngine::default().process(&mut launcher, &aux);
    println!("{outcome:?}");
    for (name, file) in shared.files.borrow().iter() {
        if name.ends_with(".bbl") || name.ends_with(".blg") {
            std::fs::write(name, &file.data).unwrap();
        }
    }
}
