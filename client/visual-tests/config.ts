import fs from 'node:fs';
import { defaultVisualConfig, parseVisualConfig, stepEnabled, snapshotEnabled, type VisualStepID } from '../../shared/visual-test-config';

// Config is loaded once per worker; never fetch a mutable server setting during a build.
export const visualConfig = process.env.VISUAL_CONFIG_JSON
  ? parseVisualConfig(JSON.parse(process.env.VISUAL_CONFIG_JSON))
  : process.env.VISUAL_CONFIG_PATH
    ? parseVisualConfig(JSON.parse(fs.readFileSync(process.env.VISUAL_CONFIG_PATH, 'utf8')))
    : defaultVisualConfig();
export const enabled = (id: VisualStepID) => stepEnabled(visualConfig, id);
export const captures = (id: VisualStepID) => snapshotEnabled(visualConfig, id);
