import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach } from 'vitest';

let originalDshHome: string | undefined;
let isolatedDshHome: string | null = null;

beforeEach(() => {
  originalDshHome = process.env.DSH_HOME;
  isolatedDshHome = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-test-home-'));
  process.env.DSH_HOME = isolatedDshHome;
});

afterEach(() => {
  if (originalDshHome === undefined) {
    delete process.env.DSH_HOME;
  } else {
    process.env.DSH_HOME = originalDshHome;
  }
  if (isolatedDshHome) {
    try {
      fs.rmSync(isolatedDshHome, { recursive: true, force: true });
    } catch {
      // ignore cleanup errors on Windows
    }
    isolatedDshHome = null;
  }
});
