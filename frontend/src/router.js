import { useEffect, useState } from 'react';

export function normalizePathname(pathname) {
  if (!pathname || pathname === '/') return '/';
  return pathname.replace(/\/+$/, '') || '/';
}

export function navigate(to, { replace = false } = {}) {
  const target = to.startsWith('/') ? to : `/${to}`;
  const [beforeHash, hash] = target.split('#');
  const [rawPath, search] = beforeHash.split('?');
  const nextPath = normalizePathname(rawPath);
  const withSearch = search ? `${nextPath}?${search}` : nextPath;
  const fullUrl = hash ? `${withSearch}#${hash}` : withSearch;

  if (
    normalizePathname(window.location.pathname) !== nextPath ||
    (search && window.location.search !== `?${search}`) ||
    replace
  ) {
    if (replace) {
      window.history.replaceState({}, '', fullUrl);
    } else {
      window.history.pushState({}, '', fullUrl);
    }
    window.dispatchEvent(new PopStateEvent('popstate'));
  }

  if (hash) {
    requestAnimationFrame(() => {
      const el = document.getElementById(hash);
      if (el) el.scrollIntoView({ behavior: 'smooth' });
    });
  } else {
    window.scrollTo(0, 0);
  }
}

export function usePathname() {
  const [pathname, setPathname] = useState(() =>
    normalizePathname(window.location.pathname)
  );

  useEffect(() => {
    const onPopState = () => {
      setPathname(normalizePathname(window.location.pathname));
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  return pathname;
}
