import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';

const { getAccessToken } = vi.hoisted(() => ({ getAccessToken: vi.fn() }));

vi.mock('../client/authBridge.js', () => ({ getAccessToken }));

import { PrivateMediaImage } from '../client/PrivateMediaImage';

const fetchMock = vi.fn();
const createObjectUrl = vi.fn(() => 'blob:private-photo');
const revokeObjectUrl = vi.fn();

beforeEach(() => {
  getAccessToken.mockResolvedValue('staff-session-token');
  fetchMock.mockResolvedValue({ ok: true, blob: async () => new Blob(['image'], { type: 'image/png' }) });
  vi.stubGlobal('fetch', fetchMock);
  Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createObjectUrl });
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revokeObjectUrl });
});

afterEach(() => {
  vi.unstubAllGlobals();
  fetchMock.mockReset();
  getAccessToken.mockReset();
  createObjectUrl.mockClear();
  revokeObjectUrl.mockClear();
});

describe('private media display', () => {
  it('fetches stored photos with the signed-in staff token', async () => {
    const view = render(<PrivateMediaImage src="/api/public/media/playpause/menu/550e8400-e29b-41d4-a716-446655440000.png" alt="Menu item" />);

    await waitFor(() => expect(screen.getByAltText('Menu item')).toHaveAttribute('src', 'blob:private-photo'));
    expect(fetchMock).toHaveBeenCalledWith('/api/public/media/playpause/menu/550e8400-e29b-41d4-a716-446655440000.png', {
      headers: { Authorization: 'Bearer staff-session-token' },
      credentials: 'same-origin',
      cache: 'no-store',
    });

    view.unmount();
    expect(revokeObjectUrl).toHaveBeenCalledWith('blob:private-photo');
  });

  it('does not send the staff token to an external image URL', async () => {
    render(<PrivateMediaImage src="https://images.example.test/photo.png" alt="External image" />);
    await waitFor(() => expect(fetchMock).not.toHaveBeenCalled());
    expect(screen.queryByAltText('External image')).not.toBeInTheDocument();
  });
});