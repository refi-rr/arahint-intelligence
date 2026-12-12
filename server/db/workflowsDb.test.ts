import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import {
  countWorkflowExecutionsForUser,
  createWorkflowRecord,
  deleteWorkflowRecord,
  ensureWorkflowsSchema,
  getWorkflowExecutionByIdForUser,
  listWorkflowExecutionsSummaryForUser,
  listWorkflowSummariesForUser,
  listWorkflows,
  recordWorkflowExecution,
} from './workflowsDb.ts';

test('strict per-user workflow and execution isolation across admin and non-admin users', () => {
  ensureWorkflowsSchema();

  const tag = crypto.randomBytes(4).toString('hex');
  const adminId = `test_admin_${tag}`;
  const userAId = `test_user_a_${tag}`;
  const userBId = `test_user_b_${tag}`;
  const sharedTenantId = null;

  const createdIds: string[] = [];

  try {
    const adminWf = createWorkflowRecord({
      ownerId: adminId,
      tenantId: sharedTenantId,
      name: `Admin Private Flow ${tag}`,
      status: 'active',
      nodes: [
        {
          id: 'n1',
          type: 'manual_trigger',
          label: 'Trigger',
          position: { x: 40, y: 80 },
          config: {},
        },
        {
          id: 'n2',
          type: 'respond_output',
          label: 'Respond',
          position: { x: 320, y: 80 },
          config: {},
        },
      ],
      edges: [{ id: 'e1', source: 'n1', sourceHandle: 'main', target: 'n2' }],
    });
    createdIds.push(adminWf.id);

    const userAWf = createWorkflowRecord({
      ownerId: userAId,
      tenantId: sharedTenantId,
      name: `User A Private Flow ${tag}`,
      status: 'draft',
      nodes: [
        {
          id: 'n1',
          type: 'manual_trigger',
          label: 'Trigger',
          position: { x: 40, y: 80 },
          config: {},
        },
      ],
      edges: [],
    });
    createdIds.push(userAWf.id);

    const now = new Date().toISOString();
    const adminExec = recordWorkflowExecution({
      workflowId: adminWf.id,
      workflowName: adminWf.name,
      triggeredBy: 'Admin',
      triggerMode: 'manual',
      status: 'success',
      input: { secret: 'admin-only-input' },
      output: { ok: true },
      nodeRuns: [
        {
          nodeId: 'n1',
          nodeLabel: 'Trigger',
          nodeType: 'manual_trigger',
          status: 'success',
          durationMs: 2,
          input: {},
          output: { secret: 'admin-only' },
        },
      ],
      errorMessage: null,
      durationMs: 12,
      startedAt: now,
      finishedAt: now,
    });

    const userAExec = recordWorkflowExecution({
      workflowId: userAWf.id,
      workflowName: userAWf.name,
      triggeredBy: 'User A',
      triggerMode: 'manual',
      status: 'success',
      input: { secret: 'user-a-input' },
      output: { ok: true },
      nodeRuns: [],
      errorMessage: null,
      durationMs: 8,
      startedAt: now,
      finishedAt: now,
    });

    // 1. Admin sees ONLY Admin's own workflow (never User A's)
    const adminList = listWorkflows({ id: adminId, role: 'admin', tenantId: sharedTenantId });
    assert.deepEqual(
      adminList.map((w) => w.id),
      [adminWf.id]
    );

    // 2. User A sees ONLY User A's own workflow (never Admin's)
    const userAList = listWorkflows({ id: userAId, role: 'user', tenantId: sharedTenantId });
    assert.deepEqual(
      userAList.map((w) => w.id),
      [userAWf.id]
    );

    // 3. User B sees 0 workflows
    const userBSummaries = listWorkflowSummariesForUser(userBId);
    assert.equal(userBSummaries.length, 0);
    assert.equal(countWorkflowExecutionsForUser(userBId), 0);

    // 4. Lightweight summary omits nodes/edges and returns accurate counts
    const adminSummaries = listWorkflowSummariesForUser(adminId);
    assert.equal(adminSummaries.length, 1);
    assert.equal(adminSummaries[0].nodeCount, 2);
    assert.equal(adminSummaries[0].executionCount, 1);
    assert.equal('nodes' in adminSummaries[0], false);
    assert.equal('edges' in adminSummaries[0], false);

    // 5. Execution summaries are strictly owner-scoped and omit heavy JSON fields
    const adminExecSummaries = listWorkflowExecutionsSummaryForUser(adminId);
    assert.deepEqual(
      adminExecSummaries.map((e) => e.id),
      [adminExec.id]
    );
    assert.equal('nodeRuns' in adminExecSummaries[0], false);
    assert.equal('input' in adminExecSummaries[0], false);

    const userAExecSummaries = listWorkflowExecutionsSummaryForUser(userAId);
    assert.deepEqual(
      userAExecSummaries.map((e) => e.id),
      [userAExec.id]
    );

    // 6. Single execution detail fetch blocks cross-user access (even for admin)
    assert.equal(getWorkflowExecutionByIdForUser(userAExec.id, adminId), null);
    assert.equal(getWorkflowExecutionByIdForUser(adminExec.id, userAId), null);
    assert.equal(getWorkflowExecutionByIdForUser(adminExec.id, adminId)?.id, adminExec.id);
    assert.equal(getWorkflowExecutionByIdForUser(adminExec.id, adminId)?.nodeRuns.length, 1);
  } finally {
    for (const id of createdIds) {
      deleteWorkflowRecord(id);
    }
  }
});
