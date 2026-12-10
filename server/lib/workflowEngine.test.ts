import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateCondition,
  executeWorkflowGraph,
  resolveTemplates,
  topologicalSortNodes,
} from './workflowEngine.ts';
import type { WorkflowEdge, WorkflowNode } from '../types.ts';

test('resolveTemplates interpolates $json, $trigger, and $node expressions cleanly', () => {
  const ctx = {
    json: { user: { name: 'Rina', tier: 'enterprise' }, count: 3 },
    trigger: { channel: 'webhook', secret: false },
    nodesByLabel: {
      'PII Mask': { maskedText: 'Contact [EMAIL_REDACTED]', redactionCount: 1 },
    },
    nodesById: {
      n2: { maskedText: 'Contact [EMAIL_REDACTED]', redactionCount: 1 },
    },
  };

  assert.equal(
    resolveTemplates('Hello {{$json.user.name}} ({{$trigger.channel}})', ctx),
    'Hello Rina (webhook)'
  );
  assert.equal(resolveTemplates('{{$json.count}}', ctx), 3);
  assert.equal(
    resolveTemplates('Clean: {{$node["PII Mask"].json.maskedText}}', ctx),
    'Clean: Contact [EMAIL_REDACTED]'
  );
});

test('evaluateCondition handles equals, contains, numeric, and regex operators', () => {
  assert.equal(evaluateCondition('Urgent', 'equals', 'urgent'), true);
  assert.equal(evaluateCondition('Server outage in Jakarta', 'contains', 'outage'), true);
  assert.equal(evaluateCondition(42, 'greater_than', 10), true);
  assert.equal(evaluateCondition('EMP-4821', 'regex', '^EMP-\\d{4}$'), true);
  assert.equal(evaluateCondition('', 'is_empty', ''), true);
});

test('topologicalSortNodes detects cycles and throws a clear error', () => {
  const nodes: WorkflowNode[] = [
    { id: 'a', type: 'manual_trigger', label: 'Start', position: { x: 0, y: 0 }, config: {} },
    { id: 'b', type: 'set_fields', label: 'Step B', position: { x: 200, y: 0 }, config: {} },
  ];
  const edges: WorkflowEdge[] = [
    { id: 'e1', source: 'a', sourceHandle: 'main', target: 'b' },
    { id: 'e2', source: 'b', sourceHandle: 'main', target: 'a' },
  ];
  assert.throws(() => topologicalSortNodes(nodes, edges), /cycle/i);
});

test('executeWorkflowGraph prunes unchosen IF branch and runs isolated Python 3 node', async () => {
  const nodes: WorkflowNode[] = [
    {
      id: 'n1',
      type: 'webhook_trigger',
      label: 'Webhook Trigger',
      position: { x: 40, y: 120 },
      config: {},
    },
    {
      id: 'n2',
      type: 'if_condition',
      label: 'Is Urgent?',
      position: { x: 300, y: 120 },
      config: { leftValue: '{{$json.priority}}', operator: 'equals', rightValue: 'urgent' },
    },
    {
      id: 'n3',
      type: 'python_code',
      label: 'Python Escalation',
      position: { x: 580, y: 40 },
      config: {
        pythonCode:
          'result = {"escalated": True, "ticket_code": f"P0-{len(str(data.get(\'message\', \'\')))}"}',
      },
    },
    {
      id: 'n4',
      type: 'set_fields',
      label: 'Standard Queue',
      position: { x: 580, y: 220 },
      config: { fields: { escalated: false, queue: 'standard' } },
    },
    {
      id: 'n5',
      type: 'respond_output',
      label: 'Respond JSON',
      position: { x: 860, y: 120 },
      config: {
        statusCode: 200,
        responseJson:
          '{"ok": true, "escalated": "{{$json.escalated}}", "ticket": "{{$json.ticket_code}}"}',
      },
    },
  ];

  const edges: WorkflowEdge[] = [
    { id: 'e1', source: 'n1', sourceHandle: 'main', target: 'n2' },
    { id: 'e2', source: 'n2', sourceHandle: 'true', target: 'n3' },
    { id: 'e3', source: 'n2', sourceHandle: 'false', target: 'n4' },
    { id: 'e4', source: 'n3', sourceHandle: 'main', target: 'n5' },
    { id: 'e5', source: 'n4', sourceHandle: 'main', target: 'n5' },
  ];

  const run = await executeWorkflowGraph({
    nodes,
    edges,
    triggerInput: { priority: 'urgent', message: 'Database latency spike' },
    adapters: {},
  });

  assert.equal(run.status, 'success');
  assert.equal(run.output.escalated, true);
  assert.equal(run.output.ticket, 'P0-22');

  const standardRun = run.nodeRuns.find((r) => r.nodeId === 'n4');
  assert.equal(standardRun?.status, 'skipped');
  const pythonRun = run.nodeRuns.find((r) => r.nodeId === 'n3');
  assert.equal(pythonRun?.status, 'success');
});
