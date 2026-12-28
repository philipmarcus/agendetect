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

  // MCP subdomain routing: mcp.agendetect.com/ or mcp.agendetect.com/mcp -> /api/mcp
  if (host.startsWith('mcp.') && (pathname === '/' || pathname === '/mcp')) {
    const mcpUrl = request.nextUrl.clone();
    mcpUrl.pathname = '/api/mcp';
    return NextResponse.rewrite(mcpUrl);
  }

  // Console subdomain routing: app.agendetect.com/ -> /dashboard
  if (host.startsWith('app.') && pathname === '/') {
    const appUrl = request.nextUrl.clone();
    appUrl.pathname = '/dashboard';
    return NextResponse.rewrite(appUrl);
  }

  // Legacy demo subdomain routing if visited
  if (host.startsWith('demo.') && pathname === '/') {
    const demoUrl = request.nextUrl.clone();
    demoUrl.pathname = '/demo-store';
    return NextResponse.rewrite(demoUrl);
  }

  return NextResponse.next();
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.svg|_ag/agent-guard.js).*)'],
};
