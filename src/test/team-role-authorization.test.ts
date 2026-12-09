import { describe, expect, it } from 'vitest';
import { mayGrantManagementRole } from '../server/api/team.server';

describe('management-role assignment', () => {
  it('only lets the owner promote a non-manager to management', () => {
    expect(mayGrantManagementRole(false, 'kids_cashier', 'management')).toBe(false);
    expect(mayGrantManagementRole(true, 'kids_cashier', 'management')).toBe(true);
    expect(mayGrantManagementRole(false, 'management', 'management')).toBe(true);
    expect(mayGrantManagementRole(false, 'kids_cashier', 'kids_cashier')).toBe(true);
  });
});