import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { carriesSecret, claudeEvidenceCorrectionGuidance, encodeReviewEvidence, extractVerdict, judgeFailureKind, recordJudgeDiagnostic, reviewFor, reviewRequestLineLocators, STRICT_SCHEMA, supportedVerdictForCase } from './merge-judge.mjs';

const apiKey = process.env.CODEX_API_KEY?.trim();
const modelsToken = process.env.GITHUB_MODELS_TOKEN?.trim();
const probe = process.argv.includes('--probe');
const localOnly = process.argv.includes('--local');
const githubOnly = process.argv.includes('--github-only');
const openaiOnly = process.argv.includes('--openai-only');
const claudeInput = process.argv.includes('--claude-input');
const claudeVerdict = process.argv.includes('--claude-verdict');
const claudeEvidenceCorrection = process.argv.includes('--claude-evidence-correction');
const format = { name: 'merge_judge_verdict', strict: true, schema: STRICT_SCHEMA };
const localEndpoint = 'http://127.0.0.1:18791/v1/chat/completions';
const localModel = 'qwen2.5-coder-7b';

function checkLocalScope() {
  const patch = readFileSync('case/diff.patch', 'utf8');
  if (existsSync('case/truncated.txt') || !patch.startsWith('diff --git ')) {
    throw new Error('Keyless review requires a complete diff.');
  }
  const deletesCheck = /^-(?!--).*\b(?:expect|assert|it|test)(?:\.[a-zA-Z]+)?\s*\(/m;
  const changesTests = patch.split(/(?=^diff --git )/m)
    .some((file) => /^--- a\/tests\//m.test(file) && (deletesCheck.test(file) || /^deleted file mode /m.test(file)));
  if (changesTests) {
    throw new Error('Keyless review is unavailable for changes that remove test cases or assertions. No local verdict was produced.');
  }
}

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
  if (verdict.verdict === 'ERROR' || carriesSecret(output, [apiKey, modelsToken, process.env.CLAUDE_CODE_OAUTH_TOKEN])) {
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
      if (response.statusCode !== 200) {
        response.resume();
        reject(new Error(`Local model returned HTTP ${response.statusCode}.`));
        return;
      }
      response.setEncoding('utf8');
      let text = '';
      response.on('data', (chunk) => {
        text += chunk;
        if (text.length > 1_000_000) req.destroy(new Error('The local response was too large.'));
      });
      response.on('error', reject);
      response.on('end', () => {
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
    const failure = new Error(`${provider} returned no complete verdict.`);
    failure.judgeFinishReason = answer?.finish_reason;
    failure.judgeCompletionTokens = result.usage?.completion_tokens;
    throw failure;
  }
  return verdictFrom(answer.message.content);
}

function validateCaseVerdict(raw) {
  const verdict = supportedVerdictForCase(JSON.parse(raw));
  if (verdict.verdict === 'ERROR') {
    throw Object.assign(new Error('The verdict lacked exact case evidence.'), { code: 'UNSUPPORTED_CASE_EVIDENCE', evidenceReason: verdict.evidenceReason });
  }
  // Count the same blocking findings the production reviewer would count.
  const decision = reviewFor(verdict, [], 'success');
  if (decision.event === 'COMMENT') throw Object.assign(new Error('The verdict lacked a binding rule-linked finding.'), { code: 'UNSUPPORTED_RULE_FINDING' });
  if (decision.event === 'REQUEST_CHANGES') verdict.verdict = 'REQUEST_CHANGES';
  return verdict;
}

async function localReview(instructions, input) {
  return validateCaseVerdict(await chatVerdict(localEndpoint, undefined, localModel, instructions, input, 'Local model'));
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
  // Only the hosted candidate exam writes this file. It is independent of the PR body.
  const hostedReceipt = 'case/hosted-test-receipt.json';
  if ((localOnly || claudeInput) && existsSync(hostedReceipt)) evidencePaths.push(hostedReceipt);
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
  if (evidence[hostedReceipt] !== undefined) {
    const receipt = JSON.parse(evidence[hostedReceipt]);
    if (receipt.sourceHead === pr.head?.sha) evidence[hostedReceipt] = receipt;
    else delete evidence[hostedReceipt];
  }
  evidence['case/pr.json'] = {
    number: pr.number, title: pr.title, bodyLines: reviewRequestLineLocators(pr.body), body: pr.body, author: pr.user?.login,
    base: pr.base?.sha, head: pr.head?.sha,
  };
  const instructions = readFileSync('trusted/docs/engineering-trial/MERGE-JUDGE-BRIEF.md', 'utf8');
  // Qwen's chat control markers begin with '<'. Escape the marker in PR data while preserving the JSON string value.
  const encodeEvidence = (evidence) => JSON.stringify(evidence).replaceAll('<', '\\u003c');
  const input = encodeReviewEvidence(evidence, encodeEvidence);
  if (claudeInput) return input;
  if (localOnly) {
    const started = performance.now();
    try {
      const verdict = await localReview(instructions, input);
      console.error('Judge backend: local Qwen2.5-Coder-7B');
      return JSON.stringify(verdict);
    } catch (error) {
      recordJudgeDiagnostic({ backend: 'local', ...judgeFailureKind(error), elapsedMs: performance.now() - started, inputBytes: Buffer.byteLength(input), finishReason: error.judgeFinishReason, completionTokens: error.judgeCompletionTokens });
      const diagnostic = /^Local model returned HTTP \d{3}(?: with a non-JSON response)?\.$/.exec(error.message)?.[0];
      throw new Error(diagnostic ?? 'The local model did not return a usable verdict.');
    }
  }
  if (!openaiOnly && modelsToken) {
    const started = performance.now();
    try {
      const verdict = await githubModels(instructions, input);
      console.error('Judge backend: GitHub Models');
      return verdict;
    } catch (error) {
      recordJudgeDiagnostic({ backend: 'github', ...judgeFailureKind(error), elapsedMs: performance.now() - started, inputBytes: Buffer.byteLength(input), finishReason: error.judgeFinishReason, completionTokens: error.judgeCompletionTokens });
      // Provider responses and model text may include untrusted data. Log only the HTTP status if available.
      const diagnostic = /^GitHub Models returned HTTP \d{3}(?: with a non-JSON response)?\.$/.exec(error.message)?.[0];
      console.error(diagnostic ?? 'GitHub Models did not return a usable verdict.');
    }
  }
  if (githubOnly) throw new Error('No verdict from GitHub Models.');
  if (!apiKey) { recordJudgeDiagnostic({ backend: 'openai', kind: 'UNCONFIGURED' }); throw new Error('No optional OpenAI fallback key is configured.'); }
  const started = performance.now();
  try {
    const verdict = await openai(instructions, input);
    console.error('Judge backend: OpenAI Responses API');
    return verdict;
  } catch (error) {
    recordJudgeDiagnostic({ backend: 'openai', ...judgeFailureKind(error), elapsedMs: performance.now() - started, inputBytes: Buffer.byteLength(input), finishReason: error.judgeFinishReason, completionTokens: error.judgeCompletionTokens });
    const diagnostic = /^OpenAI returned HTTP \d{3}(?: with a non-JSON response)?\.$/.exec(error.message)?.[0];
    throw new Error(diagnostic ?? 'OpenAI did not return a usable verdict.');
  }
}

if (process.argv.includes('--check-local-scope')) {
  try { checkLocalScope(); } catch (error) { recordJudgeDiagnostic({ backend: 'local', kind: 'SCOPE_REFUSED' }); throw error; }
} else if (claudeVerdict) {
  try {
    const result = JSON.parse(readFileSync('case/claude-result.json', 'utf8'));
    if (result?.is_error !== false || result.subtype !== 'success' || !result.structured_output) {
      throw new Error('Claude returned no complete verdict.');
    }
    const verdict = validateCaseVerdict(verdictFrom(JSON.stringify(result.structured_output)));
    // A repairable first refusal implies a blocking finding or rejection intent. The second
    // attempt may substantiate it, but cannot erase it to turn an unavailable judgment into approval.
    if (claudeEvidenceCorrection && verdict.verdict !== 'REQUEST_CHANGES') {
      throw Object.assign(new Error('Evidence correction did not support the prior blocking finding.'), { code: 'UNSUPPORTED_RULE_FINDING' });
    }
    process.stdout.write(JSON.stringify(verdict) + '\n');
  } catch (error) {
    // JSON parse errors may quote model text. Classify without treating that text as metadata.
    const { kind, evidenceReason } = error instanceof SyntaxError ? { kind: 'MALFORMED_JSON' } : judgeFailureKind(error);
    const diagnostic = recordJudgeDiagnostic({ backend: 'claude', kind, evidenceReason });
    const guidance = !claudeEvidenceCorrection && claudeEvidenceCorrectionGuidance(diagnostic);
    if (guidance) {
      // Exit 75 is a single correction invitation, not a verdict. Keep the exact original case
      // input and canonical brief; only append fixed predicate guidance from the validator.
      const brief = readFileSync('trusted/docs/engineering-trial/MERGE-JUDGE-BRIEF.md', 'utf8');
      writeFileSync('case/claude-correction-brief.md', brief + guidance);
      process.exitCode = 75;
    } else {
      process.exitCode = 1;
    }
    console.error('Claude did not return a usable, case-supported verdict.');
  }
} else if (probe) {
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
