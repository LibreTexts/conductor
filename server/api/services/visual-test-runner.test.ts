import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { defaultVisualConfig } from '../../../shared/visual-test-config';
import { dispatchVisualRun } from './visual-test-runner';
const originalFetch = globalThis.fetch;
const originalToken = process.env.VISUAL_TEST_GITHUB_TOKEN;
const originalRefs = process.env.VISUAL_TEST_GITHUB_REFS;
const originalRepo = process.env.VISUAL_TEST_GITHUB_REPOSITORY;
afterEach(() => {
  globalThis.fetch = originalFetch;
  for (const [key, value] of Object.entries({ VISUAL_TEST_GITHUB_TOKEN: originalToken, VISUAL_TEST_GITHUB_REFS: originalRefs, VISUAL_TEST_GITHUB_REPOSITORY: originalRepo })) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
});
test('dispatches the exact configuration to the fixed workflow', async () => {
  process.env.VISUAL_TEST_GITHUB_TOKEN = 'test-only';
  process.env.VISUAL_TEST_GITHUB_REPOSITORY = 'LibreTexts/conductor';
  process.env.VISUAL_TEST_GITHUB_REFS = 'staging';
  const config = defaultVisualConfig();
  globalThis.fetch = async (url, init) => {
    assert.equal(url, 'https://api.github.com/repos/LibreTexts/conductor/actions/workflows/visual_regression.yml/dispatches');
    const body = JSON.parse(init!.body as string);
    assert.equal(body.ref, 'staging');
    assert.deepEqual(JSON.parse(body.inputs.visual_config), config);
    assert.equal(body.inputs.config_revision, 'revision');
    return new Response(JSON.stringify({ html_url: 'https://github.com/LibreTexts/conductor/actions/runs/123' }), { status: 200 });
  };
  assert.equal((await dispatchVisualRun(config, 'staging', 'revision')).runURL, 'https://github.com/LibreTexts/conductor/actions/runs/123');
});
test('missing credentials, disallowed branches and empty runs never reach GitHub', async () => {
  globalThis.fetch = async () => { throw new Error('Network must not be called'); };
  delete process.env.VISUAL_TEST_GITHUB_TOKEN;
  await assert.rejects(dispatchVisualRun(defaultVisualConfig(), 'staging', 'revision'), /not configured/);
  process.env.VISUAL_TEST_GITHUB_TOKEN = 'test-only';
  process.env.VISUAL_TEST_GITHUB_REFS = 'staging';
  process.env.VISUAL_TEST_GITHUB_REPOSITORY = 'LibreTexts/conductor';
  await assert.rejects(dispatchVisualRun(defaultVisualConfig(), 'other', 'revision'), /not enabled/);
  const config = defaultVisualConfig();
  for (const step of Object.values(config.steps)) step.snapshot = false;
  await assert.rejects(dispatchVisualRun(config, 'staging', 'revision'), /at least one/);
});
