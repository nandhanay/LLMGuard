import './Logo.css';

const LOGO_ASPECT = 304 / 320;

export default function Logo({
  size = 32,
  className = '',
  alt = 'LLMGuard logo',
  showWordmark = false,
}) {
  const width = Math.round(size * LOGO_ASPECT);
  const sizeClass = size <= 48 ? 'logo-mark--sm' : 'logo-mark--lg';

  return (
    <span className={`logo-root ${className}`.trim()}>
      <span className={`logo-mark ${sizeClass}`}>
        <picture className="logo-picture">
          <source
            srcSet="/brand/logo.webp 1x, /brand/logo@2x.webp 2x"
            type="image/webp"
          />
          <img
            src="/brand/logo.png"
            srcSet="/brand/logo.png 1x, /brand/logo@2x.png 2x"
            width={width}
            height={size}
            alt={alt}
            loading="eager"
            decoding="async"
            className="logo-img"
          />
        </picture>
      </span>
      {showWordmark && <span className="logo-wordmark">LLMGuard</span>}
    </span>
  );
}
