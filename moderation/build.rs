use std::collections::{BTreeMap, VecDeque};
use std::{env, fs, path::PathBuf};

#[path = "src/fold.rs"]
mod fold;

#[derive(Default)]
struct Node {
    next: BTreeMap<u8, usize>,
    fail: usize,
    flags: u8,
}

fn main() {
    println!("cargo:rerun-if-changed=src/fold.rs");
    println!("cargo:rerun-if-changed=lexicon");
    let mut trie = vec![Node::default()];
    for (file, flag) in [("review", 1), ("konsheng", 2), ("block", 2), ("legacy", 4)] {
        let terms = fs::read_to_string(format!("lexicon/{file}.txt")).unwrap();
        for line in terms
            .lines()
            .map(str::trim)
            .filter(|s| !s.starts_with('#') && !s.is_empty())
        {
            let normalized: String = line.chars().filter_map(fold::fold).collect();
            assert!(!normalized.is_empty());
            let mut state = 0;
            for byte in normalized.bytes() {
                state = match trie[state].next.get(&byte) {
                    Some(&child) => child,
                    None => {
                        let child = trie.len();
                        trie.push(Node::default());
                        trie[state].next.insert(byte, child);
                        child
                    }
                };
            }
            trie[state].flags |= flag;
        }
    }

    // Aho-Corasick failure links, computed at build time. No initialization
    // pass, heap allocation or vocabulary parsing in the server isolate.
    let mut queue: VecDeque<_> = trie[0].next.values().copied().collect();
    while let Some(parent) = queue.pop_front() {
        for (byte, child) in trie[parent].next.clone() {
            queue.push_back(child);
            let mut fail = trie[parent].fail;
            while fail != 0 && !trie[fail].next.contains_key(&byte) {
                fail = trie[fail].fail;
            }
            let target = trie[fail].next.get(&byte).copied().unwrap_or(0);
            trie[child].fail = target;
            trie[child].flags |= trie[target].flags;
        }
    }
    assert!(trie.len() < u16::MAX as usize);
    let mut nodes = Vec::new();
    let mut edges = Vec::new();
    for node in &trie {
        nodes.push((edges.len(), node.fail, node.flags));
        edges.extend(node.next.iter().map(|(&label, &target)| (label, target)));
    }
    nodes.push((edges.len(), 0, 0));
    let out = PathBuf::from(env::var_os("OUT_DIR").unwrap()).join("automaton.rs");
    fs::write(
        out,
        format!(
            "static NODES: &[(u16, u16, u8)] = &{nodes:?};\nstatic EDGES: &[(u8,u16)] = &{edges:?};"
        ),
    )
    .unwrap();
}
