import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const knownVerdict = (value) => ['APPROVE', 'REQUEST_CHANGES'].includes(value) ? value : null;

/** Keep only rule and location metadata from a verdict that failed the exam. */
export function examVerdictDiagnostic(expected, result, files) {
  const approvedPaths = new Set(files);
  const findings = Array.isArray(result?.findings) ? result.findings : [];
  return {
    backend: 'local',
    kind: 'EXAM_VERDICT_MISMATCH',
    expected: knownVerdict(expected),
    actual: knownVerdict(result?.verdict),
    findings: findings.slice(0, 12).map((finding) => {
      const rule = typeof finding?.problem === 'string' ? /^Rule ([1-6]):/.exec(finding.problem)?.[1] : undefined;
      const file = typeof finding?.file === 'string' && approvedPaths.has(finding.file) ? finding.file : null;
      const line = finding?.line;
      const severity = finding?.severity;
      return {
        rule: rule ? Number(rule) : null,
        file,
        line: file && Number.isInteger(line) && line >= 1 && line <= 1_000_000 ? line : null,
        severity: severity === 'blocking' || severity === 'non-blocking' ? severity : null,
      };
    }),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [expected, verdictFile, allowedFiles] = process.argv.slice(2);
  const verdict = JSON.parse(readFileSync(verdictFile, 'utf8'));
  const files = readFileSync(allowedFiles, 'utf8').split('\n').filter(Boolean);
  process.stdout.write(`${JSON.stringify(examVerdictDiagnostic(expected, verdict, files))}\n`);
}
