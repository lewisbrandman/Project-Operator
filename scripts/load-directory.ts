import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import type { Queryable } from "../src/lib/db";
import { loadDirectory } from "../src/lib/directory";

/** Loads db/directory/suppliers.json and capital.json, when present, into the shared directory. */
export async function loadDirectoryFiles(db: Queryable) {
  const read = (name: string): unknown[] => {
    const file = path.join(__dirname, "../db/directory", name);
    if (!existsSync(file)) return [];
    const data = JSON.parse(readFileSync(file, "utf8"));
    return Array.isArray(data) ? data : [];
  };
  return loadDirectory(db, read("suppliers.json"), read("capital.json"));
}
