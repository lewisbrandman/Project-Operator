import { readFile } from "node:fs/promises";
import path from "node:path";
import type { Queryable } from "../src/lib/db";

/** Gives the Psycho Bunny demo its logo (from psychobunny.com) if it has none. */
export async function setDemoLogo(db: Queryable): Promise<number> {
  const svg = await readFile(path.join(__dirname, "../db/demo/psycho-bunny-logo.svg"));
  const url = `data:image/svg+xml;base64,${svg.toString("base64")}`;
  const res = await db.query(`update brands set logo = $1 where is_demo and logo is null and name like 'Psycho Bunny%'`, [url]);
  return res.rowCount ?? 0;
}
