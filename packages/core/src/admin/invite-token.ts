import { randomHex, sha256Hex } from '../util.ts';

/** Cookie that carries an invite token from /signup into Better Auth's sign-up hooks. */
export const INVITE_COOKIE = 'mab_invite';

export const newInviteToken = (): string => randomHex(24);

export const hashInviteToken = (token: string): Promise<string> => sha256Hex(token);

export const isWellFormedInviteToken = (token: string): boolean => /^[0-9a-f]{48}$/.test(token);
