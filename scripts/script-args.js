const path = require("node:path");

// Electron launchers on Wayland prepend flags like --ozone-platform=x11 before
// the script path, shifting process.argv indices. Slice after the script path.
function scriptArgs(filename, argv = process.argv) {
  const target = path.resolve(filename);
  const index = argv.findIndex((arg, i) => {
    if (i === 0 || arg.startsWith("-")) return false;
    const resolved = path.resolve(arg);
    return process.platform === "win32"
      ? resolved.toLowerCase() === target.toLowerCase()
      : resolved === target;
  });
  return argv.slice(index >= 0 ? index + 1 : 2);
}

module.exports = { scriptArgs };
