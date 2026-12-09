import { randomInt } from 'node:crypto';

// 6 caracteres sem I, O, 0, 1 (evita confusão visual). randomInt é CSPRNG, Math.random não.
const INVITE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function generateInviteCode(): string {
  let code = '';
  for (let i = 0; i < 6; i++) {
    code += INVITE_CHARS.charAt(randomInt(INVITE_CHARS.length));
  }
  return code;
}
