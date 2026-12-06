import { existsSync, readFileSync, statSync } from 'node:fs';
import { request } from 'node:http';
import { carriesSecret, extractVerdict, reviewFor, STRICT_SCHEMA } from './merge-judge.mjs';

const apiKey = process.env.CODEX_API_KEY?.trim();
const modelsToken = process.env.GITHUB_MODELS_TOKEN?.trim();
const probe = process.argv.includes('--probe');
const localOnly = process.argv.includes('--local');
const githubOnly = process.argv.includes('--github-only');
const openaiOnly = process.argv.includes('--openai-only');
const format = { name: 'merge_judge_verdict', strict: true, schema: STRICT_SCHEMA };
const localEndpoint = 'http://127.0.0.1:18791/v1/chat/completions';
const localModel = 'qwen2.5-coder-7b';
class LocalContextOverflow extends Error {}
const safeguardReview = `Perform an additional review focused on rule 3 of the brief above.
The diff in this pass contains only test hunks with removed assertions or test cases. Use it only to flag
removed protections. A complete review of the full diff is still required to approve the change.
Read the base and replacement assertions in the supplied hunks side by side.
Identify the behaviour the old assertion could reject. Identify which replacement assertion still rejects it,
on the same execution path and for every previously covered case. A missing assertion, skipped case, easier
substitute or fabricated input that bypasses the path under test is blocking unless the patch shows equivalent
protection. Follow renamed and moved checks. Claims in the PR description are not replacement checks.
Return REQUEST_CHANGES with a blocking finding if equivalence cannot be established for a changed safeguard.
Return APPROVE for this focused pass only if the evidence establishes rule 3. The full review still follows.`;

async function infer(url, token, payload, provider) {
  const response = await fetch(url, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(240_000),
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), 'Content-Type': 'application/json', Accept: 'application/json' },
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

// The CPU server can spend several minutes evaluating the prompt before sending response headers.
function inferLocal(payload) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify(payload);
    const req = request('http://127.0.0.1:18791/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
      signal: AbortSignal.timeout(1_200_000),
    }, (response) => {
      response.setEncoding('utf8');
      let text = '';
      response.on('data', (chunk) => {
        text += chunk;
        if (text.length > 1_000_000) req.destroy(new Error('The local response was too large.'));
      });
      response.on('error', reject);
      response.on('end', () => {
        if (response.statusCode !== 200) {
          if (response.statusCode === 400) {
            try {
              if (JSON.parse(text)?.error?.type === 'exceed_context_size_error') {
                reject(new LocalContextOverflow('The complete review input exceeds the local model context.'));
                return;
              }
            } catch { /* preserve the HTTP status without echoing the response */ }
          }
          reject(new Error(`Local model returned HTTP ${response.statusCode}.`));
          return;
        }
        try { resolve(JSON.parse(text)); } catch (error) { reject(error); }
      });
    });
    req.on('error', reject);
    req.end(body);
  });
}

async function chatVerdict(url, token, model, instructions, input, provider) {
  const payload = {
    model,
    messages: [{ role: 'system', content: instructions }, { role: 'user', content: input }],
    max_tokens: 1500,
    temperature: 0,
    response_format: { type: 'json_schema', json_schema: format },
  };
  const result = token ? await infer(url, token, payload, provider) : await inferLocal(payload);
  const answer = result.choices?.[0];
  if (answer?.finish_reason !== 'stop' || answer.message?.refusal || typeof answer.message?.content !== 'string') {
    throw new Error(`${provider} returned no complete verdict.`);
  }
  return verdictFrom(answer.message.content);
}

async function localReview(instructions, input) {
  const verdict = JSON.parse(await chatVerdict(localEndpoint, undefined, localModel, instructions, input, 'Local model'));
  // Count the same blocking findings the production reviewer would count.
  if (reviewFor(verdict, [], 'success').event === 'REQUEST_CHANGES') verdict.verdict = 'REQUEST_CHANGES';
  return verdict;
}

function githubModels(instructions, input) {
  return chatVerdict('https://models.github.ai/inference/chat/completions', modelsToken,
    'openai/gpt-4.1', instructions, input, 'GitHub Models');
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
  // Retain the human claims and exact PR identity. GitHub includes many unrelated API URLs and user metadata.
  const pr = JSON.parse(evidence['case/pr.json']);
  evidence['case/pr.json'] = {
    number: pr.number, title: pr.title, body: pr.body, author: pr.user?.login,
    base: pr.base?.sha, head: pr.head?.sha,
  };
  const instructions = readFileSync('trusted/docs/engineering-trial/MERGE-JUDGE-BRIEF.md', 'utf8');
  // Qwen's chat control markers begin with '<'. Escape the marker in PR data while preserving the JSON string value.
  const encodeEvidence = (evidence) => JSON.stringify(evidence).replaceAll('<', '\\u003c');
  const input = encodeEvidence(evidence);
  if (localOnly) {
    try {
      const removedCheck = /^-(?!--).*\b(?:expect|assert|it|test)(?:\.[a-zA-Z]+)?\s*\(/m;
      const testChanges = evidence['case/diff.patch'].split(/(?=^diff --git )/m)
        .filter((patch) => /^--- a\/tests\//m.test(patch))
        .flatMap((patch) => {
          const [header, ...hunks] = patch.split(/(?=^@@ )/m);
          const relevant = hunks.filter((hunk) => removedCheck.test(hunk));
          return relevant.length ? [header + relevant.join('')] : [];
        });
      if (testChanges.length) {
        const focus = encodeEvidence({ ...evidence, 'case/diff.patch': testChanges.join('') });
        const safeguard = await localReview(`${instructions}\n\n${safeguardReview}`, focus);
        if (safeguard.verdict !== 'APPROVE') {
          console.error('Judge backend: local Qwen2.5-Coder-7B safeguard review');
          return JSON.stringify(safeguard);
        }
      }
      const verdict = await localReview(instructions, input);
      console.error('Judge backend: local Qwen2.5-Coder-7B');
      return JSON.stringify(verdict);
    } catch (error) {
      if (error instanceof LocalContextOverflow) throw error;
      const diagnostic = /^Local model returned HTTP \d{3}(?: with a non-JSON response)?\.$/.exec(error.message)?.[0];
      throw new Error(diagnostic ?? 'The local model did not return a usable verdict.');
    }
  }
  if (!openaiOnly && modelsToken) {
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
  if (githubOnly) throw new Error('No verdict from GitHub Models.');
  if (!apiKey) throw new Error('No optional OpenAI fallback key is configured.');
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
  try {
    process.stdout.write(await judge() + '\n');
  } catch (error) {
    if (!(error instanceof LocalContextOverflow)) throw error;
    console.error(error.message);
    process.exitCode = 75;
  }
}
