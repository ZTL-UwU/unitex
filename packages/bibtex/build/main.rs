//! BibTeX without a file system. Standard input holds the files, the `.aux`
//! file first, and standard output gets the `.bbl` and `.blg` files. Each file
//! is its name and its data, both after their length as a little-endian u32.
use std::io::{Read, Write};

use texyon_bridge_core::{CoreBridgeLauncher, MinimalDriver};
use texyon_engine_bibtex::BibtexEngine;
use texyon_io_base::{memory::MemoryIo, stack::IoStack};
use texyon_status_base::NoopStatusBackend;

fn take(input: &mut &[u8]) -> Vec<u8> {
    let (length, rest) = input.split_at(4);
    let (data, rest) = rest.split_at(u32::from_le_bytes(length.try_into().unwrap()) as usize);
    *input = rest;
    data.to_vec()
}

fn main() {
    let mut input = Vec::new();
    std::io::stdin().read_to_end(&mut input).unwrap();
    let mut input = &input[..];
    let mut files = MemoryIo::new(true);
    let mut aux = None;
    while !input.is_empty() {
        let name = String::from_utf8(take(&mut input)).unwrap();
        files.create_entry(&name, take(&mut input));
        aux.get_or_insert(name);
    }

    let shared = files.share();
    let mut hooks = MinimalDriver::new(IoStack::new(vec![Box::new(files)]));
    let mut status = NoopStatusBackend::default();
    let mut launcher = CoreBridgeLauncher::new(&mut hooks, &mut status);
    if let Err(error) = BibtexEngine::default().process(&mut launcher, &aux.expect("an aux file")) {
        eprintln!("{error}");
    }

    let mut output = std::io::stdout().lock();
    for (name, file) in shared.files.borrow().iter() {
        if name.ends_with(".bbl") || name.ends_with(".blg") {
            for part in [name.as_bytes(), &file.data] {
                output.write_all(&(part.len() as u32).to_le_bytes()).unwrap();
                output.write_all(part).unwrap();
            }
        }
    }
}
