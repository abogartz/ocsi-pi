// Keep this dependency-free so unsupported runtimes get an actionable error.
const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 22 || (major === 22 && minor < 19)) {
  console.error('ocsi-pi requires Node >=22.19.0. Switch Node versions before installing or testing; see .nvmrc.');
  process.exit(1);
}