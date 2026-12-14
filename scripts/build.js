const esbuild = require('esbuild');

const shared = {
  bundle: true,
  minify: true,
  jsx: 'automatic',
  outdir: 'public',
  entryNames: '[name].bundle'
};

Promise.all([
  esbuild.build({ ...shared, entryPoints: { 'holo-mosaic': 'src/holo-mosaic-entry.jsx' } }),
  esbuild.build({ ...shared, entryPoints: { 'specular-button': 'src/specular-button-entry.jsx' } })
]).catch(error => {
  console.error(error);
  process.exitCode = 1;
});
