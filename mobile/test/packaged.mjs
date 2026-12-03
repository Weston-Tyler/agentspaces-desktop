import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
const roots = ["android/app/src/main/assets/public/", "ios/App/App/public/"];
for (const f of await readdir("www"))
  for (const r of roots)
    assert.deepEqual(await readFile(r + f), await readFile("www/" + f), r + f);
console.log(
  "Both native targets contain the same checked mobile UI, brand and license payload.",
);
