// Bundles scripts/e2e/fake_midi.mjs (the library's simulated pedal behind fake WebMIDI ports, with the game's
// catalogue) into one script for a browser page, and prints it: game_check.py adds it to the board's page before the
// page's own scripts run. Options come from window.__fakePedalOptions. Nothing here ships to tables.
//   node scripts/e2e/build_fake.mjs > fake.js
import { build } from "esbuild";

const r = await build({
  stdin: {
    contents: `import { installFakeMidi } from "./fake_midi.mjs";\ninstallFakeMidi(window, window.__fakePedalOptions ?? {});\n`,
    resolveDir: new URL(".", import.meta.url).pathname,
    loader: "js",
  },
  bundle: true,
  format: "iife",
  target: "es2022",
  write: false,
  legalComments: "none",
});
process.stdout.write(r.outputFiles[0].text);
