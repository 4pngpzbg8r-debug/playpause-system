import { describe, expect, it } from 'vitest';
import { isValidMediaObjectKey } from '../server/api/storage.server';

describe('private media key validation', () => {
  it('accepts only generated menu and inventory photo keys', () => {
    expect(isValidMediaObjectKey('playpause/menu/550e8400-e29b-41d4-a716-446655440000.png')).toBe(true);
    expect(isValidMediaObjectKey('playpause/inventory/550e8400-e29b-41d4-a716-446655440000.webp')).toBe(true);
    expect(isValidMediaObjectKey('playpause/private/550e8400-e29b-41d4-a716-446655440000.png')).toBe(false);
    expect(isValidMediaObjectKey('playpause/menu/../../secrets.png')).toBe(false);
  });
});