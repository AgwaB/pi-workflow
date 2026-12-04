import { homedir } from 'node:os';
import { join } from 'node:path';

/** External analysis inputs, consumed read-only by the local 07h tooling and offline tests. */
export const CODE_TOOLS_07H_ROOT = process.env.CODE_TOOLS_07H_ROOT || join(homedir(), 'pi/pi-workflow-analyze',
  'reports/analysis/hard-tasks-20261111/code-python-07h-claude-v1');
