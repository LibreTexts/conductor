import { test } from '@playwright/test';
import { stabilizeAppShell } from '../../base';
import { loginWithFallbackAuth } from '../../flows/loginWithFallbackAuth';
import { peerReview } from '../../flows/projects/peerreview/base';

// One Projects sub-flow on its own: it opens the project, then its Peer Review tab.
test('projects: peer review', async ({ page }) => {
  await stabilizeAppShell(page);
  await loginWithFallbackAuth(page);
  await peerReview(page);
});
