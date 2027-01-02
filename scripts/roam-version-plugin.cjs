const { readFile, writeFile } = require("node:fs/promises");
const { resolve } = require("node:path");

module.exports = {
  async prepare(_options, context) {
    const manifestPath = resolve(context.cwd, "roam/plugin.json");
    const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    if (manifest.version === context.nextRelease.version) return;
    manifest.version = context.nextRelease.version;
    await writeFile(manifestPath, `${JSON.stringify(manifest, null, "\t")}\n`);
    context.logger.log(`Updated roam/plugin.json to ${context.nextRelease.version}`);
  },
};
