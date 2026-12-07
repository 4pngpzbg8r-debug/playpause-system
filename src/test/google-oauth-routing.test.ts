import { describe, expect, it } from 'vitest';

import { usesLovableOAuthBroker } from '../client/authBridge.js';

describe('Google OAuth routing', () => {
  it('uses the Lovable broker only on supported Lovable preview hosts', () => {
    expect(usesLovableOAuthBroker('id-preview-123.lovableproject.com')).toBe(true);
    expect(usesLovableOAuthBroker('playpause-system.lovable.app')).toBe(true);
    expect(usesLovableOAuthBroker('turbo-enigma.app.github.dev')).toBe(false);
    expect(usesLovableOAuthBroker('localhost')).toBe(false);
  });
});
