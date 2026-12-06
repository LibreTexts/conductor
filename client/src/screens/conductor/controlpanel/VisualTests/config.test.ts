import { describe, expect, it } from 'vitest';
import { defaultVisualConfig, parseVisualConfig, snapshotEnabled, stepEnabled, captureCount } from '../../../../../../shared/visual-test-config';

describe('visual configuration contracts', () => {
  it('keeps child execution when only its parent snapshot is disabled', () => {
    const config = defaultVisualConfig();
    config.steps['projects.detail'].snapshot = false;
    expect(snapshotEnabled(config, 'projects.detail')).toBe(false);
    expect(stepEnabled(config, 'projects.detail.properties')).toBe(true);
    config.steps.projects.enabled = false;
    expect(stepEnabled(config, 'projects.detail.properties')).toBe(false);
    config.steps.projects.enabled = true;
    expect(snapshotEnabled(config, 'projects.detail.properties')).toBe(true);
  });
  it('rejects unknown actions, invalid widths and injected project paths', () => {
    for (const patch of [{ widths: [] }, { widths: [375, 375] }, { projectID: '../project' }, { schemaVersion: 2 }, { steps: {} }, { arbitraryCommand: 'run something' }]) {
      expect(() => parseVisualConfig({ ...defaultVisualConfig(), ...patch })).toThrow();
    }
  });
  it('round trips and counts only the selected snapshots', () => {
    const config = defaultVisualConfig();
    expect(parseVisualConfig(JSON.parse(JSON.stringify(config)))).toEqual(config);
    for (const step of Object.values(config.steps)) step.snapshot = false;
    expect(captureCount(config)).toBe(0);
    config.steps['books.detail'].snapshot = true;
    expect(captureCount(config)).toBe(3);
  });
});
