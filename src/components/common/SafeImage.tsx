import React, { useState } from 'react';
import { ImageIcon, User } from 'lucide-react';

/**
 * SafeImage — every photo in MemoryBridge goes through this component.
 *
 * - Missing / empty / broken src never shows a blank box or a broken-image icon:
 *   it renders a soft warm gradient with an icon (and the initial for people).
 * - Always has alt text, lazy loading, async decoding and object-fit: cover,
 *   so photos fill their frame on both mobile and desktop.
 */
type SafeImageProps = Omit<React.ImgHTMLAttributes<HTMLImageElement>, 'src' | 'alt'> & {
  src?: string | null;
  alt: string;
  /** 'avatar' shows the person's initial in the fallback; 'photo' shows an image icon. */
  variant?: 'photo' | 'avatar';
};

const FALLBACK_GRADIENTS = [
  'linear-gradient(135deg, #FDEBD0 0%, #F5CBA7 55%, #EDBB99 100%)',
  'linear-gradient(135deg, #FDEDEC 0%, #F5B7B1 55%, #E8DAEF 100%)',
  'linear-gradient(135deg, #E8F6F3 0%, #A9DFBF 55%, #D4EFDF 100%)',
  'linear-gradient(135deg, #EBF5FB 0%, #AED6F1 55%, #D6EAF8 100%)',
  'linear-gradient(135deg, #FEF9E7 0%, #F9E79F 55%, #FAD7A0 100%)'
];

function pickGradient(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) hash = (hash * 31 + seed.charCodeAt(i)) | 0;
  return FALLBACK_GRADIENTS[Math.abs(hash) % FALLBACK_GRADIENTS.length];
}

/** Paths that are known not to exist or are placeholders from the old mock data. */
function isUsable(src?: string | null): src is string {
  if (!src) return false;
  const trimmed = src.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('mock-read://') || trimmed.startsWith('/placeholders/')) return false;
  return true;
}

export const SafeImage: React.FC<SafeImageProps> = ({
  src,
  alt,
  className = '',
  variant = 'photo',
  style,
  ...rest
}) => {
  // Remember which src failed: a new src automatically gets a fresh attempt.
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const failed = !!src && failedSrc === src;

  if (!isUsable(src) || failed) {
    const initial = alt?.trim()?.charAt(0)?.toUpperCase() || '';
    return (
      <div
        role="img"
        aria-label={alt}
        className={`${className} flex items-center justify-center overflow-hidden`}
        style={{ background: pickGradient(alt || 'memorybridge'), ...style }}
      >
        {variant === 'avatar' ? (
          initial ? (
            <span className="font-serif font-bold text-[#B8431A]/80 text-2xl select-none">{initial}</span>
          ) : (
            <User className="w-1/3 h-1/3 text-[#B8431A]/60" aria-hidden="true" />
          )
        ) : (
          <ImageIcon className="w-10 h-10 max-w-[40%] max-h-[40%] text-[#B8431A]/50" aria-hidden="true" />
        )}
      </div>
    );
  }

  return (
    <img
      src={src}
      alt={alt}
      loading="lazy"
      decoding="async"
      onError={() => setFailedSrc(src)}
      className={`${className} ${className.includes('object-') ? '' : 'object-cover'}`.trim()}
      style={style}
      {...rest}
    />
  );
};

export default SafeImage;
