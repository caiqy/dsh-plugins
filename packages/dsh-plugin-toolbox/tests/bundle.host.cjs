// Check the package's public entrypoints with the installed composition engine.
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { join } = require('node:path')
const load = id => require(require.resolve(id, { paths: [process.env.DSH_INSTALL_DIR] }))
const { applyEntryPatches } = load('@deepseek-ai/cordis-plugin-include')
const manifest = require('@caiqy/dsh-plugin-toolbox/package.json')
const patch = load('yaml').parse(readFileSync(join(__dirname, '..', manifest.dsh.bundle.patch), 'utf8'))
const web = { id: 'web', name: '@deepseek-ai/dsh-web', config: { searchProvider: 'chosen', fetchProvider: 'custom' } }
const { data: effective } = applyEntryPatches([web], patch, warning => assert.fail(warning))
assert.deepEqual(effective.find(entry => entry.id === 'web'), web)
const entries = effective.filter(entry => entry.id !== 'web')
assert.deepEqual(entries.map(entry => entry.id).sort(), ['image-gen', 'toolbox', 'web-search-provider'])
for (const entry of entries) {
  const plugin = require(entry.name)
  assert.equal(typeof plugin.apply, 'function')
  assert.ok(plugin.Config({}))
}
console.log('Toolbox bundle OK: three public entrypoints, existing web config preserved')
