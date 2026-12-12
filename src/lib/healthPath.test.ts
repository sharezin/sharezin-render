import { describe, expect, it } from 'vitest';
import { isHealthProbePath } from './healthPath.js';

describe('isHealthProbePath', () => {
  it('reconhece liveness e readiness', () => {
    expect(isHealthProbePath('/health')).toBe(true);
    expect(isHealthProbePath('/health/ready')).toBe(true);
    expect(isHealthProbePath('/health/ready?x=1')).toBe(true);
  });

  it('não silencia rotas de API', () => {
    expect(isHealthProbePath('/api/receipts')).toBe(false);
    expect(isHealthProbePath('/healthcheck')).toBe(false);
  });
});
