// npm's automatic peer installation also pulls in Squirrel.Windows. We ship
// NSIS, so .npmrc leaves peer installation to us. Check every other peer.
const { spawnSync } = require("node:child_process");
const { existsSync } = require("node:fs");
const { dirname, join } = require("node:path");
const { checkProject } = require("./check-lockfile");

checkProject();

function runNpmLs() {
  const opts = { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 };
  if (process.env.npm_execpath) {
    return spawnSync(
      process.execPath,
      [process.env.npm_execpath, "ls", "--all", "--json"],
      opts,
    );
  }
  const bundled = join(
    dirname(process.execPath),
    process.platform === "win32" ? "" : "../lib",
    "node_modules/npm/bin/npm-cli.js",
  );
  if (existsSync(bundled)) {
    return spawnSync(
      process.execPath,
      [bundled, "ls", "--all", "--json"],
      opts,
    );
  }
  return spawnSync(
    process.platform === "win32" ? "npm.cmd" : "npm",
    ["ls", "--all", "--json"],
    { ...opts, shell: process.platform === "win32" },
  );
}

const result = runNpmLs();
if (result.error) throw result.error;
if (!result.stdout?.trim())
  throw Error(result.stderr || "npm could not inspect the dependency tree.");
let tree;
try {
  tree = JSON.parse(result.stdout);
} catch (error) {
  throw Error(result.stderr || "Invalid JSON from npm ls: " + error.message);
}
const problems = tree.problems || [];
const unexpected = problems.filter(
  (p) =>
    !/^missing: electron-builder-squirrel-windows@[^,]+, required by app-builder-lib@\S+$/.test(
      p,
    ),
);
if (unexpected.length) throw Error(unexpected.join("\n"));
if (
  result.status !== 0 &&
  !(tree.error?.code === "ELSPROBLEMS" && problems.length)
)
  throw Error(result.stderr || "npm could not inspect the dependency tree.");
console.log("Checked lockfile integrity metadata and installed dependencies.");
