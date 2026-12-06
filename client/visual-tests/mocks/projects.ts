import type { Page } from '@playwright/test';
import peerReviews from './fixtures/peerreviews.json';
import { project } from './fixtures/project';

/** Project-specific read responses. Mutations deliberately have no handlers. */
export async function mockProjectsApi(page: Page): Promise<void> {
  await page.route(/\/api\/v1\//, async (route) => {
    const request = route.request();
    if (request.method() !== 'GET') return route.fallback();
    const url = new URL(request.url());
    const path = url.pathname.replace(/^.*?\/api\/v1/, '');
    const responses: Record<string, unknown> = {
      '/projects/all': { err: false, projects: [project] },
      '/project': url.searchParams.get('projectID') === project.projectID
        ? { err: false, project } : { err: true, errMsg: 'Unknown visual-test project' },
      '/project/tasks': { err: false, tasks: [] },
      '/project/threads': { err: false, threads: [] },
      '/commons/import-pressbooks/active': { err: false, job: null },
      '/authors': { err: false, items: [], hasMore: false, total: 0 },
      // The live project's two reviews, as GET /peerreviews returned them.
      '/peerreviews': { ...peerReviews, reviews: peerReviews.reviews.map(review => ({ ...review, projectID: project.projectID })) },
      '/projects/tags/org': { err: false, tags: [] },
      '/c-ids': { err: false, descriptors: [] },
      '/central-identity/adapt-orgs': { err: false, orgs: [], totalCount: 0 },
      '/assettagframeworks/campusdefault/libretexts': { err: false, framework: null },
      [`/project-invitations/project/${project.projectID}`]: { err: false, data: { invitations: [], total: 0 } },
      [`/project/${project.projectID}/team/library-access`]: { err: false, data: [] },
    };
    if (Object.hasOwn(responses, path)) return route.fulfill({ json: responses[path] });
    return route.fallback();
  });
}
