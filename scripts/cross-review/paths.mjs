// Where this program keeps its own files, and where Claude Code keeps the person's settings.
import os from 'node:os';
import path from 'node:path';
export const HOME = process.env.TRAIL_HOME || path.join(os.homedir(), '.orgx', 'trail');
export const settingsPath = () => process.env.TRAIL_CLAUDE_SETTINGS || path.join(os.homedir(), '.claude', 'settings.json');
