/**
 * Detects mobile and tablet devices (iPhone, iPad, Android phones & tablets)
 * so Canyon Ride serves a fast-loading, fast-shader-compiling TBDR-friendly profile.
 *
 * URL query overrides:
 *   ?quality=mobile or ?mobile=1 -> force lightweight mobile profile (also useful for desktop testing)
 *   ?quality=high   or ?mobile=0 -> force full desktop ultra profile
 */
export function detectMobileLiteMode(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const params = new URLSearchParams(window.location.search);
    const quality = params.get('quality')?.toLowerCase();
    const mobileParam = params.get('mobile')?.toLowerCase();
    if (
      quality === 'mobile' ||
      quality === 'lite' ||
      quality === 'low' ||
      mobileParam === '1' ||
      mobileParam === 'true'
    ) {
      return true;
    }
    if (
      quality === 'high' ||
      quality === 'ultra' ||
      quality === 'desktop' ||
      mobileParam === '0' ||
      mobileParam === 'false'
    ) {
      return false;
    }
  } catch {
    // ignore URL parse issues
  }

  const ua = typeof navigator !== 'undefined' ? navigator.userAgent || '' : '';
  if (/iPhone|iPod|Android.+Mobile|Windows Phone|Mobile Safari/i.test(ua)) {
    return true;
  }

  const maxTouch = typeof navigator !== 'undefined' ? navigator.maxTouchPoints ?? 0 : 0;
  const isIpadOs = /Macintosh/i.test(ua) && maxTouch > 1;
  const isAndroidTablet = /Android/i.test(ua);
  if (isIpadOs || isAndroidTablet) {
    return true;
  }

  const isCoarsePointer =
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(pointer: coarse)').matches &&
    maxTouch > 0;
  const minScreenSide = Math.min(window.screen?.width || 9999, window.screen?.height || 9999);
  return isCoarsePointer && minScreenSide <= 1024;
}

export const IS_MOBILE_LITE = detectMobileLiteMode();
