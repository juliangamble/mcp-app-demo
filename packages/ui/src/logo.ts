import logoSvg from '../../../assets/logo.svg?raw';

/**
 * The placeholder logo, inlined as markup (not an <img>), so it needs no CSP allowance and its
 * wordmark can follow the host theme (`currentColor`, and `.logo-sub` in styles.css).
 */
export const LOGO_SVG = logoSvg
  .replace(/<\?xml[^>]*\?>/, '')
  .replaceAll('fill="#14302E"', 'fill="currentColor"')
  // "GROUP" is brand teal, too dark on a dark background: let CSS pick the theme's teal.
  .replace('fill="#0E5E5A">GROUP', 'class="logo-sub" fill="#0E5E5A">GROUP');
