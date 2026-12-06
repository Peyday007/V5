import { existsSync, readFileSync, statSync } from 'node:fs';
import { carriesSecret, extractVerdict, STRICT_SCHEMA } from './merge-judge.mjs';

const apiKey = process.env.CODEX_API_KEY?.trim();
if (!apiKey) throw new Error('Set MERGE_JUDGE_CODEX_API_KEY in the production environment.');

const evidencePaths = [
  'case/pr.json',
  'case/diff.patch',
  'case/files.txt',
  'case/owner-registration.json',
  'trusted/CLAUDE.md',
];
const maxEvidenceBytes = 500_000;
if (existsSync('case/truncated.txt') ||
    evidencePaths.reduce((total, file) => total + statSync(file).size, 0) > maxEvidenceBytes) {
  throw new Error('Review evidence is incomplete or exceeds the model input budget.');
}
const evidence = Object.fromEntries(evidencePaths.map((file) => [file, readFileSync(file, 'utf8')]));
if (!evidence['case/diff.patch'].startsWith('diff --git ')) {
  throw new Error('GitHub did not return a usable PR diff.');
}

const response = await fetch('https://api.openai.com/v1/responses', {
  method: 'POST',
  redirect: 'error',
  signal: AbortSignal.timeout(240_000),
  headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
  body: JSON.stringify({
    model: 'gpt-5.4',
    store: false,
    instructions: readFileSync('trusted/docs/engineering-trial/MERGE-JUDGE-BRIEF.md', 'utf8'),
    input: JSON.stringify(evidence),
    max_output_tokens: 8000,
    text: { format: { type: 'json_schema', name: 'merge_judge_verdict', strict: true, schema: STRICT_SCHEMA } },
  }),
});
if (!response.ok) throw new Error(`OpenAI review request failed (HTTP ${response.status}).`);

const result = await response.json();
const answer = result.output?.flatMap((item) => item.type === 'message' ? item.content : []);
if (result.status !== 'completed' || answer?.length !== 1 || answer[0].type !== 'output_text') {
  throw new Error('OpenAI returned no complete verdict.');
}
const verdict = extractVerdict({ structured_output: JSON.parse(answer[0].text) });
const output = JSON.stringify(verdict);
if (verdict.verdict === 'ERROR' || carriesSecret(output, [apiKey])) {
  throw new Error('The verdict was malformed or contained a credential.');
}
process.stdout.write(output + '\n');
