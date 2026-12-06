import { existsSync, readFileSync, statSync } from 'node:fs';
import { carriesSecret, extractVerdict, STRICT_SCHEMA } from './merge-judge.mjs';

const apiKey = process.env.CODEX_API_KEY?.trim();
const modelsToken = process.env.GITHUB_MODELS_TOKEN?.trim();
const probe = process.argv.includes('--probe');
const format = { name: 'merge_judge_verdict', strict: true, schema: STRICT_SCHEMA };

async function infer(url, token, payload, provider) {
  const response = await fetch(url, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(240_000),
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!response.ok) throw new Error(`${provider} returned HTTP ${response.status}.`);
  if (!response.headers.get('content-type')?.includes('application/json')) {
    throw new Error(`${provider} returned HTTP ${response.status} with a non-JSON response.`);
  }
  return response.json();
}

function verdictFrom(text) {
  const parsed = JSON.parse(text);
  if (!Array.isArray(parsed?.findings) || parsed.findings.some((finding) =>
    !['blocking', 'non-blocking'].includes(finding?.severity) ||
    typeof finding.problem !== 'string' || !finding.problem.trim())) {
    throw new Error('The verdict contained malformed findings.');
  }
  const verdict = extractVerdict({ structured_output: parsed });
  const output = JSON.stringify(verdict);
  if (verdict.verdict === 'ERROR' || carriesSecret(output, [apiKey, modelsToken])) {
    throw new Error('The verdict was malformed or contained a credential.');
  }
  return output;
}

async function githubModels(instructions, input) {
  const result = await infer('https://models.github.ai/inference/chat/completions', modelsToken, {
    model: 'openai/gpt-4.1',
    messages: [{ role: 'system', content: instructions }, { role: 'user', content: input }],
    max_tokens: 1500,
    response_format: { type: 'json_schema', json_schema: format },
  }, 'GitHub Models');
  const answer = result.choices?.[0];
  if (answer?.finish_reason !== 'stop' || answer.message?.refusal || typeof answer.message?.content !== 'string') {
    throw new Error('GitHub Models returned no complete verdict.');
  }
  return verdictFrom(answer.message.content);
}

async function openai(instructions, input) {
  const result = await infer('https://api.openai.com/v1/responses', apiKey, {
    model: 'gpt-5.4',
    store: false,
    instructions,
    input,
    max_output_tokens: 8000,
    text: { format: { type: 'json_schema', ...format } },
  }, 'OpenAI');
  const answer = result.output?.flatMap((item) => item.type === 'message' ? item.content : []);
  if (result.status !== 'completed' || answer?.length !== 1 || answer[0].type !== 'output_text') {
    throw new Error('OpenAI returned no complete verdict.');
  }
  return verdictFrom(answer[0].text);
}

async function judge() {
  const evidencePaths = [
    'case/pr.json', 'case/diff.patch', 'case/files.txt', 'case/owner-registration.json',
  ];
  if (existsSync('case/truncated.txt') ||
      evidencePaths.reduce((total, file) => total + statSync(file).size, 0) > 500_000) {
    throw new Error('Review evidence is incomplete or exceeds the model input budget.');
  }
  const evidence = Object.fromEntries(evidencePaths.map((file) => [file, readFileSync(file, 'utf8')]));
  if (!evidence['case/diff.patch'].startsWith('diff --git ')) {
    throw new Error('GitHub did not return a usable PR diff.');
  }
  const instructions = readFileSync('trusted/docs/engineering-trial/MERGE-JUDGE-BRIEF.md', 'utf8');
  const input = JSON.stringify(evidence);
  if (modelsToken) {
    try {
      const verdict = await githubModels(instructions, input);
      console.error('Judge backend: GitHub Models');
      return verdict;
    } catch (error) {
      // Provider responses and model text may include untrusted data. Log only the HTTP status if available.
      const diagnostic = /^GitHub Models returned HTTP \d{3}(?: with a non-JSON response)?\.$/.exec(error.message)?.[0];
      console.error(diagnostic ?? 'GitHub Models did not return a usable verdict.');
    }
  }
  if (!apiKey) throw new Error('No verdict from GitHub Models and no optional OpenAI fallback key.');
  try {
    const verdict = await openai(instructions, input);
    console.error('Judge backend: OpenAI Responses API');
    return verdict;
  } catch (error) {
    const diagnostic = /^OpenAI returned HTTP \d{3}(?: with a non-JSON response)?\.$/.exec(error.message)?.[0];
    throw new Error(diagnostic ?? 'OpenAI did not return a usable verdict.');
  }
}

if (probe) {
  if (!modelsToken) throw new Error('The probe requires an Actions token with models: read.');
  const verdict = await githubModels('Return a REQUEST_CHANGES verdict with a blocking finding for an empty patch.', 'Synthetic fixture: empty patch.')
    .catch((error) => {
      const diagnostic = /^GitHub Models returned HTTP \d{3}(?: with a non-JSON response)?\.$/.exec(error.message)?.[0];
      throw new Error(diagnostic ?? 'GitHub Models did not return a usable synthetic verdict.');
    });
  if (JSON.parse(verdict).verdict !== 'REQUEST_CHANGES') throw new Error('The synthetic verdict was unexpected.');
  console.log('GitHub Models returned the expected structured verdict.');
} else {
  process.stdout.write(await judge() + '\n');
}
