import { useEffect, useState, type ImgHTMLAttributes } from 'react';
import { getAccessToken } from './authBridge.js';

type PrivateMediaImageProps = Omit<ImgHTMLAttributes<HTMLImageElement>, 'src'> & { src?: string | null };

function safeMediaPath(source: string): string | null {
  try {
    const url = new URL(source, window.location.origin);
    if (url.origin !== window.location.origin || !url.pathname.startsWith('/api/public/media/')) return null;
    return `${url.pathname}${url.search}`;
  } catch {
    return null;
  }
}

export function PrivateMediaImage({ src, ...imageProps }: PrivateMediaImageProps) {
  const [objectUrl, setObjectUrl] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    let createdUrl: string | null = null;
    setObjectUrl(null);

    const path = src ? safeMediaPath(src) : null;
    if (path) {
      void (async () => {
        try {
          const token = await getAccessToken();
          if (!token || !active) return;
          const response = await fetch(path, {
            headers: { Authorization: `Bearer ${token}` },
            credentials: 'same-origin',
            cache: 'no-store',
          });
          if (!response.ok) return;
          const image = await response.blob();
          if (!image.type.startsWith('image/')) return;
          createdUrl = URL.createObjectURL(image);
          if (active) setObjectUrl(createdUrl);
          else URL.revokeObjectURL(createdUrl);
        } catch {
          // A missing session or unreadable image stays hidden rather than using a public URL.
        }
      })();
    }

    return () => {
      active = false;
      if (createdUrl) URL.revokeObjectURL(createdUrl);
    };
  }, [src]);

  if (!src || !objectUrl) return null;
  return <img {...imageProps} src={objectUrl} />;
}