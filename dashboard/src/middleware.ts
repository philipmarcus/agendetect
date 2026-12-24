import { NextResponse, type NextRequest } from 'next/server';

export function middleware(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  const rawHost =
    request.headers.get('x-forwarded-host') ||
    request.headers.get('host') ||
    '';
  const host = rawHost.toLowerCase().split(':')[0];

  // Canonical www -> apex 308 redirect
  if (host.startsWith('www.')) {
    const bareDomain = host.replace(/^www\./, '') || 'agendetect.com';
    return NextResponse.redirect(`https://${bareDomain}${pathname}${search}`, 308);
  }

  const isDemoStorePath =
    pathname === '/demo-store' || (host.startsWith('demo.') && pathname === '/');

  if (isDemoStorePath) {
    const formatParam = (request.nextUrl.searchParams.get('format') || '').toLowerCase();
    const acceptHeader = (request.headers.get('accept') || '').toLowerCase();
    const agMode = (request.headers.get('x-agendetect-mode') || '').toLowerCase();

    if (
      formatParam === 'lite' ||
      formatParam === 'markdown' ||
      acceptHeader.includes('text/markdown') ||
      agMode === 'lite'
    ) {
      const liteUrl = request.nextUrl.clone();
      liteUrl.pathname = '/api/demo-lite';
      return NextResponse.rewrite(liteUrl);
    }
  }

  // Subdomain routing on agendetect.com
  if (host.startsWith('demo.') && pathname === '/') {
    const demoUrl = request.nextUrl.clone();
    demoUrl.pathname = '/demo-store';
    return NextResponse.rewrite(demoUrl);
  }

  if (host.startsWith('app.') && pathname === '/') {
    const appUrl = request.nextUrl.clone();
    appUrl.pathname = '/dashboard';
    return NextResponse.rewrite(appUrl);
  }

  return NextResponse.next();
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.svg|_ag/agent-guard.js).*)'],
};
