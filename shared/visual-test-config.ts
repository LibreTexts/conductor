import defaults from './visual-test-config.json';

/** Stable IDs are execution contracts; labels can change without losing Percy baselines. */
export const VISUAL_STEPS = [
  { id: 'login', label: 'Sign in', snapshot: 'Conductor fallback auth' },
  { id: 'books', label: 'Books' },
  { id: 'books.catalog', parent: 'books', label: 'Catalog', snapshot: 'Commons catalog before book' },
  { id: 'books.detail', parent: 'books', label: 'Open book', snapshot: 'Commons after opening book' },
  { id: 'projects', label: 'Projects' },
  { id: 'projects.list', parent: 'projects', label: 'Projects list', snapshot: 'Projects list' },
  { id: 'projects.detail', parent: 'projects', label: 'Project detail', snapshot: 'Projects detail' },
  { id: 'projects.detail.properties', parent: 'projects.detail', label: 'Edit Properties', snapshot: 'Projects edit properties' },
  { id: 'projects.detail.team', parent: 'projects.detail', label: 'Manage Team', snapshot: 'Projects manage team' },
  { id: 'projects.detail.tools', parent: 'projects.detail', label: 'More Tools', snapshot: 'Projects more tools' },
  { id: 'projects.timeline', parent: 'projects', label: 'Timeline', snapshot: 'Projects timeline' },
  { id: 'projects.peerreview', parent: 'projects', label: 'Peer Review', snapshot: 'Projects peer review' },
  { id: 'projects.peerreview.discussion', parent: 'projects.peerreview', label: 'Discussion', snapshot: 'Projects peer review discussion' },
  { id: 'projects.peerreview.view', parent: 'projects.peerreview', label: 'Open a review', snapshot: 'Projects peer review view' },
] as const;
export type VisualStepID = typeof VISUAL_STEPS[number]['id'];
export type VisualTestConfig = {
  schemaVersion: 1;
  projectID: string;
  bookPositions: number[];
  widths: number[];
  steps: Record<VisualStepID, { enabled: boolean; snapshot: boolean }>;
};

/** Shared by the editor, API and runner. Reject unknown fields rather than silently ignoring them. */
export function parseVisualConfig(value: unknown): VisualTestConfig {
  const object = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
  if (!object(value) || Object.keys(value).sort().join() !== 'bookPositions,projectID,schemaVersion,steps,widths' || value.schemaVersion !== 1) {
    throw new Error('Expected a version 1 visual test configuration.');
  }
  if (typeof value.projectID !== 'string' || !/^[a-zA-Z0-9]{10}$/.test(value.projectID)) throw new Error('Project ID must contain 10 letters or digits.');
  if (!Array.isArray(value.widths) || value.widths.length < 1 || value.widths.length > 2 || value.widths.some(w => w !== 375 && w !== 1280) || new Set(value.widths).size !== value.widths.length) throw new Error('Select mobile, desktop, or both widths.');
  if (!Array.isArray(value.bookPositions) || value.bookPositions.length < 1 || value.bookPositions.length > 5 || value.bookPositions.some(p => !Number.isInteger(p) || p < 1 || p > 50) || new Set(value.bookPositions).size !== value.bookPositions.length) throw new Error('Choose 1–5 distinct book positions between 1 and 50.');
  if (!object(value.steps) || Object.keys(value.steps).sort().join() !== VISUAL_STEPS.map(s => s.id).sort().join()) throw new Error('The configured steps do not match this version of the runner.');
  for (const step of Object.values(value.steps)) {
    if (!object(step) || Object.keys(step).sort().join() !== 'enabled,snapshot' || typeof step.enabled !== 'boolean' || typeof step.snapshot !== 'boolean') throw new Error('Each step needs enabled and snapshot settings.');
  }
  return JSON.parse(JSON.stringify(value)) as VisualTestConfig;
}

export const defaultVisualConfig = (): VisualTestConfig => parseVisualConfig(defaults);
export function stepEnabled(config: VisualTestConfig, id: VisualStepID): boolean {
  const step = VISUAL_STEPS.find(s => s.id === id)!;
  return config.steps[id].enabled && (!('parent' in step) || stepEnabled(config, step.parent));
}
export function snapshotEnabled(config: VisualTestConfig, id: VisualStepID): boolean {
  return stepEnabled(config, id) && config.steps[id].snapshot;
}
export function captureCount(config: VisualTestConfig): number {
  return VISUAL_STEPS.filter(s => 'snapshot' in s && snapshotEnabled(config, s.id))
    .reduce((n, s) => n + (s.id.startsWith('books.') ? config.bookPositions.length : 1), 0);
}
