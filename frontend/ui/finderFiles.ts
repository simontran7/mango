// Files dropped from Finder: dropped folders are walked so their files can
// be copied with the same structure.

/** A name not yet used in `dir`, so a dropped folder never merges into an existing one. */
function freeFolderName(dir: string, name: string, exists: (path: string) => boolean): string {
  const taken = (n: string) => exists(dir ? `${dir}/${n}` : n);
  let next = name;
  for (let i = 2; taken(next); i++) next = `${name}-${i}`;
  return next;
}

/** Every file in the dropped entries, walking into folders, each with the folder it goes in. */
export async function collect(
  entries: FileSystemEntry[],
  into: string,
  folderExists: (path: string) => boolean,
): Promise<{ dir: string; file: File }[]> {
  const out: { dir: string; file: File }[] = [];
  const fileOf = (entry: FileSystemFileEntry) => new Promise<File>((resolve, reject) => entry.file(resolve, reject));
  /** A folder's children; readEntries hands them over in batches until an empty one. */
  const children = async (entry: FileSystemDirectoryEntry) => {
    const reader = entry.createReader();
    const all: FileSystemEntry[] = [];
    for (;;) {
      const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
      if (!batch.length) return all;
      all.push(...batch);
    }
  };
  const walk = async (entry: FileSystemEntry, dir: string): Promise<void> => {
    if (entry.name.startsWith(".")) return; // .DS_Store, .git and the like
    if (entry.isFile) out.push({ dir, file: await fileOf(entry as FileSystemFileEntry) });
    else if (entry.isDirectory) {
      const sub = dir ? `${dir}/${entry.name}` : entry.name;
      for (const child of await children(entry as FileSystemDirectoryEntry)) await walk(child, sub);
    }
  };
  for (const entry of entries) {
    if (entry.isDirectory) {
      const name = freeFolderName(into, entry.name, folderExists);
      const top = into ? `${into}/${name}` : name;
      for (const child of await children(entry as FileSystemDirectoryEntry)) await walk(child, top);
    } else await walk(entry, into);
  }
  return out;
}
