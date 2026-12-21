import type { Check } from '../contract-engine';
import { verifyL1 } from './l1';
import { verifyL2 } from './l2';
import { verifyL3 } from './l3';
import { verifyL4 } from './l4';

export type { Check };

export const VERIFY_LEVELS = ['L1', 'L2', 'L3', 'L4'] as const;
export type VerifyLevel = (typeof VERIFY_LEVELS)[number];

export interface VerifyArgs {
  target?: string;
  contract?: string;
  task?: string;
  vars?: string;
}

/**
 * 统一验证入口：按层级调度到对应实现。
 * 供外部工具（oh_verify）与将来 dispatch(complete) 门禁复用。
 */
export async function verify(level: VerifyLevel, args: VerifyArgs, worktree: string): Promise<Check[]> {
  switch (level) {
    case 'L1':
      return verifyL1(args, worktree);
    case 'L2':
      return verifyL2(args, worktree);
    case 'L3':
      return verifyL3(args, worktree);
    case 'L4':
      return verifyL4(args, worktree);
    default:
      throw new Error(`未知验证层级: ${level}(合法值: ${VERIFY_LEVELS.join('/')})`);
  }
}
