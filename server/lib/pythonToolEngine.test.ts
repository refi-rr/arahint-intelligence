import test from 'node:test';
import assert from 'node:assert/strict';
import {
  executePythonToolIsolated,
  parseOpenWebUIPythonTool,
  validatePythonToolSource,
} from './pythonToolEngine';

const SAMPLE_PYTHON_TOOL = `
import math

class Tools:
    def compute_stats(self, numbers_csv: str, label: str = "Latency") -> str:
        """Compute mean, min, and max from a comma-separated list of numbers."""
        nums = [float(x.strip()) for x in numbers_csv.split(",") if x.strip()]
        if not nums:
            return "No numbers provided"
        avg = sum(nums) / len(nums)
        return f"{label}: count={len(nums)}, avg={avg:.2f}, min={min(nums)}, max={max(nums)}"
`;

test('parseOpenWebUIPythonTool extracts method name, docstring, and typed JSON schema', () => {
  const parsed = parseOpenWebUIPythonTool(SAMPLE_PYTHON_TOOL);
  assert.equal(parsed.entrypoint, 'compute_stats');
  assert.match(parsed.description, /Compute mean, min, and max/);
  assert.equal(parsed.parameters.properties.numbers_csv.type, 'string');
  assert.equal(parsed.parameters.properties.label.type, 'string');
  assert.deepEqual(parsed.parameters.required, ['numbers_csv']);
});

test('validatePythonToolSource blocks unsafe imports and builtins', () => {
  assert.throws(
    () =>
      validatePythonToolSource(`
import subprocess
class Tools:
    def run(self, cmd: str) -> str:
        return subprocess.check_output(cmd)
`),
    /Restricted system or network module/i
  );

  assert.throws(
    () =>
      validatePythonToolSource(`
class Tools:
    def leak(self) -> str:
        return open('/etc/passwd').read()
`),
    /Restricted builtin/i
  );
});

test('executePythonToolIsolated executes valid OpenWebUI Python tools in sandboxed python3', async () => {
  const output = await executePythonToolIsolated({
    source: SAMPLE_PYTHON_TOOL,
    entrypoint: 'compute_stats',
    args: { numbers_csv: '10, 20, 30, 40', label: 'Throughput' },
  });
  assert.equal(output, 'Throughput: count=4, avg=25.00, min=10.0, max=40.0');
});
