import { NextRequest, NextResponse } from 'next/server';
import {
  recordMcpAudit,
  resolveApproval,
  rollbackAppTool,
} from '@/lib/hosting-store';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(request: NextRequest) {
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json(
      { ok: false, error: 'Invalid JSON request body' },
      { status: 400 }
    );
  }

  const action = typeof body.action === 'string' ? body.action.trim().toLowerCase() : '';

  if (action === 'rollback') {
    const projectSlug =
      typeof body.project_slug === 'string' ? body.project_slug.trim() : '';
    if (!projectSlug) {
      return NextResponse.json(
        { ok: false, error: 'Missing "project_slug" for rollback' },
        { status: 400 }
      );
    }

    const targetVersion =
      typeof body.target_version === 'string' ? body.target_version.trim() : undefined;
    const actor =
      typeof body.actor === 'string' && body.actor.trim()
        ? body.actor.trim()
        : 'Dashboard Operator';

    const result = await rollbackAppTool({
      project_slug: projectSlug,
      target_version: targetVersion,
      agent_name: actor,
    });

    await recordMcpAudit({
      method: 'dashboard/rollback',
      tool: 'rollback_app',
      agent_name: actor,
      project_slug: projectSlug,
      outcome: result.ok ? 'ok' : 'error',
      latency_ms: 24,
      summary: result.message,
    });

    return NextResponse.json(
      {
        ok: result.ok,
        message: result.message,
        request: null,
        app: result.app,
      },
      { status: result.ok ? 200 : 400 }
    );
  }

  const approvalId =
    typeof body.approval_id === 'string'
      ? body.approval_id.trim()
      : typeof body.id === 'string'
        ? body.id.trim()
        : '';

  const rawDecision =
    typeof body.decision === 'string' ? body.decision.trim().toLowerCase() : '';
  const decision: 'approved' | 'rejected' | null =
    rawDecision === 'approved' || rawDecision === 'approve'
      ? 'approved'
      : rawDecision === 'rejected' || rawDecision === 'reject'
        ? 'rejected'
        : null;

  if (!approvalId || !decision) {
    return NextResponse.json(
      {
        ok: false,
        error: 'Required fields: approval_id and decision ("approved" | "rejected")',
      },
      { status: 400 }
    );
  }

  const actor = typeof body.actor === 'string' ? body.actor.trim() : undefined;
  const { request: resolvedRequest, app } = await resolveApproval(approvalId, decision, actor);

  if (!resolvedRequest) {
    return NextResponse.json(
      { ok: false, error: `Approval request "${approvalId}" not found` },
      { status: 404 }
    );
  }

  return NextResponse.json({
    ok: true,
    request: resolvedRequest,
    app: app ?? null,
  });
}
