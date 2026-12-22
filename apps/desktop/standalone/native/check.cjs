"use strict";
// The Windows installer runs this on what it has unpacked, before it replaces the Studio that is there:
// is every file in place, and whole?
const { readFileSync, statSync } = require("node:fs");
const { join } = require("node:path");

const files = JSON.parse(readFileSync(join(__dirname, "files.json"), "utf8"));
for (const [file, size] of Object.entries(files)) {
  if (statSync(join(__dirname, "..", file)).size !== size) throw new Error(file + " is not complete");
}
