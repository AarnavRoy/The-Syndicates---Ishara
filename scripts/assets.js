const fs = require("node:fs");
const path = require("node:path");
const { Resvg } = require("@resvg/resvg-js");
const root = path.join(__dirname, "..");
for (const [source, target, width] of [
  ["assets/icon.svg", "assets/tray.png", 36],
  ["assets/icon.svg", "assets/icon.png", 1024],
]) {
  const svg = new Resvg(fs.readFileSync(path.join(root, source)), {
    fitTo: { mode: "width", value: width },
    font: { defaultFontFamily: "Arial" },
  });
  fs.writeFileSync(path.join(root, target), svg.render().asPng());
}
