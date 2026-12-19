import assert from 'node:assert/strict'
import test from 'node:test'
import semver from 'semver'
import pkg from '../package.json' with { type: 'json' }

test('DSH accepts the supported release line and rejects adjacent minor lines', () => {
  const range = pkg.engines.dsh
  const accepts = version => semver.satisfies(version, range, { includePrerelease: true })
  for (const version of ['0.3.0-rc.2', '0.3.0-rc.3', '0.3.0-rc.4', '0.3.0-rc.10', '0.3.0', '0.3.1-rc.1', '0.3.12']) {
    assert.ok(accepts(version), version)
  }
  for (const version of ['0.2.9', '0.3.0-rc.1', '0.4.0-alpha.1', '0.4.0', '1.0.0']) {
    assert.ok(!accepts(version), version)
  }
  for (const [name, peer] of Object.entries(pkg.peerDependencies ?? {})) {
    if (name.startsWith('@deepseek-ai/dsh-')) assert.equal(peer, range, name)
  }
  if (process.env.DSH_VERSION) assert.ok(accepts(process.env.DSH_VERSION), process.env.DSH_VERSION + ' outside ' + range)
})
