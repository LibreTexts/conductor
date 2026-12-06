import { captureCount, parseVisualConfig, type VisualTestConfig } from '../../../shared/visual-test-config';

export function runnerSettings() {
  const repository = process.env.VISUAL_TEST_GITHUB_REPOSITORY || 'LibreTexts/conductor';
  const refs = (process.env.VISUAL_TEST_GITHUB_REFS || 'staging').split(',').map(s => s.trim()).filter(Boolean);
  const configured = !!process.env.VISUAL_TEST_GITHUB_TOKEN && /^[\w.-]+\/[\w.-]+$/.test(repository);
  return { repository, refs, configured };
}

/** Dispatch only the fixed visual workflow, on explicitly allowed refs, with validated data. */
export async function dispatchVisualRun(config: VisualTestConfig, ref: string, revision: string) {
  const settings = runnerSettings();
  if (!settings.configured) throw new Error('GitHub Actions runner is not configured. Export this configuration to run locally.');
  if (!settings.refs.includes(ref)) throw new Error('This branch is not enabled for visual test runs.');
  const validated = parseVisualConfig(config);
  if (!captureCount(validated)) throw new Error('Enable at least one snapshot before running.');
  const response = await fetch(`https://api.github.com/repos/${settings.repository}/actions/workflows/visual_regression.yml/dispatches`, {
    method: 'POST',
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${process.env.VISUAL_TEST_GITHUB_TOKEN}`,
      'X-GitHub-Api-Version': '2026-03-10',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ ref, inputs: { visual_config: JSON.stringify(validated), config_revision: revision } }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error(`GitHub did not accept this run (HTTP ${response.status}). Check the runner credentials and workflow on the selected branch.`);
  const result = response.status === 204 ? {} : await response.json() as { html_url?: string };
  const runURL = typeof result.html_url === 'string' && result.html_url.startsWith(`https://github.com/${settings.repository}/actions/runs/`)
    ? result.html_url : `https://github.com/${settings.repository}/actions/workflows/visual_regression.yml`;
  return { runURL };
}
