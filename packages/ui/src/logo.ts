import logoSvg from '../../../assets/logo.svg?raw';

/**
 * The placeholder logo, inlined as markup (not an <img>), so it needs no CSP allowance and its
 * dark wordmark can follow the host theme via `currentColor`.
 */
export const LOGO_SVG = logoSvg
  .replace(/<\?xml[^>]*\?>/, '')
  .replaceAll('fill="#14302E"', 'fill="currentColor"');
