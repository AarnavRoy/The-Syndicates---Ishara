const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const path = require("node:path");
const { scriptArgs } = require("../scripts/script-args");

const root = path.resolve(__dirname, "..");

test("scriptArgs ignores prepended Electron flags such as --ozone-platform=x11", () => {
  const target = path.join(root, "scripts", "check-local.js");
  assert.deepEqual(scriptArgs(target, ["node", target, "ollama", "qwen"]), [
    "ollama",
    "qwen",
  ]);
  assert.deepEqual(
    scriptArgs(target, [
      "electron",
      "--ozone-platform=x11",
      "scripts/check-local.js",
      "ollama",
    ]),
    ["ollama"],
  );
  if (process.platform === "win32") {
    assert.deepEqual(
      scriptArgs(target, [
        "electron.exe",
        "--ozone-platform=x11",
        target.toUpperCase(),
        "profile",
      ]),
      ["profile"],
    );
  }
  assert.deepEqual(scriptArgs(target, ["node", "other.js", "arg1"]), ["arg1"]);
});

test("check-dependencies runs directly under node without npm_execpath", () => {
  const env = { ...process.env };
  delete env.npm_execpath;
  const result = spawnSync(
    process.execPath,
    [path.join(root, "scripts", "check-dependencies.js")],
    { cwd: root, env, encoding: "utf8" },
  );
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Checked lockfile integrity/);
});

test("verify-package, check-llama, and check-linux-launch fail cleanly on invalid CLI args", () => {
  const pkg = spawnSync(
    process.execPath,
    [path.join(root, "scripts", "verify-package.js")],
    { cwd: root, encoding: "utf8" },
  );
  assert.equal(pkg.status, 1);
  assert.match(pkg.stderr, /Usage:/);

  const llama = spawnSync(
    process.execPath,
    [path.join(root, "scripts", "check-llama.js"), ".", "--model"],
    { cwd: root, encoding: "utf8" },
  );
  assert.equal(llama.status, 1);
  assert.match(llama.stderr, /Pass a model folder/);

  const linuxLaunch = spawnSync(
    process.execPath,
    [path.join(root, "scripts", "check-linux-launch.js"), "app", "x11"],
    { cwd: root, encoding: "utf8" },
  );
  assert.equal(linuxLaunch.status, 1);
  assert.match(linuxLaunch.stderr, /official hosted Linux verification job/);
  assert.doesNotMatch(linuxLaunch.stderr, /UnhandledPromiseRejection/);
});
