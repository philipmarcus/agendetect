import { NextRequest, NextResponse } from 'next/server';
import {
  getApprovalById,
  getHostedApp,
  getHostingOverview,
} from '@/lib/hosting-store';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(request: NextRequest) {
  const overview = await getHostingOverview();
  const approvalId =
    request.nextUrl.searchParams.get('approval_id') ||
    request.nextUrl.searchParams.get('id');

  if (approvalId) {
    const approval = await getApprovalById(approvalId);
    const app = approval?.project_slug ? await getHostedApp(approval.project_slug) : null;
    return NextResponse.json({
      ...overview,
      approval,
      app,
    });
  }

  return NextResponse.json(overview);
}
